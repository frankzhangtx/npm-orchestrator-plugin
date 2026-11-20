import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {mkdirSync,readFileSync,realpathSync,rmSync,unlinkSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {fixture,taskContract,command} from './queue-fixture.mjs';
import {assertAuthorized} from '../dist/queue/queue.js';
import {delegationRecord} from '../dist/queue/delegation.js';
import {previewProjectProfileRefresh,refreshProjectProfile,readStoredProjectProfile} from '../dist/adaptation/profile-store.js';
import {profileFactsSha256} from '../dist/adaptation/policy.js';

const require=createRequire(import.meta.url);
const protocol=require('../templates/automation/verification/contract-protocol.cjs');
const graphPolicy=require('../templates/automation/verification/build-policy.cjs');
const {validateAdaptation,verificationPlanDigest}=require('../templates/automation/verification/adaptation-contract.cjs');
const {validateContract:validateInventoryContract}=require('../templates/automation/verification/contract.cjs');
const {gradleArguments}=require('../templates/automation/verification/bounded-execution.cjs');
const contract=()=>{
  const value={schemaVersion:10,acceptanceCriteria:['behavior passes'],
    targetTests:[{gradleTask:':app:testDebugUnitTest',filter:'sample.Test'}],
    verification:{version:2,cases:[{id:'CASE-1',criterion:1,
      test:{target:0,className:'sample.Test',name:'approved'}}]},deviceTestsRequired:false,
    buildPolicy:{version:1,buildTaskAllowlistEnabled:false,policySha256:null,rules:[]},
    adaptation:{version:1,profileSha256:'a'.repeat(64),inputFingerprint:'b'.repeat(64),
      projectPolicy:{version:1,projectIdentity:'git:sample',buildMode:'compatible',
        allowedTaskPaths:[':app:testDebugUnitTest'],allowedEnvironmentKeys:[],enabledKinds:['unit']},
      policySha256:'',verificationPlanSha256:'',adapterIds:['jvm-test-listener'],
      commands:[{version:1,purpose:'behavior',criterionId:'CASE-1',buildId:':',targetBuildRoot:'.',
        invocationBuildRoot:'.',wrapper:'gradlew',task:':app:testDebugUnitTest',localTask:':app:testDebugUnitTest',
        kind:'unit',filter:'sample.Test',args:[':app:testDebugUnitTest','--tests','sample.Test',
          '--no-configuration-cache','--console=plain'],environmentKeys:[]}],commandsSha256:'',
      taskKind:'behavior-change',verificationKind:'jvm'}};
  value.adaptation.policySha256=createHash('sha256').update(JSON.stringify(value.adaptation.projectPolicy)).digest('hex');
  value.adaptation.commandsSha256=createHash('sha256').update(JSON.stringify(value.adaptation.commands)).digest('hex');
  value.adaptation.verificationPlanSha256=verificationPlanDigest(value);
  return value;
};

test('adaptation is a separately approved protocol; old contracts retain sealed authority',()=>{
  assert.equal(protocol.inventoryVersion(10),true);
  assert.equal(protocol.continuityVersion(10),true);
  for(const schemaVersion of [4,5,6,7,8,9]) {
    assert.equal(validateAdaptation({schemaVersion}),null);
    assert.throws(()=>validateAdaptation({...contract(),schemaVersion}),/V10/);
  }
  const c=contract();
  assert.equal(validateAdaptation(c).verificationKind,'jvm');
  assert.throws(()=>validateAdaptation({schemaVersion:10}),/snapshot/);
  for(const key of ['profileSha256','inputFingerprint','policySha256','verificationPlanSha256','commandsSha256']) {
    const changed=structuredClone(c);changed.adaptation[key]='unbound';
    assert.throws(()=>validateAdaptation(changed),/fingerprint|digest/);
  }
  for(const key of ['acceptanceCriteria','targetTests','verification','deviceTestsRequired','buildPolicy']) {
    const changed=structuredClone(c);changed[key]=null;
    assert.throws(()=>validateAdaptation(changed),/verification plan changed/);
  }
  for(const key of ['projectPolicy','policySha256','verificationPlanSha256','commands','commandsSha256']) {
    const changed=structuredClone(c);delete changed.adaptation[key];
    assert.throws(()=>validateAdaptation(changed),/fields/);
  }
  const extraPolicy=structuredClone(c);extraPolicy.adaptation.projectPolicy.runAnything=true;
  assert.throws(()=>validateAdaptation(extraPolicy),/project verification policy/);
  const widened=structuredClone(c);widened.adaptation.projectPolicy.allowedTaskPaths.push(':app:publish');
  assert.throws(()=>validateAdaptation(widened),/policy digest/);
  const unauthorized=structuredClone(c);unauthorized.targetTests[0].gradleTask=':app:unlisted';
  unauthorized.adaptation.verificationPlanSha256=verificationPlanDigest(unauthorized);
  assert.throws(()=>validateAdaptation(unauthorized),/outside project verification policy/);
  const wrongCase=structuredClone(c);wrongCase.adaptation.commands[0].criterionId='FAKE-CASE';
  wrongCase.adaptation.commandsSha256=createHash('sha256').update(JSON.stringify(wrongCase.adaptation.commands)).digest('hex');
  wrongCase.adaptation.verificationPlanSha256=verificationPlanDigest(wrongCase);
  assert.throws(()=>validateAdaptation(wrongCase),/criterion ID does not match an approved case/);
  const auxiliary=structuredClone(c);auxiliary.verification.scope={tasks:{assembleTasks:[':app:publish']}};
  auxiliary.adaptation.verificationPlanSha256=verificationPlanDigest(auxiliary);
  assert.throws(()=>validateAdaptation(auxiliary),/selected verification task is outside/);
  const unknown=structuredClone(c);unknown.adaptation.runAnything=true;
  assert.throws(()=>validateAdaptation(unknown),/fields/);
  const injected=structuredClone(c);injected.adaptation.commands[0].args.splice(1,0,'--init-script=evil');
  injected.adaptation.commandsSha256=createHash('sha256').update(JSON.stringify(injected.adaptation.commands)).digest('hex');
  injected.adaptation.verificationPlanSha256=verificationPlanDigest(injected);
  assert.throws(()=>validateAdaptation(injected),/arguments changed/);
});

test('new device verification binds exact device and instrumentation identities',()=>{
  const c=contract();
  c.deviceTestsRequired=true;c.adaptation.verificationKind='device';
  c.adaptation.projectPolicy.enabledKinds.push('device');
  c.adaptation.commands[0].kind='device';
  c.adaptation.commands[0].args=[':app:testDebugUnitTest',
    '-Pandroid.testInstrumentationRunnerArguments.class=sample.Test','--no-configuration-cache','--console=plain'];
  c.adaptation.commandsSha256=createHash('sha256').update(JSON.stringify(c.adaptation.commands)).digest('hex');
  c.adaptation.policySha256=createHash('sha256').update(JSON.stringify(c.adaptation.projectPolicy)).digest('hex');
  c.adaptation.device={serial:'emulator-5680',runner:'androidx.test.runner.AndroidJUnitRunner',
    applicationId:'sample.feature',testApplicationId:'sample.feature.test'};
  c.adaptation.verificationPlanSha256=verificationPlanDigest(c);
  assert.equal(validateAdaptation(c).device.serial,'emulator-5680');
  for(const field of ['serial','runner','applicationId','testApplicationId']) {
    const bad=structuredClone(c);bad.adaptation.device[field]='*; echo bad';
    assert.throws(()=>validateAdaptation(bad),/device/);
  }
  const noDevice={...c,deviceTestsRequired:false,adaptation:{...c.adaptation}};
  noDevice.adaptation.verificationPlanSha256=verificationPlanDigest(noDevice);
  assert.throws(()=>validateAdaptation(noDevice),/deviceTestsRequired/);
  const jvm=structuredClone(c);jvm.adaptation.verificationKind='jvm';
  jvm.adaptation.verificationPlanSha256=verificationPlanDigest(jvm);
  assert.throws(()=>validateAdaptation(jvm),/behavior commands differ|JVM/);
});

test('V10 preserves V9 build-mode validation instead of falling back to legacy strict',()=>{
  assert.equal(protocol.buildMode({schemaVersion:10,buildPolicy:{version:1,buildTaskAllowlistEnabled:false,
    policySha256:null,rules:[]}}),'compatible');
  assert.throws(()=>protocol.buildMode({schemaVersion:10}),/explicit/);
});

test('published contract schema admits V10 only with an explicit adaptation snapshot',()=>{
  const schema=JSON.parse(readFileSync(new URL('../templates/automation/task-contract.schema.json',import.meta.url),'utf8'));
  assert.equal(schema.$id.endsWith(':v10'),true);
  assert.equal(schema.properties.schemaVersion.enum.includes(10),true);
  assert.equal(schema.properties.adaptation.additionalProperties,false);
  assert.deepEqual(schema.properties.adaptation.required,
    ['version','profileSha256','inputFingerprint','projectPolicy','policySha256','verificationPlanSha256','adapterIds','taskKind','verificationKind','commands','commandsSha256']);
  const versionGate=schema.allOf.find(rule=>rule.if?.properties?.schemaVersion?.const===10);
  assert.deepEqual(versionGate.then.required,['adaptation']);
  assert.deepEqual(versionGate.else.not.required,['adaptation']);
  const policyGate=schema.allOf.find(rule=>rule.then?.required?.includes('buildPolicy'));
  assert.deepEqual(policyGate.if.properties.schemaVersion.enum,[9,10]);
});

test('V10 queue preview and approval bind the committed project policy source',()=>{
  const f=fixture({inventoryMode:true});
  try {
    const module={gradlePath:':app',directory:'app',buildFile:'app/build.gradle.kts',type:'application',
      namespace:'example.queue',applicationId:'example.queue',dependencies:[],
      sources:[{name:'main',kind:'production',paths:['app/src/main/**']},
        {name:'test',kind:'test',paths:['app/src/test/**','app/src/androidTest/**']}],
      tasks:[{path:':app:testDebugUnitTest',kind:'unit',variant:'Debug'},
        {path:':app:assembleDebug',kind:'assemble',variant:'Debug'}]};
    f.config.androidProject.capabilities={version:1,buildRoot:'.',modules:[module]};
    f.config.gradleVerification={fullUnitTestTasks:[':app:testDebugUnitTest'],focusedTestTasks:[':app:testDebugUnitTest'],
      assembleTasks:[':app:assembleDebug'],lintTasks:[],deviceTestTasks:[]};
    f.config.lintEnabled=false;
    writeFileSync(join(f.root,'automation/config.json'),JSON.stringify(f.config,null,2)+'\n');
    const policy={version:1,projectIdentity:'git:fixture',buildMode:'compatible',
      allowedTaskPaths:[':app:testDebugUnitTest',':app:assembleDebug'],allowedEnvironmentKeys:[],enabledKinds:['unit','assemble']};
    const policyPath=join(f.root,'automation/project-verification-policy.json');
    writeFileSync(policyPath,JSON.stringify(policy,null,2)+'\n');
    command(f.root,['add','automation/config.json','automation/project-verification-policy.json']);
    command(f.root,['commit','-qm','Record project verification policy']);
    const retry={version:1,maxEnvironmentRetries:1,maxElapsedMs:600000,
      initialDelayMs:1000,maxDelayMs:1000,maxSameFailureRetries:1};
    const c={...taskContract(f,'TASK-ADAPTATION'),schemaVersion:10,
      buildPolicy:{version:1,buildTaskAllowlistEnabled:false,policySha256:null,rules:[]},
      recovery:{...retry,scope:'baseline',maxManualRetries:1},stageRecovery:retry,
      execution:{version:1,maxRunMs:600000,maxStageMs:300000,terminationGraceMs:1000}};
    c.verification.scope={version:3,mode:'bounded',maxManualRetries:1,regressionTests:[],
      tasks:{assembleTasks:[],lintTasks:[],deviceTestTasks:[]}};
    c.adaptation={...contract().adaptation,projectPolicy:policy,
      policySha256:createHash('sha256').update(JSON.stringify(policy)).digest('hex')};
    c.adaptation.commands=structuredClone(c.adaptation.commands);
    c.adaptation.commands[0].criterionId=c.verification.cases[0].id;
    c.adaptation.commands[0].filter=c.targetTests[0].filter;
    c.adaptation.commands[0].args=[':app:testDebugUnitTest','--tests',c.targetTests[0].filter,
      '--no-configuration-cache','--console=plain'];
    c.adaptation.commandsSha256=createHash('sha256').update(JSON.stringify(c.adaptation.commands)).digest('hex');
    c.adaptation.verificationPlanSha256=verificationPlanDigest(c);
    const input={contract:c,plan:'# Complete the exact behavior change and verify the approved target\n',...f.queue.snapshot()};
    assert.throws(()=>f.queue.preview(input),/Approved project profile is missing/);
    refreshProjectProfile({targetDirectory:f.root,level:'static',environment:process.env});
    const profile=readStoredProjectProfile(f.root).profile;
    assert.throws(()=>f.queue.preview(input),/Stored project profile differs from the proposed adaptation/);
    c.adaptation.profileSha256=profileFactsSha256(profile);
    c.adaptation.inputFingerprint=profile.inputsSha256;
    const preview=f.queue.preview(input);
    assert.equal(preview.planningHead,input.planningHead);
    const buildFile=join(f.root,'app/build.gradle.kts');
    const originalBuild=readFileSync(buildFile,'utf8');
    writeFileSync(buildFile,originalBuild+'\n// changed after the planning commit\n');
    refreshProjectProfile({targetDirectory:f.root,level:'static',environment:process.env});
    const drifted=readStoredProjectProfile(f.root).profile;
    c.adaptation.profileSha256=profileFactsSha256(drifted);
    c.adaptation.inputFingerprint=drifted.inputsSha256;
    assert.throws(()=>f.queue.preview(input),/Project build inputs differ from planning HEAD/);
    writeFileSync(buildFile,originalBuild);
    refreshProjectProfile({targetDirectory:f.root,level:'static',environment:process.env});
    const restored=readStoredProjectProfile(f.root).profile;
    c.adaptation.profileSha256=profileFactsSha256(restored);
    c.adaptation.inputFingerprint=restored.inputsSha256;
    assert.equal(preview.verificationPreview.materialDifferences.authority,'none');
    assert(preview.verificationPreview.materialDifferences.stages.some(stage=>
      stage.stage==='focused'&&stage.entries.includes(':app:testDebugUnitTest')&&
      stage.status==='analysisUnavailable'&&stage.analysisStatus==='missing'));
    const buildRoot=realpathSync(f.root),entries=[':app:testDebugUnitTest'];
    const cache=command(f.root,['rev-parse','--path-format=absolute','--git-path','automation-runtime/build-analysis']);
    mkdirSync(cache,{recursive:true});
    const report={version:1,root:buildRoot,entries,args:[],fingerprint:graphPolicy.inputFingerprint(buildRoot,entries),
      result:{ok:true,error:null},nodes:[{task:entries[0],type:'org.gradle.api.tasks.Exec',test:true,
        deleteTargets:[],unknown:['Executable cannot be proven safe']}],unknown:[]};
    const key=graphPolicy.digest({entries,args:[]});
    writeFileSync(join(cache,`${key}.json`),JSON.stringify(report));
    const withGraph=f.queue.preview(input).verificationPreview.materialDifferences;
    assert.equal(withGraph.authority,'none');
    assert(withGraph.stages.some(stage=>stage.stage==='focused'&&stage.analysisStatus==='current'&&
      stage.status==='requiresRevision'&&stage.differences.some(change=>change.code==='UNKNOWN_ACTION')));
    const unsafeDraft=f.queue.draft(input);
    assert.match(f.queue.approvalText(unsafeDraft),/UNKNOWN_ACTION/);
    assert.throws(()=>f.queue.enqueue(unsafeDraft.key,unsafeDraft.digest,f.queue.approvalText(unsafeDraft)),
      /exceeds the reviewed policy/);
    unlinkSync(join(cache,`${key}.json`));
    const draft=f.queue.draft(input);
    writeFileSync(buildFile,originalBuild+'\n// unresolved dynamic input\ndef value = System.getenv(keyFromPlugin)\n');
    const incompletePreview=previewProjectProfileRefresh({targetDirectory:f.root,level:'static',environment:process.env});
    assert.equal(incompletePreview.profile.inputs.complete,false);
    assert(incompletePreview.profile.diagnostics.some(item=>item.code==='INPUT_MODEL_UNSUPPORTED'));
    refreshProjectProfile({targetDirectory:f.root,level:'static',environment:process.env});
    const incomplete=readStoredProjectProfile(f.root).profile;
    assert.equal(incomplete.inputs.complete,false);
    const incompleteContract=structuredClone(c);
    incompleteContract.adaptation.profileSha256=profileFactsSha256(incomplete);
    incompleteContract.adaptation.inputFingerprint=incomplete.inputsSha256;
    rmSync(cache,{recursive:true,force:true});
    assert.throws(()=>f.queue.preview({...input,contract:incompleteContract}),/Project inputs changed after profile approval/);
    assert.throws(()=>f.queue.enqueue(draft.key,draft.digest,f.queue.approvalText(draft)),
      /Stored project profile differs from the proposed adaptation/);
    writeFileSync(buildFile,originalBuild);
    refreshProjectProfile({targetDirectory:f.root,level:'static',environment:process.env});
    const item=f.queue.enqueue(draft.key,draft.digest,f.queue.approvalText(draft));
    assertAuthorized(item);
    // An adapter identity change on an already approved V10 item must fail at
    // the queue boundary without replacing its original clock or recovery use.
    const originalItem=f.queue.item(item.key);
    const deadline=Date.now()+120000;
    f.queue.storage.transaction(document=>{
      const pending=document.items.find(value=>value.key===item.key);
      pending.executionDeadline=deadline;
      pending.preRedResumptions=[{phase:'red',ledgerSha256:'a'.repeat(64)}];
      pending.contract.adaptation.adapterIds=['changed-adapter'];
    });
    assert.equal(f.queue.reserve(),null);
    const rejected=f.queue.item(item.key);
    assert.match(rejected.waitingReason,/fresh approval required/);
    assert.equal(rejected.key,item.key);
    assert.equal(rejected.executionDeadline,deadline);
    assert.equal(rejected.preRedResumptions.length,1);
    assert.equal(rejected.runId,null);
    assert.equal(f.queue.storage.read().runs.length,0);
    f.queue.storage.transaction(document=>{
      document.items[document.items.findIndex(value=>value.key===item.key)]=originalItem;
    });
    const arguments_=gradleArguments(c,[':app:testDebugUnitTest'],f.config,f.root);
    assert(arguments_.includes('-Dorchestrator.buildMode=compatible'));
    const swappedStage=structuredClone(c);
    swappedStage.verification.scope.tasks.assembleTasks=[':app:assembleDebug'];
    swappedStage.adaptation.commands.push({...swappedStage.adaptation.commands[0],purpose:'auxiliary',criterionId:null,
      task:':app:assembleDebug',localTask:':app:assembleDebug',kind:'assemble',filter:null,
      args:[':app:assembleDebug','--no-configuration-cache','--console=plain']});
    swappedStage.adaptation.commandsSha256=createHash('sha256').update(JSON.stringify(swappedStage.adaptation.commands)).digest('hex');
    assert.throws(()=>gradleArguments(swappedStage,[':app:assembleDebug'],f.config,f.root,'focused'),/execution stage/);
    assert.throws(()=>gradleArguments(swappedStage,[':app:testDebugUnitTest'],f.config,f.root,'build'),/execution stage/);
    assert(gradleArguments(swappedStage,[':app:assembleDebug'],f.config,f.root,'build').includes('-Dorchestrator.buildMode=compatible'));
    const mapped=structuredClone(swappedStage);
    mapped.acceptanceCriteria.push('Debug artifact compiles');
    mapped.verification.criteriaEvidence=[{criterion:2,kind:'build',references:[':app:assembleDebug'],obligation:'compile'}];
    mapped.adaptation.verificationPlanSha256=verificationPlanDigest(mapped);
    validateInventoryContract(mapped,f.config);
    const unexecutedBuild=structuredClone(mapped);
    unexecutedBuild.verification.scope.tasks.assembleTasks=[];
    unexecutedBuild.adaptation.commands=unexecutedBuild.adaptation.commands.filter(command=>command.purpose!=='auxiliary');
    unexecutedBuild.adaptation.commandsSha256=createHash('sha256').update(JSON.stringify(unexecutedBuild.adaptation.commands)).digest('hex');
    unexecutedBuild.adaptation.verificationPlanSha256=verificationPlanDigest(unexecutedBuild);
    assert.throws(()=>validateInventoryContract(unexecutedBuild,f.config),/selected and sealed assemble task/);
    const missingObligation=structuredClone(mapped);
    delete missingObligation.verification.criteriaEvidence[0].obligation;
    missingObligation.adaptation.verificationPlanSha256=verificationPlanDigest(missingObligation);
    assert.throws(()=>validateInventoryContract(missingObligation,f.config),/criterion evidence/);
    const buildAsBehavior=structuredClone(mapped);
    buildAsBehavior.verification.criteriaEvidence[0].obligation='behavior';
    buildAsBehavior.adaptation.verificationPlanSha256=verificationPlanDigest(buildAsBehavior);
    assert.throws(()=>validateInventoryContract(buildAsBehavior,f.config),/applicable behavior or compile obligation/);
    const wrongCriterion=structuredClone(mapped);
    wrongCriterion.verification.criteriaEvidence=[{criterion:2,kind:'behavior',references:[wrongCriterion.verification.cases[0].id],obligation:'behavior'}];
    wrongCriterion.adaptation.verificationPlanSha256=verificationPlanDigest(wrongCriterion);
    assert.throws(()=>validateInventoryContract(wrongCriterion,f.config),/same acceptance criterion/);
    const commandAltered=structuredClone(c);commandAltered.adaptation.commands[0].args.push('--init-script=evil');
    assert.throws(()=>gradleArguments(commandAltered,[':app:testDebugUnitTest'],f.config,f.root),/snapshot changed/);
    const crossBuild=structuredClone(c);crossBuild.adaptation.commands[0].buildId=':foreign';
    crossBuild.adaptation.commandsSha256=createHash('sha256').update(JSON.stringify(crossBuild.adaptation.commands)).digest('hex');
    assert.throws(()=>gradleArguments(crossBuild,[':app:testDebugUnitTest'],f.config,f.root),/build identity/);
    const widenedFilter=structuredClone(c);widenedFilter.targetTests[0].filter='TASK-ADAPTATION*';
    assert.throws(()=>gradleArguments(widenedFilter,[':app:testDebugUnitTest'],f.config,f.root),/test filter/);
    writeFileSync(policyPath,JSON.stringify({...policy,allowedTaskPaths:[':app:publish']})+'\n');
    assert.throws(()=>f.queue.preview(input),/policy changed after planning/);
    const altered=structuredClone(item);altered.contract.adaptation.projectPolicy.allowedTaskPaths.push(':app:publish');
    assert.throws(()=>assertAuthorized(altered),/fresh approval/);
    assert.equal(f.queue.reserve(),null);
    const waiting=f.queue.item(item.key);
    assert.equal(waiting.state,'WAITING_PRECONDITION');
    assert.equal(waiting.precondition.reasonCode,'EXECUTION_CONFIG_CHANGED');
    assert.equal(waiting.digest,item.digest);
    assert.equal(waiting.taskRoot,null);
    writeFileSync(policyPath,JSON.stringify(policy,null,2)+'\n');
    f.queue.storage.transaction(document=>{
      document.items.find(candidate=>candidate.key===item.key).contract.adaptation.projectPolicy.allowedTaskPaths.push(':app:publish');
    });
    assert.equal(f.queue.reserve(),null);
    const tampered=f.queue.item(item.key);
    assert.match(tampered.waitingReason,/fresh approval/);
    assert.equal(tampered.runId,null);
    assert.equal(tampered.taskRoot,null);
    const delegatedContract=structuredClone(c);
    delegatedContract.id='TASK-DELEGATED';
    delegatedContract.planPath='docs/plans/TASK-DELEGATED.md';
    delegatedContract.maxChangedFiles=delegatedContract.allowedPaths.length;
    delegatedContract.continuity={version:1,isolatedAutoIntegration:true,planningRefresh:'reject',
      planningInputs:['app/src/main/java/**']};
    delegatedContract.modelContinuation={version:1,maxContinuations:1,maxCalls:4,maxElapsedMs:170000,stepLimit:64};
    delegatedContract.adaptation.verificationPlanSha256=verificationPlanDigest(delegatedContract);
    const delegatedInput={contract:delegatedContract,plan:'# Complete the delegated V10 behavior change\n',
      ...f.queue.snapshot(),workspaceStrategy:'isolatedWorktree',commitPolicy:'autoCommit'};
    const hash=value=>createHash('sha256').update(value).digest('hex');
    const expiresAt=new Date(Date.now()+60000).toISOString();
    const cleanupExpiresAt=new Date(Date.now()+120000).toISOString();
    const grant={version:1,id:'grant-v10',runId:'batch-v10',sourceRoot:f.root,
      originalHead:command(f.root,['rev-parse',`${delegatedInput.planningHead}^`]),
      planningHead:delegatedInput.planningHead,targetBranch:delegatedInput.targetBranch,
      upgradePaths:['automation/config.json','automation/project-verification-policy.json'],
      requestSha256:hash('exact V10 requirement'),candidateSha256:'a'.repeat(64),
      configSha256:hash(readFileSync(join(f.root,'automation/config.json'))),
      taskId:delegatedContract.id,allowedPaths:delegatedContract.allowedPaths,
      targetTests:delegatedContract.targetTests,workspaceStrategy:'isolatedWorktree',commitPolicy:'autoCommit',
      expiresAt,cleanupExpiresAt,
      policies:{recovery:delegatedContract.recovery,execution:delegatedContract.execution,
        stageRecovery:delegatedContract.stageRecovery,continuity:delegatedContract.continuity,
        modelContinuation:delegatedContract.modelContinuation,maxFixLoops:delegatedContract.maxFixLoops,
        deviceTestsRequired:delegatedContract.deviceTestsRequired,
        verificationScope:delegatedContract.verification.scope,
        maxPreparationFixes:delegatedContract.verification.maxPreparationFixes,
        inventory:delegatedContract.verification.inventory,buildPolicy:delegatedContract.buildPolicy}};
    const context={id:grant.id,sessionID:'v10-native-session',messageID:'v10-planner-message'};
    f.queue.control('pause');
    f.queue.setRunScope({version:1,runId:grant.runId,taskKeys:[`${grant.taskId}@1`],
      expiresAt,cleanupExpiresAt});
    f.queue.checkedDelegation=(document,id)=>delegationRecord(document,id);
    f.queue.storage.transaction(document=>{
      document.delegations=[{grant,grantSha256:hash(JSON.stringify(grant)),
        createdAt:new Date().toISOString(),sessionID:null,requestMessage:null,draft:null,consumedAt:null}];
    });
    f.queue.bindDelegation(grant.id,context.sessionID,'exact V10 requirement');
    const widenedDelegation=structuredClone(delegatedInput);
    widenedDelegation.contract.allowedPaths.push('app/src/main/java/Other.kt');
    assert.throws(()=>f.queue.draft(widenedDelegation,undefined,context),
      /Delegated paths or test targets changed/);
    const delegatedDraft=f.queue.draft(delegatedInput,undefined,context);
    assert.equal(delegatedDraft.contract.adaptation.profileSha256,c.adaptation.profileSha256);
    assert.equal(delegatedDraft.contract.adaptation.policySha256,c.adaptation.policySha256);
    assert.throws(()=>f.queue.enqueue(delegatedDraft.key,delegatedDraft.digest,
      f.queue.approvalText(delegatedDraft)),/atomic grant consumption/);
    assert.throws(()=>f.queue.enqueue(delegatedDraft.key,'changed',
      f.queue.approvalText(delegatedDraft),undefined,context));
    f.queue.storage.transaction(document=>{
      document.delegations[0].grant.targetTests[0].filter='OtherTest';
    });
    assert.throws(()=>f.queue.enqueue(delegatedDraft.key,delegatedDraft.digest,
      f.queue.approvalText(delegatedDraft),undefined,context),/Delegation grant changed/);
    f.queue.storage.transaction(document=>{
      document.delegations[0].grant.targetTests[0].filter=delegatedContract.targetTests[0].filter;
    });
    assert.equal(f.queue.storage.read().delegations[0].consumedAt,null);
    const delegatedItem=f.queue.enqueue(delegatedDraft.key,delegatedDraft.digest,
      f.queue.approvalText(delegatedDraft),undefined,context);
    assert.equal(delegatedItem.authorization.source,'delegatedApproval');
    assert.equal(delegatedItem.authorization.delegation.planSha256,delegatedDraft.planSha256);
    assert.equal(delegatedItem.authorization.delegation.contractSha256,delegatedDraft.contractSha256);
    assertAuthorized(delegatedItem);
    assert.notEqual(f.queue.storage.read().delegations[0].consumedAt,null);
  } finally {f.cleanup();}
});
