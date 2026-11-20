// Deterministic packaged fixture: real installer/plugin/tools/queue/restore,
// with the OpenCode model transport and Gradle outputs supplied by fixtures.
import assert from 'node:assert/strict';
import {realpathSync,existsSync as fExists,cpSync,mkdirSync,readFileSync,writeFileSync,rmSync,chmodSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawn,spawnSync} from 'node:child_process';
import {fixture,taskContract,command,enqueue} from './queue-fixture.mjs';
import {runProjectInitialization} from '../dist/installer/init.js';
import {installLocalPackage} from '../dist/installer/local-package.js';
import {projectIdentity} from '../dist/adaptation/fingerprint.js';
import {runtimeOutput} from './runtime-fixture.mjs';
const failNative=process.argv.includes('--fail-native');
const v10WorkerTamper=process.argv.includes('--v10-worker-tamper');
const v10=v10WorkerTamper||process.argv.includes('--v10');
const interruptNative=process.argv.includes('--interrupt-native');
const killNative=process.argv.includes('--kill-native');
const flag=(name)=>{const i=process.argv.indexOf(name);return i<0?null:resolve(process.argv[i+1]);};
const frozenArtifact=flag('--candidate-tgz'),originalRoot=flag('--original-package-root'),originalDependencies=flag('--original-node-modules');
if(frozenArtifact)assert.ok(originalRoot&&originalDependencies,'Frozen trials require the original package and dependency roots');
const initialize=frozenArtifact?(await import(pathToFileURL(join(originalRoot,'dist/installer/init.js')).href)).runProjectInitialization:runProjectInitialization;
const artifactRoot=resolve('../driver-fixtures');mkdirSync(artifactRoot,{recursive:true});
const f=fixture({artifactRoot,inventoryMode:true,trialV10:v10});
console.log('Fixture evidence:',f.base);
writeFileSync(join(f.root,'.git/info/exclude'),'\n.opencode/node_modules/\n',{flag:'a'});
const run=(exe,args,cwd=f.root,env=f.env,timeout=240000)=>{
 const r=spawnSync(exe,args,{cwd,env,encoding:'utf8',timeout,maxBuffer:8*1024*1024});
 if(r.status!==0)throw new Error(`${exe} failed: ${r.error??r.status}\n${r.stderr}\n${r.stdout}`);return r.stdout;
};
const result=(stdout='')=>({status:0,stdout,stderr:'',error:null});
const capabilityModel={version:1,buildRoot:'.',modules:[{gradlePath:':app',directory:'app',buildFile:'app/build.gradle.kts',
 type:'application',namespace:'example.queue',applicationId:'example.queue',dependencies:[],
 sources:[{name:'main',kind:'production',paths:['app/src/main/**']},{name:'test',kind:'test',paths:['app/src/test/**']}],
 tasks:[{path:':app:testDebugUnitTest',kind:'unit',variant:'Debug'},
  {path:':app:assembleDebug',kind:'assemble',variant:'Debug'}]}]};
const runtimeV10=runtimeOutput.replace('"plugins":[]',
 '"plugins":[{"project":":app","id":"com.android.application","implementation":"com.android.build.gradle.AppPlugin","artifactSha256":null,"version":"4.2.2"}]');
const discoveredModel={...capabilityModel,buildRoot:f.root,modules:capabilityModel.modules.map(module=>({
 ...module,directory:join(f.root,module.directory),buildFile:join(f.root,module.buildFile),
 sources:module.sources.map(source=>({...source,paths:source.paths.map(path=>join(f.root,path))}))}))};
const modelLine='OPENCODE_ANDROID_ORCHESTRATOR_MODEL='+Buffer.from(JSON.stringify(discoveredModel)).toString('base64')+'\n';
const featureLine='ORCHESTRATOR_ADAPTER_FEATURES='+JSON.stringify({version:3,root:f.root,sourceModel:true,
 tests:[{task:':app:testDebugUnitTest',filtering:true,listener:true,junitXml:true,framework:'junit4'}],devices:[]})+'\n';
const probeOutput=runtimeV10+modelLine+featureLine+'ORCHESTRATOR_PROBE_DEPENDENCY_RESOLUTIONS=0\n';
const initRunner=(exe,args)=>{
 if(v10&&exe.endsWith('gradlew'))writeFileSync(join(f.base,'init-gradle-calls.log'),JSON.stringify(args)+'\n',{flag:'a'});
 if(exe==='opencode'&&args[0]==='--version')return result('1.15.13\n');
 if(exe.endsWith('run-tests.sh'))return result('ok 46 - fixture\n1..46\n');
 if(exe.endsWith('shadow-run.sh'))return result('{"mutationPerformed":false}\n');
 if(args.length===1&&['--version','-version'].includes(args[0]))return result('fixture version\n');
 if(exe.endsWith('gradlew')&&args[0]==='help')return result(v10?probeOutput+
  [':app:assembleDebug',':app:testDebugUnitTest'].map(t=>'OPENCODE_ANDROID_ORCHESTRATOR_TASK='+t).join('\n')+'\n':
  args.some(a=>a.endsWith('runtime.init.gradle'))?runtimeOutput:
  [':app:assembleDebug',':app:connectedDebugAndroidTest',':app:lint',':app:testDebugUnitTest'].map(t=>'OPENCODE_ANDROID_ORCHESTRATOR_TASK='+t).join('\n')+'\n');
 return {status:1,stdout:'',stderr:'unexpected fixture command '+exe+' '+args.join(' '),error:null};
};
for(const path of ['.opencode','automation','scripts','docs'])rmSync(join(f.root,path),{recursive:true,force:true});
writeFileSync(join(f.root,'app/build.gradle.kts'),'plugins { id("com.android.application") }\nandroid { namespace = "example.queue"\n defaultConfig { applicationId = "example.queue" } }\n');
mkdirSync(join(f.root,'gradle/wrapper'),{recursive:true});writeFileSync(join(f.root,'gradle/wrapper/gradle-wrapper.properties'),'distributionUrl=fixture\n');
mkdirSync(join(f.base,'platforms'));mkdirSync(join(f.base,'build-tools'));
if(v10){
 const gradlewPath=join(f.root,'gradlew'),script=readFileSync(gradlewPath,'utf8');
 const oldLine='console.log('+JSON.stringify(runtimeOutput.trim())+');';
 assert(script.includes(oldLine));
 writeFileSync(gradlewPath,script.replace(oldLine,'console.log('+JSON.stringify(probeOutput.trim())+');'));
}
initialize(f.root,{androidSdkDirectory:f.base,installationId:'trial-baseline',processRunner:initRunner});
if(v10){
 const policy={version:1,projectIdentity:projectIdentity(f.root,f.root),buildMode:'compatible',
  allowedTaskPaths:[':app:testDebugUnitTest'],allowedEnvironmentKeys:[],enabledKinds:['unit']};
 writeFileSync(join(f.root,'automation/project-verification-policy.json'),JSON.stringify(policy,null,2)+'\n');
 writeFileSync(join(f.root,'app/src/test/java/TrialTest.kt'),
  'import org.junit.Test\nclass TrialTest {\n  @Test fun legacy() {}\n}\n');
}
const old=join(f.base,'original-package'),candidate=join(f.base,'candidate-source');mkdirSync(old);
if(!frozenArtifact){
const packed=JSON.parse(run('npm',['pack','--ignore-scripts','--json','--pack-destination',f.base],process.cwd()));
run('tar',['-xzf',join(f.base,packed[0].filename),'-C',old,'--strip-components=1']);
cpSync(realpathSync(join(process.cwd(),'node_modules')),join(old,'node_modules'),{recursive:true,dereference:false,verbatimSymlinks:true});
cpSync(old,candidate,{recursive:true,dereference:false,verbatimSymlinks:true});
const pkg=JSON.parse(readFileSync(join(candidate,'package.json')));pkg.version='1.6.1-fixture.1';writeFileSync(join(candidate,'package.json'),JSON.stringify(pkg,null,2)+'\n');
const candidatePack=JSON.parse(run('npm',['pack','--ignore-scripts','--json','--pack-destination',f.base],candidate));
writeFileSync(join(f.base,'fixture-artifact-path'),join(f.base,candidatePack[0].filename));
}else{
 cpSync(originalRoot,old,{recursive:true,dereference:false,verbatimSymlinks:true});
 cpSync(originalDependencies,join(old,'node_modules'),{recursive:true,dereference:false,verbatimSymlinks:true});
}
const artifact=frozenArtifact||readFileSync(join(f.base,'fixture-artifact-path'),'utf8');
const source=installLocalPackage(artifact,join(f.base,'installed'),true);
const id='TASK-TRIAL',c={...taskContract(f,id),schemaVersion:8,maxChangedFiles:2,
 recovery:{version:1,scope:'baseline',maxEnvironmentRetries:0,maxManualRetries:0,maxElapsedMs:600000,initialDelayMs:1000,maxDelayMs:1000,maxSameFailureRetries:0},
 execution:{version:1,maxRunMs:180000,maxStageMs:120000,terminationGraceMs:1000},
 stageRecovery:{version:1,maxEnvironmentRetries:0,maxElapsedMs:600000,initialDelayMs:1000,maxDelayMs:1000,maxSameFailureRetries:0},
 continuity:{version:1,isolatedAutoIntegration:true,planningRefresh:'reject',planningInputs:['app/src/main/java/**','app/src/test/java/**']},
 modelContinuation:{version:1,maxContinuations:1,maxCalls:4,maxElapsedMs:170000,stepLimit:64}};
if(v10){
 c.schemaVersion=10;
 c.allowedPaths[1]='app/src/test/java/TrialTest.kt';
 c.targetTests[0].filter='TrialTest';
 c.verification.cases[0].test.className='TrialTest';
 c.verification.cases[0].test.name='approved';
 c.verification.scope={version:3,mode:'bounded',maxManualRetries:1,baseline:'snapshot',buildMode:'incremental',
  regressionTests:[],tasks:{assembleTasks:[],lintTasks:[],deviceTestTasks:[]}};
 c.buildPolicy={version:1,buildTaskAllowlistEnabled:false,policySha256:null,rules:[]};
}
writeFileSync(join(f.base,'contract.json'),JSON.stringify(c));
let mock=readFileSync(join(f.bin,'opencode'),'utf8');
mock=mock.replace("stdio:'inherit'","stdio:['ignore',2,2]");
const native=`
if(args[0]==='--version'){console.log('1.15.13');return;}
async function pluginHooks(){
 const {createRequire}=require('node:module'),{pathToFileURL}=require('node:url');
 const req=createRequire(${JSON.stringify(join(old,'package.json'))});
 const config=req('jsonc-parser').parse(fs.readFileSync(fs.existsSync('opencode.jsonc')?'opencode.jsonc':'opencode.json','utf8'));
 const local=config.plugin.find(p=>p.startsWith('file:'));
 const entry=local||pathToFileURL(${JSON.stringify(join(old,'dist/opencode-plugin.js'))}).href;
 const plugin=(await import(entry)).default;
 const hooks=await plugin({directory:process.cwd(),worktree:process.cwd(),client:{},$:()=>{throw new Error('unexpected shell hook');}});
 await hooks.config(config);return {hooks,config};
}
if(args[0]==='debug'&&args[1]==='config'){
 // Real host loading reinstalls ignored local dependencies, including after restoration.
 fs.mkdirSync('.opencode/node_modules/host-probe',{recursive:true});
 fs.writeFileSync('.opencode/node_modules/host-probe/index.js','sealed host dependency');
 pluginHooks().then(({config})=>console.log(JSON.stringify(config))).catch(e=>{console.error(e);process.exitCode=1;});return;
}
if(args[0]==='run'&&args.includes('--command')){
 if(${interruptNative||killNative}){fs.writeFileSync(${JSON.stringify(join(f.base,'native-started'))},'started');setInterval(()=>{},1000);return;}
 if(${failNative}){console.error('Injected native planner failure');process.exitCode=1;return;}
 (async()=>{
  const {hooks}=await pluginHooks(),sessionID='fixture-native-session';
  await hooks['command.execute.before']({command:'change',sessionID,arguments:JSON.stringify(args.at(-1))},{parts:[{type:'text',text:'native change'}]});
  const ctx={directory:process.cwd(),worktree:process.cwd(),sessionID,messageID:'fixture-planner-message',agent:'scheduled-planner',abort:new AbortController().signal};
  const snap=JSON.parse(await hooks.tool.android_orchestrator_snapshot.execute({action:'snapshot'},ctx));
  if(!snap.delegation)throw new Error('Missing native delegation');
  let contract=JSON.parse(fs.readFileSync(${JSON.stringify(join(f.base,'contract.json'))},'utf8'));
  const input={contract,plan:'# Complete fixture behavior plan with scoped tests and exact RED evidence\\n',planningHead:snap.planningHead,targetBranch:snap.targetBranch,workspaceStrategy:'isolatedWorktree',commitPolicy:'autoCommit'};
  if(${v10}){
   const prepared=JSON.parse(await hooks.tool.android_orchestrator_intake.execute({action:'prepare',
    draftJson:JSON.stringify({...input,verificationRequest:{version:1,taskKind:'behavior-change',
     criteria:[{id:contract.verification.cases[0].id,testSourcePath:contract.allowedPaths[1],filter:contract.targetTests[0].filter}],
     affectedPaths:[contract.allowedPaths[0]],includeAssemble:false,includeLint:false,variants:'debug',environmentKeys:[]}})},ctx));
   contract=prepared.contract;input.contract=contract;
  }
  const draft=JSON.parse(await hooks.tool.android_orchestrator_intake.execute({action:'draft',draftJson:JSON.stringify(input)},ctx));
  const item=await hooks.tool.android_orchestrator_intake.execute({action:'enqueue',key:draft.key,digest:draft.digest,approval:draft.approvalText},ctx);
  if(${v10}){
   const {pathToFileURL}=require('node:url');
   const {TaskQueue}=await import(pathToFileURL(${JSON.stringify(join(source.packageRoot,'dist/queue/queue.js'))}).href);
   const queue=new TaskQueue(process.cwd()),original=queue.item(draft.key);
   queue.storage.transaction(document=>{document.items.find(value=>value.key===draft.key).contract.adaptation.verificationPlanSha256='0'.repeat(64);});
   const reserved=queue.reserve(),stale=queue.item(draft.key);
   if(reserved!==null||!stale.waitingReason?.includes('fresh approval required')||stale.runId!==null||stale.taskRoot!==null)
    throw new Error('Tampered V10 delegation was not refused before Worker: '+JSON.stringify({reserved,stale}));
   fs.writeFileSync(${JSON.stringify(join(f.base,'v10-stale-delegation-claim.json'))},JSON.stringify({key:draft.key,
    grantId:original.authorization.delegation.id,originalDigest:original.digest,
    contractSha256:original.contractSha256,planSha256:original.planSha256,
    waitingReason:stale.waitingReason,runId:stale.runId,taskRoot:stale.taskRoot,reserved}));
   queue.storage.transaction(document=>{const index=document.items.findIndex(value=>value.key===draft.key);document.items[index]=original;});
   if(${v10WorkerTamper}){
    const run=queue.reserve();if(!run)throw new Error('Untampered V10 delegation did not reserve');
    queue.storage.transaction(document=>{document.items.find(value=>value.key===draft.key).contract.adaptation.adapterIds.push('unapproved-adapter');});
    const worker=cp.spawnSync(process.execPath,[${JSON.stringify(join(source.packageRoot,'dist/queue/cli.js'))},
     run.supervision?'_supervise':'_worker',run.id,process.cwd()],{cwd:process.cwd(),env:process.env,
     detached:true,encoding:'utf8',timeout:60000});
    const rejected=queue.item(draft.key);
    if(rejected.state!=='BLOCKED'||rejected.taskRoot!==null||fs.existsSync(${JSON.stringify(join(f.base,'agent-calls.jsonl'))}))
     throw new Error('Tampered V10 Worker started Coder or workspace: '+JSON.stringify({worker,rejected}));
    fs.writeFileSync(${JSON.stringify(join(f.base,'v10-worker-entry-tamper.json'))},JSON.stringify({key:draft.key,
     grantId:original.authorization.delegation.id,originalDigest:original.digest,runId:run.id,
     state:rejected.state,waitingReason:rejected.waitingReason,taskRoot:rejected.taskRoot,
     workerStatus:worker.status,workerStderr:worker.stderr}));
   }
  }
  console.log(JSON.stringify({type:'text',text:item}));
 })().catch(e=>{console.error(e);process.exitCode=1;});return;
}
`;
mock=mock.replace("if (args[0] === 'debug') {",native+"\nif (args[0] === 'debug') {");writeFileSync(join(f.bin,'opencode'),mock);
writeFileSync(join(f.root,'automation/automation-commit-prefix'),'fixture:\n');
command(f.root,['add','--all']);command(f.root,['commit','-qm','Install original fixture package']);f.queue.control('pause');
if(!v10)enqueue(f,'TASK-HISTORY');f.queue.control('pause');
const historical=v10?null:JSON.stringify(f.queue.item('TASK-HISTORY'));
const head=command(f.root,['rev-parse','HEAD']),now=Date.now();
const spec={version:1,runId:'fixture-batch',repository:f.root,evidenceDirectory:join(f.base,'trial'),batchDirectory:join(f.base,'batch'),originalHead:head,originalBranch:'main',originalPackageRoot:old,originalInstallationRoot:old,targetBranch:'trial/fixture',taskId:id,request:'Implement one "fixture" behavior with a regression test.',candidateSha256:source.sha256,allowedPaths:c.allowedPaths,targetTests:c.targetTests,
 policies:{recovery:c.recovery,execution:c.execution,stageRecovery:c.stageRecovery,continuity:c.continuity,modelContinuation:c.modelContinuation,maxFixLoops:c.maxFixLoops,deviceTestsRequired:c.deviceTestsRequired,verificationScope:c.verification.scope??null,maxPreparationFixes:c.verification.maxPreparationFixes,inventory:c.verification.inventory,...(v10?{buildPolicy:c.buildPolicy,revisionPolicy:c.revisionPolicy,compatibility:c.verification.compatibility}:{})},
 runScope:{version:1,runId:'fixture-batch',taskKeys:[id+'@1'],expiresAt:new Date(now+240000).toISOString(),cleanupExpiresAt:new Date(now+360000).toISOString()}};
const specFile=join(f.base,'spec.json');writeFileSync(specFile,JSON.stringify(spec,null,2));
let execution;
if(interruptNative||killNative){
 const child=spawn(process.execPath,[join(source.packageRoot,'dist/cli.js'),'trial-run',specFile],{cwd:f.root,env:f.env,stdio:['ignore','pipe','pipe']});
 let stdout='',stderr='';child.stdout.on('data',b=>stdout+=b);child.stderr.on('data',b=>stderr+=b);
 const exited=new Promise(resolve=>child.once('exit',(status,signal)=>resolve({status,signal})));
 const deadline=Date.now()+180000;
 while(!fExists(join(f.base,'native-started'))){assert.ok(Date.now()<deadline,'Native planner never started');assert.equal(child.exitCode,null,stderr);await new Promise(r=>setTimeout(r,100));}
 child.kill(killNative?'SIGKILL':'SIGTERM');
 const stopped=await Promise.race([exited,new Promise((_,reject)=>{const t=setTimeout(()=>reject(new Error('Driver did not stop')),120000);t.unref();})]);
 if(killNative){
  const other={...spec,runId:'other-batch',evidenceDirectory:join(f.base,'other-trial'),batchDirectory:join(f.base,'other-batch'),runScope:{...spec.runScope,runId:'other-batch'}};
  const otherFile=join(f.base,'other-spec.json');writeFileSync(otherFile,JSON.stringify(other));
  const refused=spawnSync(process.execPath,[join(source.packageRoot,'dist/cli.js'),'trial-run',otherFile],{cwd:f.root,env:f.env,encoding:'utf8',timeout:15000});
  assert.notEqual(refused.status,0);assert.match(refused.stderr,/restoration|recovery/i);
  execution=spawnSync(process.execPath,[join(source.packageRoot,'dist/cli.js'),'trial-recover',specFile],{cwd:f.root,env:f.env,encoding:'utf8',timeout:120000});
 }else execution={...stopped,stdout,stderr};
}else execution=spawnSync(process.execPath,[join(source.packageRoot,'dist/cli.js'),'trial-run',specFile],{cwd:f.root,env:f.env,encoding:'utf8',timeout:380000,maxBuffer:8*1024*1024});
writeFileSync(join(f.base,'driver-output.log'),execution.stdout+'\n'+execution.stderr);
const ledger=JSON.parse(readFileSync(join(spec.evidenceDirectory,'trial.json')));
assert.equal(execution.status,killNative?0:(failNative||interruptNative||v10WorkerTamper?1:0),JSON.stringify(ledger,null,2)+'\n'+execution.stderr);
assert.equal(ledger.phase,'VERIFIED');
if(interruptNative||killNative){assert.notEqual(ledger.error,null);assert.equal(ledger.result,null);}
else if(failNative){assert.equal(ledger.result,null);assert.match(ledger.error,/Native change did not enqueue/);}
else if(v10WorkerTamper){assert.equal(ledger.result,'BLOCKED');assert.match(ledger.error,/Trial task ended in BLOCKED/);}
else {assert.equal(ledger.result,'COMPLETED');assert.equal(ledger.error,null);}
if(v10&&!failNative&&!interruptNative&&!killNative){
 const refused=JSON.parse(readFileSync(join(f.base,'v10-stale-delegation-claim.json'),'utf8'));
 assert.equal(refused.key,id+'@1');assert.equal(refused.reserved,null);
 assert.equal(refused.runId,null);assert.equal(refused.taskRoot,null);
 assert.match(refused.waitingReason,/fresh approval required/);
 if(v10WorkerTamper){
  const worker=JSON.parse(readFileSync(join(f.base,'v10-worker-entry-tamper.json'),'utf8'));
  assert.equal(worker.key,id+'@1');assert.equal(worker.grantId,'fixture-batch-'+id);
  assert.equal(worker.state,'BLOCKED');assert.equal(worker.taskRoot,null);
  assert.match(worker.waitingReason,/fresh approval required/);
 }
}
assert.equal(command(f.root,['rev-parse','HEAD']),head);assert.equal(command(f.root,['status','--porcelain']),'');
if(!failNative&&!interruptNative&&!killNative){const item=f.queue.item(id);assert.equal(item.authorization.source,'delegatedApproval');assert.equal(item.state,v10WorkerTamper?'CANCELLED':'COMPLETED');}
if(!v10)assert.equal(JSON.stringify(f.queue.item('TASK-HISTORY')),historical);
assert.equal(f.queue.storage.read().paused,true);console.log('Packaged driver fixture passed; retained evidence:',f.base);
if(v10WorkerTamper)process.exit(0);

const replay=spawnSync(process.execPath,[join(source.packageRoot,'dist/cli.js'),'trial-run',specFile],{cwd:f.root,env:f.env,encoding:'utf8',timeout:30000});
assert.equal(replay.status,failNative||interruptNative||killNative?1:0,replay.stderr);
assert.deepEqual(JSON.parse(readFileSync(join(spec.evidenceDirectory,'trial.json'))),ledger);
if(!v10)assert.equal(JSON.stringify(f.queue.item('TASK-HISTORY')),historical);

// A historical VERIFIED ledger cannot certify a later drifted installation.
const manifest=join(f.root,'.automation-plugin/manifest.json'),originalManifest=readFileSync(manifest);
writeFileSync(manifest,originalManifest.toString()+' ');
const drifted=spawnSync(process.execPath,[join(source.packageRoot,'dist/cli.js'),'trial-run',specFile],{cwd:f.root,env:f.env,encoding:'utf8',timeout:30000});
assert.notEqual(drifted.status,0,'Verified replay must check current installation');
assert.deepEqual(readFileSync(manifest),Buffer.from(originalManifest.toString()+' '),'Acceptance must not repair drift');
writeFileSync(manifest,originalManifest);
