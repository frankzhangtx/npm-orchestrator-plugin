import { buildPolicyVersion } from "./contract-protocol.js";
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {existsSync,lstatSync,readFileSync,readdirSync} from 'node:fs';
import {join,relative} from 'node:path';
import type {DraftInput,QueueDocument,QueueItem} from './queue.js';
import {atomicJson,git,gitBuffer,invariant,readJson,safePath,sha256} from './storage.js';
export interface RevisionRequest {parentKey:string;kind:'compatibility'|'supplemental';reason:string}
export interface RevisionBinding extends RevisionRequest {
 version:1;lineageVersion:number;rootKey:string;parentDigest:string;parentContractSha256:string;parentCandidateId:string;
 baselineHead:string;executionDeadline:number;snapshotPath:string;snapshotSha256:string;
 compatibilityUsed:number;supplementalUsed:number;preparationUsed:number;compatibilityFailures:number;compatibilityLimit:number;preauthorized:boolean;
}
interface RevisionPolicy {version:1;maxCompatibilityRevisions:number;maxSupplementalRevisions:number;autoWithinScope:boolean}
interface Snapshot {
 version:1;parentKey:string;parentDigest:string;parentCandidateId:string;contractSha256:string;baselineHead:string;
 baselineRecovery:{auto:number;manual:number;startedAt:number}|null;
 reclassifications:Array<{path:string;sha256:string;originalCategory:string|null;effectiveCategory:string;source:string}>;
 stageRecovery:Record<string,{retriesUsed:number;startedAt:number;manualRetriesUsed:number;sameFailureCount:number;lastFailure:unknown}>;
 evidence:Array<{path:string;sha256:string}>;tests:Array<{path:string;sha256:string;mode:number;content:string}>;
}
const shared=createRequire(import.meta.url)('../../templates/automation/verification/contract.cjs');
const canonical=(value:unknown)=>JSON.stringify(value,(_key,item)=>item&&typeof item==="object"&&!Array.isArray(item)?Object.fromEntries(Object.entries(item).sort(([a],[b])=>a.localeCompare(b))):item);
const same=(a:unknown,b:unknown)=>canonical(a)===canonical(b);
export function assertRevisionAdaptationKind(parent:Record<string,unknown>,next:Record<string,unknown>):void {
 if(parent.schemaVersion!==10)return;
 const original=parent.adaptation as Record<string,unknown>|undefined;
 const proposed=next.adaptation as Record<string,unknown>|undefined;
 invariant(next.schemaVersion===10 && original && proposed &&
   proposed.taskKind===original.taskKind && proposed.verificationKind===original.verificationKind &&
   (proposed.projectPolicy as {projectIdentity?:unknown}|undefined)?.projectIdentity===
     (original.projectPolicy as {projectIdentity?:unknown}|undefined)?.projectIdentity,
   'Revision cannot change the approved task kind, verification kind or project identity');
}
export function preauthorizedRevision(parent:QueueItem|undefined,input:DraftInput):boolean {
 if(!parent || input.revision?.kind!=='supplemental')return false;
 if(parent.state==='BLOCKED')return false;
 if(input.targetBranch!==parent.targetBranch || (input.workspaceStrategy??parent.workspaceStrategy)!==parent.workspaceStrategy ||
   (input.commitPolicy??parent.commitPolicy)!==parent.commitPolicy)return false;
 const oldPolicy=parent.contract.revisionPolicy as RevisionPolicy|undefined;
 const envelope=(contract:Record<string,unknown>)=>{
  const {id,title,planPath,verification,...rest}=contract;
  const {cases,...verificationEnvelope}=verification as Record<string,unknown>;
  if(contract.schemaVersion===10 && rest.adaptation) {
   const {verificationPlanSha256,...adaptation}=rest.adaptation as Record<string,unknown>;
   return {...rest,adaptation,verification:verificationEnvelope};
  }
  return {...rest,verification:verificationEnvelope};
 };
 return Boolean(oldPolicy?.autoWithinScope &&
  (parent.revision?.supplementalUsed??0)<oldPolicy.maxSupplementalRevisions &&
  same(envelope(parent.contract),envelope(input.contract)));
}
function policy(contract:Record<string,unknown>):RevisionPolicy {
 const p=contract.revisionPolicy as RevisionPolicy|undefined;
 invariant(p && p.version===1 && Object.keys(p).sort().join()==='autoWithinScope,maxCompatibilityRevisions,maxSupplementalRevisions,version' &&
  Number.isInteger(p.maxCompatibilityRevisions)&&p.maxCompatibilityRevisions>=0&&p.maxCompatibilityRevisions<=2 &&
  Number.isInteger(p.maxSupplementalRevisions)&&p.maxSupplementalRevisions>=0&&p.maxSupplementalRevisions<=1 &&typeof p.autoWithinScope==='boolean','Explicit bounded revision policy required');return p;
}
function parentItem(document:QueueDocument,request:RevisionRequest):QueueItem {
 const parent=document.items.find(item=>item.key===request.parentKey);
 invariant(parent && parent.taskRoot && parent.candidateId && parent.sealedDiff && ['BLOCKED','CHANGES_REQUESTED','NEEDS_HUMAN'].includes(parent.state),'Revision requires a stopped, sealed parent task');
 invariant(!document.active && !parent.request,'Finish the active run or pending request before proposing a revision');
 invariant(document.runs.filter(run=>run.key===parent.key).every(run=>run.outcome && (!run.supervision || run.supervision.state==='EXITED')),'Parent process ownership is not settled');return parent;
}
function files(root:string):string[]{return readdirSync(root,{withFileTypes:true}).flatMap(entry=>{
 const file=join(root,entry.name);invariant(!entry.isSymbolicLink(),'Revision evidence contains a symbolic link');return entry.isDirectory()?files(file):[file];
});}
export function prepareRevision(root:string,runtime:string,document:QueueDocument,input:DraftInput,request:RevisionRequest):RevisionBinding {
 invariant(request && ['compatibility','supplemental'].includes(request.kind) && typeof request.reason==='string' && request.reason.trim().length>=10 && request.reason.length<=2048,'Revision requires a concrete classified reason');
 const parent=parentItem(document,request),prior=(parent as QueueItem & {revision?:RevisionBinding}).revision;
 invariant(buildPolicyVersion(input.contract.schemaVersion) && input.contract.id!==parent.taskId,'Revisions use a new V9 task ID so historical artifacts remain immutable');
 invariant(input.targetBranch===parent.targetBranch && (input.workspaceStrategy??parent.workspaceStrategy)===parent.workspaceStrategy && (input.commitPolicy??parent.commitPolicy)===parent.commitPolicy,'Revision must retain branch, workspace and commit strategy');
 const directory=join(runtime,'evidence',parent.taskId);
 invariant(!existsSync(join(directory,'commit-transaction.json')),'An integration transaction cannot be revised');
 const workspace=readJson<{baselineHead:string;taskRoot:string;taskBranch:string}>(join(runtime,'workspaces',`${parent.taskId}.json`));
 invariant(workspace.taskRoot===parent.taskRoot && git(parent.taskRoot!,['rev-parse','HEAD'])===workspace.baselineHead &&
  git(root,['rev-parse',`refs/heads/${parent.targetBranch}`])===workspace.baselineHead && input.planningHead===workspace.baselineHead,'Revision baseline or candidate HEAD changed');
 const actual=spawnSync('bash',['-euc','source "$1"; automation_worktree_diff_sha "$2"','revision-check',join(parent.taskRoot!,'scripts/automation/lib.sh'),parent.taskRoot!],{cwd:parent.taskRoot!,encoding:'utf8'});
 invariant(actual.status===0&&actual.stdout.trim()===parent.sealedDiff,'Revision candidate changed after sealing');
 const limits=policy(input.contract);
 const deadline=parent.executionDeadline ?? Math.min(...document.runs.filter(run=>run.key===parent.key&&run.kind==='execute'&&run.supervision).map(run=>run.supervision!.deadline));
 invariant(Number.isFinite(deadline)&&Date.now()<deadline,'Original execution deadline exhausted; a revision cannot restart its clock');
 const compatibilityUsed=(prior?.compatibilityUsed??0)+Number(request.kind==='compatibility');
 const supplementalUsed=(prior?.supplementalUsed??0)+Number(request.kind==='supplemental');
 invariant(compatibilityUsed<=limits.maxCompatibilityRevisions&&supplementalUsed<=limits.maxSupplementalRevisions,'Revision budget exhausted');
 const oldVerification=parent.contract.verification as {cases:unknown[];maxPreparationFixes:number;scope:unknown;compatibility?:{maxAttempts:number}};
 const newVerification=input.contract.verification as typeof oldVerification;
 assertRevisionAdaptationKind(parent.contract,input.contract);
 invariant(oldVerification.cases.every(c=>newVerification.cases.some(next=>same(c,next))),'Original behavior assertions and expected failures are immutable across revisions');
 invariant(newVerification.maxPreparationFixes===oldVerification.maxPreparationFixes && same(input.contract.execution,parent.contract.execution) && same(input.contract.recovery,parent.contract.recovery) && same(input.contract.stageRecovery,parent.contract.stageRecovery),'Revision cannot reset preparation, environment or execution budgets');
 if(request.kind==='supplemental') {
  if(parent.state==='BLOCKED') {
   const last=document.runs.filter(run=>run.key===parent.key).at(-1);
   const stop=last&&join(directory,`worker-stop-${last.id}.json`);
   invariant(last?.kind==='execute' && last.supervision?.stage==='coding' && last.supervision.state==='EXITED' &&
    last.supervision.stopReason==='Worker exited without a durable outcome' && stop && existsSync(stop) &&
    existsSync(join(directory,'red.json')) && !existsSync(join(directory,'ready.json')) && !existsSync(join(directory,'review.json')),
    'Interrupted Coder revision requires the latest supervised coding stop and sealed RED');
   const record=readJson<{stage:string;state:string;stopReason:string}>(stop);
   invariant(record.stage==='coding' && record.state==='EXITED' &&
    record.stopReason==='Worker exited without a durable outcome',
    'Interrupted Coder stop evidence does not match the latest run');
  } else {
   const reviewFile=join(directory,'review.json');
   invariant(['CHANGES_REQUESTED','NEEDS_HUMAN'].includes(parent.state) && existsSync(reviewFile),'Supplemental revision requires an independent Review requesting changes');
   const review=readJson<{taskId:string;decision:string;diffSha256:string;verificationExitCode:number}>(reviewFile);
   invariant(review.taskId===parent.taskId && review.decision==='CHANGES_REQUESTED' && review.diffSha256===parent.sealedDiff && review.verificationExitCode===0,
    'Supplemental revision requires independent Review bound to this verified candidate');
  }
 }
 const immutable=files(directory).filter(file=>file.endsWith('.log') || (file.endsWith('.json') && (file.includes('/stage-recovery/') || /(?:baseline(?:-inventory)?|red|test-manifest|test-preflight|review|evaluation|worker-stop-[a-f0-9-]+)\.json$/.test(file))));
 const evidence=immutable.map(file=>({path:relative(runtime,file),sha256:sha256(readFileSync(file))}));
 const config=JSON.parse(readFileSync(join(root,'automation/config.json'),'utf8'));
 const testPatterns=config.androidProject?.testPaths ?? [];
 const changed=gitBuffer(parent.taskRoot!,['ls-files','-m','-o','--exclude-standard','-z']).toString('utf8').split('\0').filter(Boolean);
 const tests=changed.filter(file=>testPatterns.some((pattern:string)=>shared.matchesPath(pattern,file))).map(file=>{
  const full=safePath(parent.taskRoot!,file);invariant(lstatSync(full).isFile(),'Revision tests must be regular files');
  const bytes=readFileSync(full);invariant(bytes.length<=1024*1024,'Revision test exceeds bounded snapshot size');
  invariant((input.contract.allowedPaths as string[]).some(pattern=>shared.matchesPath(pattern,file)),'Revision removes an original test from its authorized paths');
  return {path:file,sha256:sha256(bytes),mode:lstatSync(full).mode&0o777,content:bytes.toString('base64')};
 });
 const attempts=join(directory,'inventory-attempts');
 let preparationUsed=prior?.preparationUsed??0,compatibilityFailures=prior?.compatibilityFailures??0;
 const reclassifications:Snapshot["reclassifications"]=[];
 if(existsSync(attempts)) for(const name of readdirSync(attempts).filter(name=>name.startsWith('red-'))) {
  const file=join(attempts,name,'evaluation.json');
  invariant(existsSync(file),'Interrupted RED must be diagnosed before revision');
  const value=readJson<{valid:boolean;reasonCode?:string;message?:string;issues?:Array<{reason?:string}>;failure?:{category:string}}>(file);
  if(!value.valid) {
    const logFile=join(attempts,name,'collection/gradle.log');
    const log=existsSync(logFile)?readFileSync(logFile,'utf8'):value.message??'';
    const reasonCode=value.reasonCode==='SNAPSHOT_TEST_DEFINITION_CHANGED' &&
      (value.issues?.some(issue=>/inherited test definitions|Non-ordinary test annotations/.test(issue.reason??'')) ||
       value.message==='Cannot establish inherited test definitions from a source snapshot alone')?'TEST_FRAMEWORK_COMPATIBILITY':value.reasonCode;
    const classified=createRequire(import.meta.url)('../../templates/automation/verification/recovery.cjs').classifyFailure({phase:'red',reasonCode,log});
    const category=classified.category==='compatibility'?'compatibility':value.failure?.category??classified.category;
    reclassifications.push({path:relative(runtime,file),sha256:sha256(readFileSync(file)),originalCategory:value.failure?.category??null,effectiveCategory:category,source:'tool-signatures-v1'});
    if(category==='compatibility')compatibilityFailures++;
    else if(category!=='environment')preparationUsed++;
  }
 }
 const preauthorized=preauthorizedRevision(parent,input);
 invariant(request.kind!=='compatibility'||compatibilityFailures>0,'Compatibility revision requires tool-classified compatibility evidence');
 // A separately approved compatibility revision allocates a finite additional
 // diagnostic allowance. History remains cumulative; restarts allocate nothing.
 const compatibilityLimit=Math.max(prior?.compatibilityLimit??oldVerification.compatibility?.maxAttempts??0,compatibilityFailures)+
   (request.kind==='compatibility'?(newVerification.compatibility?.maxAttempts??0):0);
 const inheritedSnapshot=prior?verifyRevisionSnapshot(runtime,prior):null;
 let baselineRecovery:Snapshot['baselineRecovery']=inheritedSnapshot?.baselineRecovery??null;
 const baselineLedger=join(directory,'baseline-recovery.json');
 if(existsSync(baselineLedger)) {
  const record=readJson<{startedAt:number;inherited?:{auto:number;manual:number};attempts:Array<{mode:string}>}>(baselineLedger);
  baselineRecovery={startedAt:record.startedAt,auto:(record.inherited?.auto??0)+record.attempts.filter(a=>a.mode==='auto').length,manual:(record.inherited?.manual??0)+record.attempts.filter(a=>a.mode==='manual').length};
 }
 const stageRecovery:Snapshot['stageRecovery']={...inheritedSnapshot?.stageRecovery};
 const stages=join(directory,'stage-recovery');
 if(existsSync(stages))for(const file of readdirSync(stages).filter(file=>file.endsWith('.json')&&!file.startsWith('attempt-')&&!file.startsWith('verification-attempt-'))) {
  const record=readJson<{retriesUsed?:number;startedAt?:number;manualRetriesUsed?:number;sameFailureCount?:number;lastFailure?:unknown}>(join(stages,file));
  if(Number.isInteger(record.retriesUsed)&&Number.isFinite(record.startedAt))stageRecovery[file.slice(0,-5)]={retriesUsed:record.retriesUsed!,startedAt:record.startedAt!,manualRetriesUsed:record.manualRetriesUsed??0,sameFailureCount:record.sameFailureCount??0,lastFailure:record.lastFailure??null};
 }
 const snapshot:Snapshot={version:1,stageRecovery,baselineRecovery,reclassifications,parentKey:parent.key,parentDigest:parent.digest,parentCandidateId:parent.candidateId!,contractSha256:parent.contractSha256,baselineHead:workspace.baselineHead,evidence,tests};
 const snapshotPath=`revisions/${randomUUID()}.json`;atomicJson(safePath(runtime,snapshotPath),snapshot);
 return {...request,version:1,lineageVersion:(prior?.lineageVersion??1)+1,rootKey:prior?.rootKey??parent.key,parentDigest:parent.digest,parentContractSha256:parent.contractSha256,
  parentCandidateId:parent.candidateId!,baselineHead:workspace.baselineHead,executionDeadline:deadline,snapshotPath,snapshotSha256:sha256(readFileSync(join(runtime,snapshotPath))),
  compatibilityUsed,supplementalUsed,preparationUsed,compatibilityFailures,compatibilityLimit,preauthorized};
}
export function verifyRevisionSnapshot(runtime:string,binding:RevisionBinding):Snapshot {
 const file=safePath(runtime,binding.snapshotPath);invariant(sha256(readFileSync(file))===binding.snapshotSha256,'Revision snapshot changed');
 const snapshot=readJson<Snapshot>(file);
 invariant(snapshot.parentKey===binding.parentKey&&snapshot.parentDigest===binding.parentDigest&&snapshot.parentCandidateId===binding.parentCandidateId&&snapshot.contractSha256===binding.parentContractSha256,'Revision parent binding changed');
 for(const item of snapshot.evidence)invariant(sha256(readFileSync(safePath(runtime,item.path)))===item.sha256,'Historical revision evidence changed');
 for(const item of snapshot.tests)invariant(sha256(Buffer.from(item.content,'base64'))===item.sha256,'Revision test bytes changed');
 return snapshot;
}
export function verifyRevisionParent(document:QueueDocument,binding:RevisionBinding):QueueItem {
 const parent=parentItem(document,binding);
 invariant(parent.digest===binding.parentDigest&&parent.contractSha256===binding.parentContractSha256&&parent.candidateId===binding.parentCandidateId,'Revision parent changed after preview');
 const actual=spawnSync('bash',['-euc','source "$1"; automation_worktree_diff_sha "$2"','revision-check',join(parent.taskRoot!,'scripts/automation/lib.sh'),parent.taskRoot!],{cwd:parent.taskRoot!,encoding:'utf8'});
 invariant(actual.status===0&&actual.stdout.trim()===parent.sealedDiff,'Revision candidate changed after preview');
 invariant(Date.now()<binding.executionDeadline,'Original execution deadline exhausted');return parent;
}

export function revisionBudget(binding:RevisionBinding,snapshot:Snapshot) {
 return {version:1,parentKey:binding.parentKey,kind:binding.kind,revisionSha256:sha256(JSON.stringify(binding)),
  preparationUsed:binding.preparationUsed,compatibilityFailures:binding.compatibilityFailures,compatibilityLimit:binding.compatibilityLimit,baselineRecovery:snapshot.baselineRecovery,executionDeadline:binding.executionDeadline,stageRecovery:snapshot.stageRecovery,
  originalTests:snapshot.tests};
}
