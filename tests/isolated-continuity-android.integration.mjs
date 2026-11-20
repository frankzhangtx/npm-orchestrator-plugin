import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { discoverGradleProjectConfiguration, planAdaptiveProjectTemplates, refreshProjectProfile,
  readStoredProjectProfile, selectTaskVerification, suggestProjectVerificationPolicy,
  previewProjectPolicy, applyProjectPolicy } from '../dist/index.js';
import { profileFactsSha256 } from '../dist/adaptation/policy.js';
import { projectIdentity } from '../dist/adaptation/fingerprint.js';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fixture, taskContract, command, run } from './queue-fixture.mjs';

const files = root => existsSync(root) ? readdirSync(root,{withFileTypes:true}).flatMap(e=>e.isDirectory()?files(join(root,e.name)):[join(root,e.name)]) : [];
function write(root,path,text,mode) {
  const file=join(root,path);mkdirSync(dirname(file),{recursive:true});writeFileSync(file,text,mode?{mode}:undefined);
}

const v10 = process.env.ORCHESTRATOR_V10_CONTINUITY === '1';
const v10Recovery = v10 && process.env.ORCHESTRATOR_V10_RECOVERY === '1';
const v10Resume = v10 && process.env.ORCHESTRATOR_V10_RESUME === '1';
const v10PrivateStale = v10 && process.env.ORCHESTRATOR_V10_PRIVATE_STALE === '1';
const v10ScriptEnv = v10 && process.env.ORCHESTRATOR_V10_SCRIPT_ENV === '1';
const v10StageDrift = v10 && process.env.ORCHESTRATOR_V10_STAGE_DRIFT === '1';
const v10RedDrift = v10 && process.env.ORCHESTRATOR_V10_RED_DRIFT === '1';
const v10ReviewStartDrift = v10 && process.env.ORCHESTRATOR_V10_REVIEW_START_DRIFT === '1';
const v10ReviewSubmitDrift = v10 && process.env.ORCHESTRATOR_V10_REVIEW_SUBMIT_DRIFT === '1';
const v10IntegrationDrift = v10 && process.env.ORCHESTRATOR_V10_INTEGRATION_DRIFT === '1';
const v10VerifiedRecover = v10 && process.env.ORCHESTRATOR_V10_VERIFIED_RECOVER === '1';
const v10PreMergeDrift = v10 && (process.env.ORCHESTRATOR_V10_PRE_MERGE_DRIFT === '1' || v10VerifiedRecover);
const v10ServiceStale = v10 && process.env.ORCHESTRATOR_V10_SERVICE_STALE === '1';
const v10ServiceRecover = v10 && process.env.ORCHESTRATOR_V10_SERVICE_RECOVER === '1';
const v10KillRevision = v10 && process.env.ORCHESTRATOR_V10_KILL_REVISION === '1';
const v10KillRevisionTamper = v10 && process.env.ORCHESTRATOR_V10_KILL_REVISION_TAMPER === '1';
const v10ForceKill = v10 && (process.env.ORCHESTRATOR_V10_FORCE_KILL === '1' || v10KillRevision || v10KillRevisionTamper);
const v10ReviewKill = v10 && process.env.ORCHESTRATOR_V10_REVIEW_KILL === '1';
const v10ReviewTamper = v10 && process.env.ORCHESTRATOR_V10_REVIEW_TAMPER === '1';
const v10ReviewDrift = v10 && process.env.ORCHESTRATOR_V10_REVIEW_DRIFT === '1';
const v10StaleWorker = v10 && (process.env.ORCHESTRATOR_V10_STALE_WORKER === '1' || v10PrivateStale || v10ScriptEnv || v10ServiceStale || v10ServiceRecover);
const v10StaleRecover = v10StaleWorker && process.env.ORCHESTRATOR_V10_STALE_RECOVER === '1';
const v10Assemble = v10 && process.env.ORCHESTRATOR_V10_ASSEMBLE === '1';
const v10FileTree = v10 && process.env.ORCHESTRATOR_V10_FILE_TREE === '1';
const v10FlatDir = v10 && process.env.ORCHESTRATOR_V10_FLAT_DIR === '1';
const v10Bootstrap = v10 && process.env.ORCHESTRATOR_V10_BOOTSTRAP_POLICY === '1';
const require=createRequire(import.meta.url);
const {verificationPlanDigest}=require('../templates/automation/verification/adaptation-contract.cjs');
test(v10Bootstrap ? 'real Android V10 queue bootstraps a reviewed policy candidate before approval' :
  v10Assemble ? 'real Android V10 queue maps explicit assemble to Review compile evidence' :
  v10FileTree ? 'real Android V10 binds a literal dependency file tree through local integration' :
  v10FlatDir ? 'real Android V10 binds a literal flatDir repository through local integration' :
  v10StaleRecover ? 'real Android V10 queue requires a new proposal after stale worker refusal' :
  v10PrivateStale ? 'real Android V10 queue refuses changed declared private input before Coder' :
  v10ScriptEnv ? 'real Android V10 queue refuses changed script-read environment input before Coder' :
  v10StageDrift ? 'real Android V10 blocks private input drift between RED and GREEN' :
  v10RedDrift ? 'real Android V10 blocks private input drift at RED entry' :
  v10ReviewStartDrift ? 'real Android V10 blocks private input drift at Review start' :
  v10ReviewSubmitDrift ? 'real Android V10 blocks private input drift at Review submission' :
  v10IntegrationDrift ? 'real Android V10 blocks private input drift after integration verification' :
  v10VerifiedRecover ? 'real Android V10 refuses stale VERIFIED recovery and integrates the original candidate after input restoration' :
  v10PreMergeDrift ? 'real Android V10 blocks private input drift before target fast-forward' :
  v10ReviewDrift ? 'real Android V10 refuses drifted reviewer recovery but permits approved archival' :
  v10ReviewTamper ? 'real Android V10 refuses stale Worker-stop evidence for reviewer recovery' :
  v10ReviewKill ? 'real Android V10 resumes independent Review after a supervised Worker is killed' :
  v10Resume ? 'real Android V10 resumes a diagnosed pre-RED failure only with approved private inputs' :
  v10KillRevisionTamper ? 'real Android V10 refuses a killed Coder revision with stale stop evidence' :
  v10KillRevision ? 'real Android V10 archives a killed Coder and completes an explicitly approved bounded revision' :
  v10ForceKill ? 'real Android V10 retains the candidate and requires new approval after a supervised Worker is killed' :
  v10ServiceRecover ? 'real Android V10 restarts a stale background service before a newly approved task' :
  v10ServiceStale ? 'real Android V10 background service refuses a worker with stale SDK environment' :
  v10StaleWorker ? 'real Android V10 queue refuses a worker with stale SDK environment' :
  v10Recovery ? 'real Android V10 queue resumes an interrupted Reviewer with retained RED and fresh GREEN' :
  v10 ? 'real Android V10 queue binds profile and approved behavior through integration' :
  'real Android queue automatically integrates isolated tasks and refreshes a dependent planning baseline', {timeout:1500000},async()=>{
  const artifacts=resolve(process.env.ORCHESTRATOR_CONTINUITY_ARTIFACTS??tmpdir());mkdirSync(artifacts,{recursive:true});
  const f=fixture({artifactRoot:artifacts,inventoryMode:true,workspaceStrategy:'isolatedWorktree',commitPolicy:'autoCommit',autoCleanupWorktrees:true});
  console.log('Retained Android continuity artifacts: '+f.base);
  const sdk=process.env.ANDROID_HOME??join(homedir(),'Library/Android/sdk');
  const gradle=process.env.ORCHESTRATOR_TEST_GRADLE??files(join(homedir(),'.gradle/wrapper/dists/gradle-9.4.1-all')).find(p=>p.endsWith('/bin/gradle'));
  const junit=files(join(homedir(),'.gradle/caches/modules-2/files-2.1/junit/junit')).find(p=>p.endsWith('.jar')&&!/-sources|-javadoc/.test(p));
  const hamcrest=files(join(homedir(),'.gradle/caches/modules-2/files-2.1/org.hamcrest/hamcrest-core')).find(p=>p.endsWith('.jar')&&!/-sources|-javadoc/.test(p));
  assert(gradle&&junit&&hamcrest&&existsSync(sdk),'Cached Gradle, JUnit and Android SDK are required');
  f.env.ANDROID_HOME=sdk;f.env.ANDROID_SDK_ROOT=sdk;
  write(f.root,'.gitignore',readFileSync(join(f.root,'.gitignore'),'utf8')+'local.properties\n');
  write(f.root,'local.properties',`sdk.dir=${sdk}\n`);
  write(f.root,'settings.gradle.kts','pluginManagement { repositories { google(); mavenCentral(); gradlePluginPortal() } }\ndependencyResolutionManagement { repositories { google(); mavenCentral() } }\nrootProject.name="continuity-android"\ninclude(":app")\n');
  write(f.root,'build.gradle',`plugins { id 'com.android.library' version '${process.env.ORCHESTRATOR_TEST_AGP??'9.2.1'}' apply false }\n`);
  unlinkSync(join(f.root,'app/build.gradle.kts'));
  if(v10FileTree||v10FlatDir) {
    write(f.root,'app/libs/junit.jar',readFileSync(junit));
    write(f.root,'app/libs/hamcrest.jar',readFileSync(hamcrest));
  }
  write(f.root,'app/build.gradle',`plugins { id 'com.android.library' }
${v10ScriptEnv?"def privateInput = System.getenv('ORCHESTRATOR_FIXTURE_SECRET')":''}
android { namespace='example.continuity'; compileSdk=36; defaultConfig { minSdk=23 } }
androidComponents { beforeVariants(selector().all()) { v -> if(v.buildType!='debug') v.enable=false; else v.enableUnitTest=true } }
${v10FlatDir?"repositories { google(); mavenCentral(); flatDir { dirs 'libs' } }":''}
dependencies { ${v10FileTree?"testImplementation fileTree(dir: 'libs', include: ['*.jar'])":v10FlatDir?"testImplementation name: 'junit'; testImplementation name: 'hamcrest'":`testImplementation files(${JSON.stringify(junit)},${JSON.stringify(hamcrest)})`} }
`);
  write(f.root,'app/src/main/AndroidManifest.xml','<manifest />\n');
  write(f.root,'gradle.properties','org.gradle.workers.max=2\norg.gradle.daemon=false\n');
  write(f.root,'gradle/wrapper/gradle-wrapper.properties','distributionUrl=local-verified-fixture\n');
  if(v10PrivateStale||v10StageDrift||v10RedDrift||v10ReviewStartDrift||v10ReviewSubmitDrift||v10ReviewDrift||v10KillRevision||v10Resume) {
    f.env.PRIVATE_REPOSITORY_TOKEN='approved-private-value';
    write(f.root,'automation/project-inputs.json',JSON.stringify({version:1,files:[],
      environmentKeys:['PRIVATE_REPOSITORY_TOKEN']})+'\n');
  }
  if(v10IntegrationDrift||v10PreMergeDrift) {
    write(f.root,'.gitignore',readFileSync(join(f.root,'.gitignore'),'utf8')+'private.properties\n');
    write(f.root,'private.properties','repository.user=approved\n');
    write(f.root,'automation/project-inputs.json',JSON.stringify({version:1,files:['private.properties'],environmentKeys:[]})+'\n');
  }
  if(v10ScriptEnv) f.env.ORCHESTRATOR_FIXTURE_SECRET='approved-script-value';
  write(f.root,'gradlew',`#!/usr/bin/env node
if(${JSON.stringify(v10IntegrationDrift)} && process.env.AUTOMATION_STAGE_RECOVERY_PHASE==='integration') {
 const fs=require('node:fs'),marker=${JSON.stringify(join(f.base,'integration-drift.injected'))};
 if(!fs.existsSync(marker)) {
  fs.writeFileSync(${JSON.stringify(join(f.root,'private.properties'))},${JSON.stringify('repository.user=changed\n')});
  fs.writeFileSync(marker,'injected');
 }
}
const r=require('node:child_process').spawnSync(${JSON.stringify(gradle)},['--offline','--no-daemon',...process.argv.slice(2)],{stdio:'inherit'});process.exit(r.status??1);
`,0o755);
  for(const name of ['Domain','TaskA','TaskB'])write(f.root,`app/src/main/java/example/${name}.java`,`package example; public class ${name} { public static int answer() { return 42; } }\n`);
  write(f.root,'app/src/test/java/example/LegacyTest.java','package example; import org.junit.*; public class LegacyTest { @Test public void preserved() { Assert.assertEquals(42, Domain.answer()); } }\n');
  if(v10PreMergeDrift) {
    const marker=join(f.base,'pre-merge-drift.injected'),preload=join(f.base,'pre-merge-drift.mjs');
    writeFileSync(preload,`import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
const rename=fs.renameSync;
fs.renameSync=(...args)=>{
 rename(...args);
 if(String(args[1]).endsWith('/commit-transaction.json')&&!fs.existsSync(${JSON.stringify(marker)})) {
  const transaction=JSON.parse(fs.readFileSync(args[1]));
  if(transaction.stage==='VERIFIED') {
   fs.writeFileSync(${JSON.stringify(join(f.root,'private.properties'))},${JSON.stringify('repository.user=changed\n')});
   fs.writeFileSync(${JSON.stringify(marker)},'injected');
  }
 }
};
syncBuiltinESMExports();\n`);
    f.env.NODE_OPTIONS=`--import=${preload}`;
    process.env.NODE_OPTIONS=f.env.NODE_OPTIONS;
  }
  const processRunner=(exe,args,options={})=>{
    const r=spawnSync(exe,args,{cwd:options.cwd??f.root,env:f.env,encoding:'utf8',timeout:options.timeoutMs??240000,maxBuffer:16*1024*1024});
    return {status:r.status,stdout:r.stdout??'',stderr:r.stderr??'',error:r.error?.message??null};
  };
  const discovery=discoverGradleProjectConfiguration(f.root,processRunner,{timeoutMs:240000});
  write(f.base,'discovery.json',JSON.stringify(discovery,null,2));
  const plan=planAdaptiveProjectTemplates(f.root,{projectDetection:discovery.detection,gradleVerification:discovery.gradleVerification});
  Object.assign(f.config,{androidProject:plan.automationConfig.androidProject,gradleVerification:plan.automationConfig.gradleVerification,protectedPaths:plan.automationConfig.protectedPaths});
  write(f.root,'automation/config.json',JSON.stringify(f.config,null,2));
  let projectPolicy=v10?{version:1,projectIdentity:projectIdentity(f.root,f.root),buildMode:'compatible',
    allowedTaskPaths:v10Assemble?[':app:testDebugUnitTest',':app:assembleDebug']:[':app:testDebugUnitTest'],
    allowedEnvironmentKeys:[],enabledKinds:v10Assemble?['unit','assemble']:['unit']}:null;
  if(projectPolicy&&!v10Bootstrap) write(f.root,'automation/project-verification-policy.json',JSON.stringify(projectPolicy,null,2)+'\n');
  const agent=join(f.bin,'opencode'),prefix=readFileSync(agent,'utf8').split("if(args[0]!=='run')")[0];
  writeFileSync(agent,prefix+`if(args[0]!=='run')process.exit(3);
const role=args[args.indexOf('--agent')+1],id=args.at(-1).match(/TASK-[A-Z0-9-]+/)[0],name='Task'+id.split('-').at(-1);
const run=(script,extra=[])=>{ const r=cp.spawnSync('./scripts/automation/'+script+'.sh',[id,...extra],{stdio:'inherit'});if(r.status!==0)process.exit(r.status||1); };
fs.appendFileSync(${JSON.stringify(join(f.base,'model-fixture-calls.jsonl'))},JSON.stringify({id,role})+'\\n');
if(role==='scheduled-coder') {
 const calls=fs.readFileSync(${JSON.stringify(join(f.base,'model-fixture-calls.jsonl'))},'utf8').trim().split('\\n').map(JSON.parse);
 const firstResumeCoder=${JSON.stringify(v10Resume)} && calls.filter(call=>call.id===id&&call.role===role).length===1;
 fs.writeFileSync('app/src/test/java/example/'+name+'Test.java','package example; import org.junit.*; '+(firstResumeCoder?'import missing.OnlyFirstAttempt; ':'')+'public class '+name+'Test { @Test public void approved() { Assert.assertEquals("approved answer", 43, '+name+'.answer()); } }\\n');
 if(${JSON.stringify(v10RedDrift)})process.env.PRIVATE_REPOSITORY_TOKEN='changed-before-red';
 run('record-red');
 fs.writeFileSync('app/src/main/java/example/'+name+'.java','package example; public class '+name+' { public static int answer() { return 43; } }\\n');
 if(${JSON.stringify(v10StageDrift)})process.env.PRIVATE_REPOSITORY_TOKEN='changed-after-red';
 run('quality-gate');
} else if(role==='scheduled-reviewer'){
 const calls=fs.readFileSync(${JSON.stringify(join(f.base,'model-fixture-calls.jsonl'))},'utf8').trim().split('\\n').map(JSON.parse);
 if(${JSON.stringify(v10Recovery)} && calls.filter(call=>call.id===id&&call.role===role).length===1)process.exit(7);
 run('submit-review',['APPROVED','Independent fixture review checks scoped implementation and actual Android verification.']);
}
else process.exit(4);
`);
  if(v10ReviewStartDrift) {
    const reviewScript=join(f.root,'scripts/automation/begin-review.sh');
    const script=readFileSync(reviewScript,'utf8');
    assert(script.includes('automation_recheck_project_profile "$task_id"'));
    writeFileSync(reviewScript,script.replace('automation_recheck_project_profile "$task_id"',
      'export PRIVATE_REPOSITORY_TOKEN=changed-before-review-start\nautomation_recheck_project_profile "$task_id"'));
  }
  if(v10ReviewSubmitDrift) {
    const reviewScript=join(f.root,'scripts/automation/submit-review.sh');
    const script=readFileSync(reviewScript,'utf8');
    assert(script.includes('automation_recheck_project_profile "$task_id"'));
    writeFileSync(reviewScript,script.replace('automation_recheck_project_profile "$task_id"',
      'export PRIVATE_REPOSITORY_TOKEN=changed-before-review-submit\nautomation_recheck_project_profile "$task_id"'));
  }
  command(f.root,['add','.']);command(f.root,['commit','-qm','Real Android continuity fixture']);
  let approvedProfile=null;
  if(v10) {
 for(const key of ['PATH','ANDROID_HOME','ANDROID_SDK_ROOT',...(v10PrivateStale||v10StageDrift||v10RedDrift||v10ReviewStartDrift||v10ReviewSubmitDrift||v10ReviewDrift||v10KillRevision||v10Resume?['PRIVATE_REPOSITORY_TOKEN']:[]),...(v10ScriptEnv?['ORCHESTRATOR_FIXTURE_SECRET']:[])]) process.env[key]=f.env[key];
    refreshProjectProfile({targetDirectory:f.root,level:'configuration',environment:f.env,
      timeoutMs:240000});
    approvedProfile=readStoredProjectProfile(f.root)?.profile;
    if(v10Bootstrap) {
      const request={version:1,taskKind:'behavior-change',criteria:[{id:'APPROVED-ANSWER',
        testSourcePath:'app/src/test/java/example/TaskATest.java',filter:'example.TaskATest.approved'}],
        affectedPaths:['app/src/main/java/example/TaskA.java'],includeAssemble:false,
        includeLint:false,variants:'debug',environmentKeys:[]};
      const suggestion=suggestProjectVerificationPolicy(approvedProfile,request);
      assert.equal(suggestion.status,'requiresReview',JSON.stringify(suggestion.gaps));
      assert.equal(suggestion.authority,'none');
      assert.deepEqual(suggestion.policy.allowedTaskPaths,[':app:testDebugUnitTest']);
      const preview=previewProjectPolicy(f.root,suggestion.policy);
      assert.equal(preview.status,'requiresReview');
      applyProjectPolicy(f.root,suggestion.policy,preview.currentSha256,preview.candidateSha256);
      projectPolicy=suggestion.policy;
      command(f.root,['add','automation/project-verification-policy.json']);
      command(f.root,['commit','-qm','Approve exact project verification policy']);
      refreshProjectProfile({targetDirectory:f.root,level:'configuration',environment:f.env,
        timeoutMs:240000});
      approvedProfile=readStoredProjectProfile(f.root)?.profile;
      write(f.base,'v10-policy-suggestion.json',JSON.stringify(suggestion,null,2));
    }
    write(f.base,'v10-profile.json',JSON.stringify(approvedProfile,null,2));
    assert.equal(approvedProfile?.status,'available',JSON.stringify(approvedProfile?.diagnostics));
    assert.equal(approvedProfile.inputs.complete,true,JSON.stringify(approvedProfile.inputs.unknownInputs));
    if(v10ScriptEnv) assert(approvedProfile.inputs.environmentKeys.includes('ORCHESTRATOR_FIXTURE_SECRET'));
    if(v10FileTree) assert.deepEqual(approvedProfile.inputs.files.filter(file=>file.startsWith('app/libs/')&&file.endsWith('.jar')).sort(),
      ['app/libs/hamcrest.jar','app/libs/junit.jar']);
    if(v10FlatDir) assert.deepEqual(approvedProfile.inputs.files.filter(file=>file.startsWith('app/libs/')&&file.endsWith('.jar')).sort(),
      ['app/libs/hamcrest.jar','app/libs/junit.jar']);
  }
  const baseline=command(f.root,['rev-parse','main']);
  const enqueueTask=(letter,dependencies=letter==='B'?['TASK-REAL-A']:[],revision=null)=>{
    const id=revision?'TASK-REAL-REV-'+letter:'TASK-REAL-'+letter,name='Task'+letter,value=taskContract(f,id);
    Object.assign(value,{schemaVersion:8,allowedPaths:[`app/src/main/java/example/${name}.java`,`app/src/test/java/example/${name}Test.java`],
      forbiddenPaths:f.config.protectedPaths,targetTests:[{gradleTask:':app:testDebugUnitTest',filter:'example.*'}],
      recovery:{version:1,scope:'baseline',maxEnvironmentRetries:0,maxManualRetries:v10ForceKill?1:0,maxElapsedMs:900000,initialDelayMs:1000,maxDelayMs:1000,maxSameFailureRetries:0},
      execution:{version:1,maxRunMs:600000,maxStageMs:300000,terminationGraceMs:1000},
      stageRecovery:{version:1,maxEnvironmentRetries:0,maxElapsedMs:900000,initialDelayMs:1000,maxDelayMs:1000,maxSameFailureRetries:0},
      continuity:{version:1,isolatedAutoIntegration:true,planningRefresh:'completedQueueTasks',planningInputs:[`app/src/main/java/example/${name}.java`,`app/src/test/java/example/${name}Test.java`,'app/src/main/java/example/Domain.java','app/src/test/java/example/LegacyTest.java']}});
    if(v10KillRevision||v10KillRevisionTamper) value.revisionPolicy={version:1,maxCompatibilityRevisions:0,
      maxSupplementalRevisions:1,autoWithinScope:false};
    value.verification.cases=[{id:'APPROVED-ANSWER',criterion:1,intent:'change',before:'fail',after:'pass',source:'userRequirement',
      test:{target:0,className:'example.'+name+'Test',name:'approved'},expectedFailure:{type:'java.lang.AssertionError',messageIncludes:'approved answer',origin:'Approved task-specific answer assertion'}}];
    if(v10) {
      const request={version:1,taskKind:'behavior-change',criteria:[{id:'APPROVED-ANSWER',
        testSourcePath:`app/src/test/java/example/${name}Test.java`,filter:`example.${name}Test.approved`}],
        affectedPaths:[`app/src/main/java/example/${name}.java`],includeAssemble:v10Assemble,
        includeLint:false,variants:'debug',environmentKeys:[]};
      const selected=selectTaskVerification(approvedProfile,projectPolicy,request);
      assert.equal(selected.status,'readyForReview',JSON.stringify(selected.gaps));
      value.schemaVersion=10;
      value.targetTests=[{gradleTask:selected.demand.targets[0].taskPath,filter:selected.demand.targets[0].filter}];
      value.verification.scope={version:3,mode:'bounded',maxManualRetries:1,baseline:'snapshot',
        buildMode:'incremental',regressionTests:[],tasks:{assembleTasks:selected.demand.auxiliaryTasks,
          lintTasks:[],deviceTestTasks:[]}};
      if(v10Assemble) {
        value.acceptanceCriteria.push('Debug artifact compiles');
        value.verification.criteriaEvidence=[{criterion:2,kind:'build',
          references:selected.demand.auxiliaryTasks,obligation:'compile'}];
      }
      value.buildPolicy={version:1,buildTaskAllowlistEnabled:false,policySha256:null,rules:[]};
      value.adaptation={version:1,profileSha256:profileFactsSha256(approvedProfile),
        inputFingerprint:approvedProfile.inputsSha256,projectPolicy,
        policySha256:createHash('sha256').update(JSON.stringify(projectPolicy)).digest('hex'),
        verificationPlanSha256:'',adapterIds:['jvm-test-listener'],taskKind:'behavior-change',
        verificationKind:'jvm',commands:selected.proposal.commands,commandsSha256:selected.proposal.commandsSha256};
      value.adaptation.verificationPlanSha256=verificationPlanDigest(value);
    }
    const draft=f.queue.draft({contract:value,plan:'# Approve task-specific answer 43 and preserve all other answers\n',
      ...(v10?{}:{verificationFallbackReason:'Retained V8 Android continuity fixture verifies approved legacy scope before V10 migration.'}),
      ...f.queue.snapshot(),...(dependencies.length?{dependsOn:dependencies}:{}),...(revision?{revision}:{})});
    f.queue.enqueue(draft.key,draft.digest,f.queue.approvalText(draft));
  };
  for(const letter of v10?['A']:['A','B']) enqueueTask(letter);
  for(const letter of v10?['A']:['A','B']) {
    if(v10Resume) {
      const first=await run(f,{timeoutMs:660000});
      write(f.base,'pre-red-first.log',first.output);
      const evidence=join(f.queue.storage.runtime,'evidence/TASK-REAL-A');
      const status=JSON.parse(readFileSync(join(evidence,'inventory-status.json')));
      assert.equal(first.item.state,'BLOCKED',first.output+first.item.waitingReason);
      assert.equal(status.valid,false);
      assert.equal(status.failure.category,'testPreparation',JSON.stringify(status));
      assert.equal(existsSync(join(evidence,'red.json')),false);
      assert.equal(existsSync(join(evidence,'ready.json')),false);
      const baselineBefore=readFileSync(join(evidence,'baseline-inventory.json'));
      const candidateBefore=first.item.candidateId;
      const sealBefore=first.item.sealedDiff;
      const deadlineBefore=first.item.executionDeadline;
      assert(candidateBefore&&sealBefore&&deadlineBefore&&first.item.taskRoot);
      const callsPath=join(f.base,'model-fixture-calls.jsonl');
      const callsBefore=readFileSync(callsPath);
      f.queue.request(first.item.key,'resume',f.config.approvalPhrases.resume);
      f.env.PRIVATE_REPOSITORY_TOKEN='changed-before-resume';
      const stale=await run(f,{timeoutMs:120000});
      write(f.base,'pre-red-stale.log',stale.output);
      assert.equal(stale.item.state,'BLOCKED',stale.output+stale.item.waitingReason);
      assert.match(stale.item.waitingReason,/Project inputs changed after profile approval/);
      assert.equal(stale.item.candidateId,candidateBefore);
      assert.equal(stale.item.sealedDiff,sealBefore);
      assert.equal(stale.item.executionDeadline,deadlineBefore);
      assert.equal(f.queue.storage.read().active,null);
      assert(readFileSync(callsPath).equals(callsBefore),'stale resume must not invoke a Coder');
      assert(readFileSync(join(evidence,'baseline-inventory.json')).equals(baselineBefore));
      assert.equal(existsSync(join(evidence,'red.json')),false);
      assert.equal(existsSync(join(evidence,'ready.json')),false);
      assert.equal(existsSync(join(evidence,'integration.json')),false);
      assert.equal(existsSync(join(evidence,'commit-transaction.json')),false);
      assert.equal(stale.item.completedCommit,null);
      assert(f.queue.storage.read().notifications.filter(note=>note.key===stale.item.key).every(note=>note.pushed===false));
      assert.equal(command(f.root,['rev-parse','main']),baseline);
      f.env.PRIVATE_REPOSITORY_TOKEN='approved-private-value';
      f.queue.request(stale.item.key,'resume',f.config.approvalPhrases.resume);
      const completed=await run(f,{timeoutMs:660000});
      write(f.base,'pre-red-resumed.log',completed.output);
      assert.equal(completed.item.state,'COMPLETED',completed.output+completed.item.waitingReason);
      assert.equal(completed.item.candidateId,candidateBefore);
      assert.equal(completed.item.executionDeadline,deadlineBefore);
      assert.equal(completed.item.preRedResumptions.length,1);
      assert(readFileSync(join(evidence,'baseline-inventory.json')).equals(baselineBefore));
      assert(existsSync(join(evidence,'red.json')));
      assert(existsSync(join(evidence,'ready.json')));
      assert.equal(JSON.parse(readFileSync(join(evidence,'integration.json'))).authorizationSource,'contractAutoCommit');
      assert.deepEqual(readFileSync(callsPath,'utf8').trim().split('\n').map(JSON.parse).map(call=>call.role),
        ['scheduled-coder','scheduled-coder','scheduled-reviewer']);
      assert.equal(command(f.root,['rev-list','--count',`${baseline}..main`]),'1');
      assert.equal(f.queue.storage.read().active,null);
      write(f.base,'summary.json',JSON.stringify({baseline,diagnosis:status.failure.category,
        staleInputRejected:true,exactDiagnostic:true,candidatePreserved:true,
        baselinePreserved:true,redAbsentBeforeApproval:true,readyAbsentBeforeApproval:true,
        noStaleIntegration:true,approvedResumeCompleted:true,executionDeadlineUnchanged:true,
        state:completed.item.state,head:command(f.root,['rev-parse','main']),pushed:false},null,2)+'\n');
      return;
    }
    if(v10StaleWorker) {
      if(v10PrivateStale) f.env.PRIVATE_REPOSITORY_TOKEN='changed-private-value';
      else if(v10ScriptEnv) f.env.ORCHESTRATOR_FIXTURE_SECRET='changed-script-value';
      else {
        f.env.ANDROID_HOME=join(f.base,'stale-sdk');
        f.env.ANDROID_SDK_ROOT=f.env.ANDROID_HOME;
      }
      let refused;
      if(v10ServiceStale||v10ServiceRecover) {
        const cli=fileURLToPath(new URL('../dist/queue/cli.js',import.meta.url));
        const service=spawn(process.execPath,[cli,'_serve',f.root],{env:f.env,detached:true,stdio:'ignore'});
        const exited=new Promise(done=>service.once('exit',done));
        try {
          const deadline=Date.now()+120000;
          while(Date.now()<deadline && f.queue.item('TASK-REAL-A').state!=='BLOCKED')
            await new Promise(done=>setTimeout(done,200));
          refused={item:f.queue.item('TASK-REAL-A'),output:'Background service did not block the stale worker'};
        } finally {
          if(service.exitCode===null && service.signalCode===null) service.kill('SIGTERM');
          await exited;
        }
      } else refused=await run(f,{allowCrash:true,timeoutMs:120000});
      write(f.base,'stale-worker.log',refused.output);
      assert.equal(refused.item.state,'BLOCKED',refused.output+refused.item.waitingReason);
      assert.equal(existsSync(join(f.base,'model-fixture-calls.jsonl')),false);
      assert.equal(command(f.root,['rev-parse','main']),baseline);
      if(v10ServiceRecover) {
        f.env.ANDROID_HOME=process.env.ANDROID_HOME;
        f.env.ANDROID_SDK_ROOT=process.env.ANDROID_SDK_ROOT;
        enqueueTask('B',[]);
        const cli=fileURLToPath(new URL('../dist/queue/cli.js',import.meta.url));
        const service=spawn(process.execPath,[cli,'_serve',f.root],{env:f.env,detached:true,stdio:'ignore'});
        const exited=new Promise(done=>service.once('exit',done));
        try {
          const deadline=Date.now()+660000;
          while(Date.now()<deadline && (f.queue.item('TASK-REAL-B').state!=='COMPLETED'||f.queue.storage.read().active))
            await new Promise(done=>setTimeout(done,500));
          assert.equal(f.queue.item('TASK-REAL-B').state,'COMPLETED',f.queue.item('TASK-REAL-B').waitingReason);
          assert.equal(f.queue.storage.read().active,null,'completed worker must release the queue slot before stopping service');
          assert.equal(f.queue.item('TASK-REAL-A').state,'BLOCKED');
          assert.deepEqual(readFileSync(join(f.base,'model-fixture-calls.jsonl'),'utf8').trim().split('\n').map(JSON.parse).map(call=>call.role),
            ['scheduled-coder','scheduled-reviewer']);
        } finally {
          if(service.exitCode===null && service.signalCode===null) service.kill('SIGTERM');
          await exited;
        }
        write(f.base,'summary.json',JSON.stringify({baseline,staleWorkerRejected:true,
          backgroundService:true,serviceRebound:true,staleTaskState:'BLOCKED',
          newTaskState:'COMPLETED',head:command(f.root,['rev-parse','main']),pushed:false},null,2)+'\n');
        return;
      }
      if(v10StaleRecover) {
        if(v10PrivateStale) f.env.PRIVATE_REPOSITORY_TOKEN=process.env.PRIVATE_REPOSITORY_TOKEN;
        else if(v10ScriptEnv) f.env.ORCHESTRATOR_FIXTURE_SECRET=process.env.ORCHESTRATOR_FIXTURE_SECRET;
        else {
          f.env.ANDROID_HOME=process.env.ANDROID_HOME;
          f.env.ANDROID_SDK_ROOT=process.env.ANDROID_SDK_ROOT;
        }
        assert.throws(()=>f.queue.request(refused.item.taskId,'resume',f.config.approvalPhrases.resume),
          /no recoverable workspace/);
        assert.equal(f.queue.item(refused.item.key).state,'BLOCKED');
        write(f.base,'summary.json',JSON.stringify({baseline,staleWorkerRejected:true,
          restoredShellCannotResumeWithoutWorkspace:true,state:'BLOCKED',
          modelCalls:false,pushed:false},null,2)+'\n');
        return;
      }
      write(f.base,'summary.json',JSON.stringify({baseline,staleWorkerRejected:true,
        privateInputChanged:v10PrivateStale,
        scriptEnvironmentChanged:v10ScriptEnv,
        backgroundService:v10ServiceStale,
        state:refused.item.state,waitingReason:refused.item.waitingReason,
        modelCalls:false,pushed:false},null,2)+'\n');
      return;
    }
    if(v10ForceKill||v10ReviewKill||v10ReviewTamper||v10ReviewDrift) {
      const running=run(f,{allowCrash:true,timeoutMs:300000});
      const deadline=Date.now()+120000;
      let victim=null;
      while(Date.now()<deadline) {
        const active=f.queue.storage.read().active;
        if(active?.worker && ((v10ReviewKill||v10ReviewTamper||v10ReviewDrift) ?
          active.supervision?.stage==='review' && existsSync(join(f.queue.storage.runtime,'evidence/TASK-REAL-A/green-verification.json')) :
          active.supervision?.stage==='coding' && existsSync(join(f.queue.storage.runtime,'evidence/TASK-REAL-A/red.json'))))
          {victim=active.worker;break;}
        await new Promise(done=>setTimeout(done,100));
      }
      assert(victim,(v10ReviewKill||v10ReviewTamper||v10ReviewDrift)?'supervised Worker did not reach Review with sealed GREEN':
        'supervised Worker did not retain a sealed RED during coding');
      process.kill(victim.pid,'SIGKILL');
      const stopped=await running;
      write(f.base,'worker-kill.log',stopped.output);
      write(f.base,'summary.json',JSON.stringify({baseline,workerKilled:true,
        state:stopped.item.state,waitingReason:stopped.item.waitingReason,
        active:f.queue.storage.read().active,head:command(f.root,['rev-parse','main']),
        pushed:false},null,2)+'\n');
      assert.equal(stopped.item.state,'BLOCKED',stopped.output+stopped.item.waitingReason);
      assert.equal(f.queue.storage.read().active,null);
      assert.equal(command(f.root,['rev-parse','main']),baseline);
      const originalDeadline=stopped.item.executionDeadline;
      assert(existsSync(join(f.queue.storage.runtime,'evidence/TASK-REAL-A/red.json')));
      if(v10ReviewKill||v10ReviewTamper||v10ReviewDrift) {
        const redPath=join(f.queue.storage.runtime,'evidence/TASK-REAL-A/red.json');
        const readyPath=join(f.queue.storage.runtime,'evidence/TASK-REAL-A/ready.json');
        const redBefore=readFileSync(redPath),readyBefore=readFileSync(readyPath);
        assert(existsSync(join(f.queue.storage.runtime,'evidence/TASK-REAL-A/green-verification.json')));
        if(v10ReviewTamper) {
          const runId=f.queue.storage.read().runs.at(-1).id;
          renameSync(join(f.queue.storage.runtime,`evidence/TASK-REAL-A/worker-stop-${runId}.json`),
            join(f.queue.storage.runtime,'evidence/TASK-REAL-A/worker-stop-stale.json'));
        }
        if(v10ReviewDrift) f.env.PRIVATE_REPOSITORY_TOKEN='changed-before-review-resume';
        f.queue.request(stopped.item.key,'resume-review',f.config.approvalPhrases.resume);
        const resumed=await run(f,{timeoutMs:660000});
        write(f.base,'resume.log',resumed.output);
        if(v10ReviewTamper) {
          assert.equal(resumed.item.state,'BLOCKED');
          assert.match(resumed.item.waitingReason,/not a recoverable reviewer interruption/);
          assert.equal(f.queue.storage.read().active,null);
          assert(readFileSync(redPath).equals(redBefore));
          assert(readFileSync(readyPath).equals(readyBefore));
          write(f.base,'summary.json',JSON.stringify({baseline,workerKilled:true,
            phase:'review',staleStopEvidenceRejected:true,state:'BLOCKED',active:null,
            head:command(f.root,['rev-parse','main']),pushed:false},null,2)+'\n');
          return;
        }
        if(v10ReviewDrift) {
          assert.equal(resumed.item.state,'BLOCKED');
          assert.match(resumed.item.waitingReason,/project profile|input/i);
          assert.equal(f.queue.storage.read().active,null);
          assert(readFileSync(redPath).equals(redBefore));
          assert(readFileSync(readyPath).equals(readyBefore));
          assert.equal(command(f.root,['rev-parse','main']),baseline);
          const callsPath=join(f.base,'model-fixture-calls.jsonl');
          const callsBefore=readFileSync(callsPath);
          f.queue.request(stopped.item.key,'abort',f.config.approvalPhrases.abort);
          const archived=await run(f,{timeoutMs:300000});
          write(f.base,'abort.log',archived.output);
          assert.equal(archived.item.state,'ABORTED',archived.output+archived.item.waitingReason);
          assert.equal(f.queue.storage.read().active,null);
          assert.equal(existsSync(stopped.item.taskRoot),false);
          assert(readFileSync(redPath).equals(redBefore));
          assert(readFileSync(readyPath).equals(readyBefore));
          assert(readFileSync(callsPath).equals(callsBefore),'archival must not invoke another model');
          const abort=JSON.parse(readFileSync(join(f.queue.storage.runtime,'evidence/TASK-REAL-A/abort.json')));
          assert(abort.recoveryCommit,'approved archival must retain the interrupted candidate');
          assert.equal(abort.pushed,false);
          assert.equal(command(f.root,['rev-parse','main']),baseline);
          assert.equal(command(f.root,['status','--porcelain']),'');
          write(f.base,'summary.json',JSON.stringify({baseline,workerKilled:true,
            phase:'review',changedPrivateInputRejected:true,approvedAbortCompleted:true,
            sealedEvidenceUnchanged:true,recoveryCommit:abort.recoveryCommit,state:'ABORTED',active:null,
            head:baseline,pushed:false},null,2)+'\n');
          return;
        }
        assert.equal(resumed.item.state,'COMPLETED',resumed.output+resumed.item.waitingReason);
        assert.equal(resumed.item.executionDeadline,originalDeadline);
        assert.equal(f.queue.storage.read().active,null);
        assert(readFileSync(redPath).equals(redBefore),'sealed RED changed during reviewer recovery');
        assert(readFileSync(readyPath).equals(readyBefore),'sealed candidate changed during reviewer recovery');
        assert.equal(JSON.parse(readFileSync(join(f.queue.storage.runtime,'evidence/TASK-REAL-A/review.json'))).decision,'APPROVED');
        write(f.base,'summary.json',JSON.stringify({baseline,workerKilled:true,
          phase:'review',resumed:true,state:resumed.item.state,
          executionDeadlineUnchanged:true,localCommit:resumed.item.completedCommit,
          active:null,head:command(f.root,['rev-parse','main']),pushed:false},null,2)+'\n');
        return;
      }
      assert.throws(()=>f.queue.request(stopped.item.key,'resume',f.config.approvalPhrases.resume),
        /No recoverable environmental verification failure/);
      assert.equal(f.queue.item(stopped.item.key).executionDeadline,originalDeadline);
      assert.equal(f.queue.item(stopped.item.key).state,'BLOCKED');
      if(v10KillRevisionTamper) {
        const runId=f.queue.storage.read().runs.filter(run=>run.key===stopped.item.key).at(-1).id;
        renameSync(join(f.queue.storage.runtime,`evidence/TASK-REAL-A/worker-stop-${runId}.json`),
          join(f.queue.storage.runtime,'evidence/TASK-REAL-A/worker-stop-stale.json'));
        assert.throws(()=>enqueueTask('A',[],{parentKey:stopped.item.key,kind:'supplemental',
          reason:'Supervised Coder was killed after sealed RED; request a bounded fresh execution.'}),
          /latest supervised coding stop/);
        assert.equal(f.queue.item(stopped.item.key).state,'BLOCKED');
        assert.equal(f.queue.storage.read().active,null);
        write(f.base,'summary.json',JSON.stringify({baseline,workerKilled:true,
          staleStopEvidenceRejected:true,state:'BLOCKED',active:null,
          head:command(f.root,['rev-parse','main']),pushed:false},null,2)+'\n');
        return;
      }
      if(v10KillRevision) {
        const redPath=join(f.queue.storage.runtime,'evidence/TASK-REAL-A/red.json');
        const redBefore=readFileSync(redPath);
        const draftCount=f.queue.storage.read().drafts.length;
        process.env.PRIVATE_REPOSITORY_TOKEN='changed-before-revision';
        try {
          assert.throws(()=>enqueueTask('A',[],{parentKey:stopped.item.key,kind:'supplemental',
            reason:'Supervised Coder was killed after sealed RED; explicitly approve a bounded fresh execution.'}),
          /Project inputs changed after profile approval/);
        } finally { process.env.PRIVATE_REPOSITORY_TOKEN=f.env.PRIVATE_REPOSITORY_TOKEN; }
        assert.equal(f.queue.storage.read().drafts.length,draftCount);
        assert(readFileSync(redPath).equals(redBefore));
        enqueueTask('A',[],{parentKey:stopped.item.key,kind:'supplemental',
          reason:'Supervised Coder was killed after sealed RED; explicitly approve a bounded fresh execution.'});
        const revision=f.queue.storage.read().items.find(item=>item.taskId==='TASK-REAL-REV-A');
        assert(revision);
        assert.equal(revision.authorization.source,'contractApproval');
        assert.equal(revision.executionDeadline,originalDeadline);
        f.queue.request(stopped.item.key,'abort',f.config.approvalPhrases.abort);
        const archived=await run(f,{timeoutMs:300000});
        assert.equal(archived.item.state,'ABORTED',archived.output+archived.item.waitingReason);
        assert(readFileSync(redPath).equals(redBefore));
        const completed=await run(f,{timeoutMs:660000});
        write(f.base,'revision.log',completed.output);
        assert.equal(completed.item.state,'COMPLETED',completed.output+completed.item.waitingReason);
        assert.equal(completed.item.executionDeadline,originalDeadline);
        assert.equal(f.queue.storage.read().active,null);
        assert.equal(JSON.parse(readFileSync(join(f.queue.storage.runtime,
          'evidence/TASK-REAL-REV-A/review.json'))).decision,'APPROVED');
        write(f.base,'summary.json',JSON.stringify({baseline,workerKilled:true,
          parentArchived:true,redUnchanged:readFileSync(redPath).equals(redBefore),
          revisionApproved:true,revisionState:completed.item.state,
          executionDeadlineUnchanged:true,localCommit:completed.item.completedCommit,
          active:null,head:command(f.root,['rev-parse','main']),pushed:false},null,2)+'\n');
        return;
      }
      write(f.base,'summary.json',JSON.stringify({baseline,workerKilled:true,
        redSealed:true,directResumeRejected:true,state:stopped.item.state,
        executionDeadlineUnchanged:true,candidateRetained:true,active:null,
        head:command(f.root,['rev-parse','main']),pushed:false},null,2)+'\n');
      return;
    }
    const result=await run(f,{timeoutMs:660000});
    if(v10RedDrift) {
      assert.equal(result.item.state,'BLOCKED',result.output+result.item.waitingReason);
      assert.match(readFileSync(join(f.queue.storage.runtime,
        'evidence/TASK-REAL-A/scheduled-coder-cycle-0.log'),'utf8'),/Project inputs changed after profile approval/);
      assert.equal(existsSync(join(f.queue.storage.runtime,'evidence/TASK-REAL-A/red.json')),false);
      assert.equal(command(f.root,['rev-parse','main']),baseline,'RED entry drift must not reach target branch');
      assert.equal(f.queue.storage.read().active,null);
      assert(existsSync(result.item.taskRoot),'blocked candidate must remain inspectable');
      write(f.base,'summary.json',JSON.stringify({baseline,redBlocked:true,state:result.item.state,
        candidateRetained:true,active:null,head:command(f.root,['rev-parse','main']),pushed:false},null,2)+'\n');
      return;
    }
    if(v10ReviewStartDrift) {
      const evidence=join(f.queue.storage.runtime,'evidence/TASK-REAL-A');
      assert.equal(result.item.state,'BLOCKED',result.output+result.item.waitingReason);
      assert.match(result.output,/Project inputs changed after profile approval/);
      assert(existsSync(join(evidence,'red.json')));
      assert(existsSync(join(evidence,'ready.json')));
      assert.equal(existsSync(join(evidence,'review.json')),false);
      assert.equal(command(f.root,['rev-parse','main']),baseline);
      assert(existsSync(result.item.taskRoot),'sealed candidate must remain inspectable');
      write(f.base,'summary.json',JSON.stringify({baseline,reviewStartBlocked:true,state:result.item.state,
        readyRetained:true,head:command(f.root,['rev-parse','main']),pushed:false},null,2)+'\n');
      return;
    }
    if(v10ReviewSubmitDrift) {
      const evidence=join(f.queue.storage.runtime,'evidence/TASK-REAL-A');
      assert.equal(result.item.state,'BLOCKED',result.output+result.item.waitingReason);
      assert.match(readFileSync(join(evidence,'scheduled-reviewer-cycle-0.log'),'utf8'),
        /Project inputs changed after profile approval/);
      assert(existsSync(join(evidence,'red.json')));
      assert(existsSync(join(evidence,'ready.json')));
      assert.equal(existsSync(join(evidence,'review.json')),false);
      assert.equal(command(f.root,['rev-parse','main']),baseline);
      assert(existsSync(result.item.taskRoot),'sealed candidate must remain inspectable');
      write(f.base,'summary.json',JSON.stringify({baseline,reviewSubmitBlocked:true,state:result.item.state,
        readyRetained:true,head:command(f.root,['rev-parse','main']),pushed:false},null,2)+'\n');
      return;
    }
    if(v10PreMergeDrift) {
      assert(existsSync(join(f.base,'pre-merge-drift.injected')),'verified transaction was not reached');
      assert.equal(result.item.state,'INTEGRATION_BLOCKED',result.output+result.item.waitingReason);
      assert.match(result.item.waitingReason,/Project inputs changed after profile approval/);
      assert.equal(command(f.root,['rev-parse','main']),baseline,'drifted input must not reach target branch');
      const evidence=join(f.queue.storage.runtime,'evidence/TASK-REAL-A');
      assert.equal(existsSync(join(evidence,'integration.json')),false);
      const transactionPath=join(evidence,'commit-transaction.json');
      const transactionBefore=JSON.parse(readFileSync(transactionPath));
      assert.equal(transactionBefore.stage,'VERIFIED');
      assert.equal(transactionBefore.pushed,false);
      assert(existsSync(result.item.taskRoot),'verified candidate must remain available for recovery');
      assert(f.queue.storage.read().notifications.filter(note=>note.key===result.item.key).every(note=>note.pushed===false));
      if(v10VerifiedRecover) {
        const redBefore=readFileSync(join(evidence,'red.json'));
        const readyBefore=readFileSync(join(evidence,'ready.json'));
        const candidateBefore=result.item.candidateId,deadlineBefore=result.item.executionDeadline;
        const ledgerPath=join(evidence,'stage-recovery/verification-integration.json');
        const ledgerBefore=readFileSync(ledgerPath);
        try {
          writeFileSync(ledgerPath,JSON.stringify({...JSON.parse(ledgerBefore),state:'BLOCKED'}));
          assert.throws(()=>f.queue.request(result.item.key,'recover'),/Verified integration evidence changed before recovery/);
        } finally { writeFileSync(ledgerPath,ledgerBefore); }
        f.queue.request(result.item.key,'recover');
        const stale=await run(f,{timeoutMs:120000});
        write(f.base,'verified-recover-stale.log',stale.output);
        assert.equal(stale.item.state,'INTEGRATION_BLOCKED',stale.output+stale.item.waitingReason);
        assert.match(stale.item.waitingReason,/Project inputs changed after profile approval/);
        assert.equal(stale.item.candidateId,candidateBefore);
        assert.equal(stale.item.executionDeadline,deadlineBefore);
        assert.equal(command(f.root,['rev-parse','main']),baseline);
        assert.equal(existsSync(join(evidence,'integration.json')),false);
        const staleTransaction=JSON.parse(readFileSync(transactionPath));
        assert.equal(staleTransaction.stage,'VERIFIED');
        assert.equal(staleTransaction.id,transactionBefore.id);
        assert.equal(staleTransaction.commit,transactionBefore.commit);
        assert.equal(staleTransaction.pushed,false);
        assert(readFileSync(join(evidence,'red.json')).equals(redBefore));
        assert(readFileSync(join(evidence,'ready.json')).equals(readyBefore));
        assert(f.queue.storage.read().notifications.filter(note=>note.key===stale.item.key).every(note=>note.pushed===false));
        write(f.root,'private.properties','repository.user=approved\n');
        f.queue.request(stale.item.key,'recover');
        const recovered=await run(f,{timeoutMs:300000});
        write(f.base,'verified-recover-restored.log',recovered.output);
        assert.equal(recovered.item.state,'COMPLETED',recovered.output+recovered.item.waitingReason);
        assert.equal(recovered.item.candidateId,candidateBefore);
        assert.equal(recovered.item.executionDeadline,deadlineBefore);
        assert.equal(recovered.item.completedCommit,transactionBefore.commit);
        assert.equal(JSON.parse(readFileSync(transactionPath)).id,transactionBefore.id);
        assert.equal(JSON.parse(readFileSync(transactionPath)).stage,'COMPLETED');
        assert.equal(JSON.parse(readFileSync(transactionPath)).pushed,false);
        assert(readFileSync(join(evidence,'red.json')).equals(redBefore));
        assert(readFileSync(join(evidence,'ready.json')).equals(readyBefore));
        assert.equal(command(f.root,['rev-list','--count',`${baseline}..main`]),'1');
        assert.equal(f.queue.storage.read().active,null);
        write(f.base,'summary.json',JSON.stringify({baseline,verifiedTransaction:true,
          staleRecoverRejected:true,exactDiagnostic:true,originalCandidatePreserved:true,
          redAndReadyUnchanged:true,restoredRecoverCompleted:true,
          originalTransactionId:transactionBefore.id,commit:transactionBefore.commit,
          head:command(f.root,['rev-parse','main']),pushed:false},null,2)+'\n');
        return;
      }
      write(f.base,'summary.json',JSON.stringify({baseline,driftInjected:true,state:result.item.state,
        head:command(f.root,['rev-parse','main']),pushed:false},null,2)+'\n');
      return;
    }
    if(v10IntegrationDrift) {
      assert(existsSync(join(f.base,'integration-drift.injected')),'integration verification did not run');
      assert.equal(result.item.state,'INTEGRATION_BLOCKED',result.output+result.item.waitingReason);
      assert.match(result.item.waitingReason,/Project inputs changed after profile approval/);
      assert.equal(command(f.root,['rev-parse','main']),baseline,'drifted input must not reach target branch');
      assert.equal(existsSync(join(f.queue.storage.runtime,'evidence/TASK-REAL-A/integration.json')),false);
      assert(f.queue.storage.read().notifications.filter(note=>note.key===result.item.key).every(note=>note.pushed===false));
      write(f.base,'summary.json',JSON.stringify({baseline,driftInjected:true,state:result.item.state,
        head:command(f.root,['rev-parse','main']),pushed:false},null,2)+'\n');
      return;
    }
    if(v10StageDrift) {
      assert.equal(result.item.state,'BLOCKED',result.output+result.item.waitingReason);
      assert(existsSync(join(f.queue.storage.runtime,'evidence/TASK-REAL-A/red.json')));
      assert.equal(existsSync(join(f.queue.storage.runtime,'evidence/TASK-REAL-A/green-verification.json')),false);
      assert.equal(f.queue.storage.read().active,null);
      assert.equal(command(f.root,['rev-parse','main']),baseline);
      write(f.base,'summary.json',JSON.stringify({baseline,redSealed:true,greenBlocked:true,
        state:result.item.state,active:null,head:command(f.root,['rev-parse','main']),pushed:false},null,2)+'\n');
      return;
    }
    write(f.base,'task-'+letter+'.log',result.output);
    let completed=result;
    if(v10Recovery) {
      assert.equal(result.item.state,'BLOCKED',result.output+result.item.waitingReason);
      assert.equal(existsSync(result.item.taskRoot),true);
      const evidenceRoot=join(f.queue.storage.runtime,'evidence',result.item.taskId);
      const redBefore=readFileSync(join(evidenceRoot,'red.json'));
      const greenBefore=JSON.parse(readFileSync(join(evidenceRoot,'green-inventory.json')));
      const sealedBefore=result.item.sealedDiff;
      f.queue.request(result.item.taskId,'resume-review',f.config.approvalPhrases.resume);
      completed=await run(f,{timeoutMs:660000});
      write(f.base,'task-'+letter+'-resumed.log',completed.output);
      assert.equal(completed.item.sealedDiff,sealedBefore);
      assert.deepEqual(readFileSync(join(evidenceRoot,'red.json')),redBefore);
      const greenAfter=JSON.parse(readFileSync(join(evidenceRoot,'green-inventory.json')));
      assert(greenAfter.attempt>greenBefore.attempt);
      assert.deepEqual(greenAfter.summary,greenBefore.summary);
      assert.deepEqual(greenAfter.cases,greenBefore.cases);
      const calls=readFileSync(join(f.base,'model-fixture-calls.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
      assert.equal(calls.filter(call=>call.role==='scheduled-coder').length,1);
      assert.equal(calls.filter(call=>call.role==='scheduled-reviewer').length,2);
      const resumption=JSON.parse(readFileSync(join(evidenceRoot,'review-resumptions.jsonl'),'utf8').trim().split('\n')[0]);
      assert.equal(resumption.coderRerun,false);
    }
    assert.equal(completed.item.state,'COMPLETED',completed.output+completed.item.waitingReason);
    assert.equal(existsSync(completed.item.taskRoot),false);
    const evidence=join(f.queue.storage.runtime,'evidence','TASK-REAL-'+letter);
    assert.equal(JSON.parse(readFileSync(join(evidence,'integration.json'))).authorizationSource,'contractAutoCommit');
    const inventory=JSON.parse(readFileSync(join(evidence,'green-inventory.json')));
    assert.equal(inventory.summary.total,v10?1:letter==='A'?2:3);
    if(v10Assemble) {
      const report=JSON.parse(readFileSync(join(evidence,'acceptance-report.json')));
      assert.deepEqual(report.criteriaEvidence.map(item=>item.obligations[0].kind),['behavior','compile']);
      assert.match(readFileSync(join(evidence,'review-verification.log'),'utf8'),/:app:assembleDebug/);
    }
  }
  assert.equal(command(f.root,['rev-list','--count',`${baseline}..main`]),v10?'1':'2');
  assert.equal(command(f.root,['status','--porcelain']),'');
  const refresh=v10?null:JSON.parse(readFileSync(join(f.queue.storage.runtime,'evidence/TASK-REAL-B/planning-baseline.json')));
  if(refresh) assert.deepEqual(refresh.refresh.integratedTasks,['TASK-REAL-A@1']);
  write(f.base,'summary.json',JSON.stringify({baseline,head:command(f.root,['rev-parse','main']),tasks:v10?1:2,
    localCommits:v10?1:2,realAndroid:true,modelCalls:false,simulatedCoderAndReviewer:true,
    ...(refresh?{planningRefresh:refresh}:{}),worktreesCleaned:true,pushed:false},null,2)+'\n');
});
