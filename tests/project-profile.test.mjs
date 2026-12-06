import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectProjectProfile, planTaskVerification, resolveStructuredGradleCommand, selectTaskVerification, suggestProjectVerificationPolicy, compareVerificationCommand, profileFactsSha256, refreshProjectProfile, validateProjectProfile } from '../dist/index.js';
import { projectIdentity } from '../dist/adaptation/fingerprint.js';

const sha='a'.repeat(64);

test('input diagnostics distinguish supported declarations from unsupported dynamic reads',()=>{
  const root=mkdtempSync(join(tmpdir(),'profile-input-remediation-'));
  try {
    assert.equal(spawnSync('git',['init','-q',root]).status,0);
    mkdirSync(join(root,'app'));mkdirSync(join(root,'private'));mkdirSync(join(root,'automation'));
    writeFileSync(join(root,'settings.gradle'),"include ':app'\n");
    writeFileSync(join(root,'app/build.gradle'),"plugins { id 'com.android.library' }\n");
    writeFileSync(join(root,'private/token.txt'),'private-value');
    const environment={};
    const inspect=()=>inspectProjectProfile({targetDirectory:root,level:'static',environment,fingerprintKey:'k'.repeat(64)});
    writeFileSync(join(root,'build.gradle'),"def token = file('private/token.txt').readText()\n");
    const undeclared=inspect();
    assert(undeclared.diagnostics.some(item=>item.code==='INPUT_DECLARATION_REQUIRED'&&
      item.nextAction.includes('automation/project-inputs.json')));
    writeFileSync(join(root,'automation/project-inputs.json'),JSON.stringify({version:1,files:['private/token.txt'],environmentKeys:[]}));
    assert.equal(inspect().inputs.complete,true);
    writeFileSync(join(root,'build.gradle'),"def token = System.getenv(keyFromPlugin)\n");
    const dynamic=inspect();
    assert.equal(dynamic.inputs.complete,false);
    assert(dynamic.diagnostics.some(item=>item.code==='INPUT_MODEL_UNSUPPORTED'&&item.status==='unsupported'&&
      item.nextAction.includes('adapter')));
    assert.equal(dynamic.diagnostics.some(item=>item.code==='INPUT_DECLARATION_REQUIRED'),false);
    writeFileSync(join(root,'build.gradle'),"plugins { id 'com.android.library' }\n");
    const home=join(root,'gradle-home');mkdirSync(join(home,'init.d'),{recursive:true});
    environment.GRADLE_USER_HOME=home;
    writeFileSync(join(home,'init.d/private.gradle'),"def hidden = file('/tmp/private-token').readText()\n");
    const init=inspect();
    assert.equal(init.inputs.complete,false);
    assert(init.diagnostics.some(item=>item.code==='INPUT_MODEL_UNSUPPORTED'&&item.status==='unsupported'));
  }finally{rmSync(root,{recursive:true,force:true});}
});

const profile=()=>({version:1,generatedAt:'2026-10-28T00:00:00.000Z',requestedLevel:'static',evidenceLevel:'static',
  status:'available',project:{gitRoot:'/tmp/example',buildRoot:'/tmp/example',identity:'git:/tmp/example'},
  installation:{state:'absent',health:'notInstalled',version:null,diagnostics:[]},
  versionHints:[],
  staticDetection:{requestedDirectory:'/tmp/example',gitRoot:'/tmp/example',projectRoot:'/tmp/example',
    settingsFile:'/tmp/example/settings.gradle',dsl:'groovy',isGitRepository:true,isAndroidProject:true,
    modules:[],errors:[],warnings:[]},
  runtime:null,capabilities:null,adapters:[],observations:[{id:'project',status:'available',evidenceLevel:'static',
    source:'staticDetection',reason:'Android module found'}],diagnostics:[],inputsSha256:sha,
  inputs:{sha256:sha,complete:true,files:['settings.gradle'],unknownInputs:[],environmentKeys:[],algorithm:'hmac-sha256'},
  graph:null,execution:{testsExecuted:false,taskActionsExecuted:false,configurationMayAccessRepositoriesAndCaches:false}});

test('profile schema preserves probe level and cannot turn incomplete inputs into available capability',()=>{
  assert.equal(validateProjectProfile(profile()).status,'available');
  const unavailable=profile();unavailable.inputs.complete=false;unavailable.inputs.unknownInputs=['wrapper-unavailable'];
  unavailable.status='environmentBlocked';unavailable.diagnostics=[{code:'WRAPPER_UNAVAILABLE',status:'environmentBlocked',
    summary:'Wrapper missing',nextAction:'Restore the wrapper'}];
  assert.equal(validateProjectProfile(unavailable).status,'environmentBlocked');
  unavailable.status='available';assert.throws(()=>validateProjectProfile(unavailable),/complete requested evidence/);
  const elevated=profile();elevated.requestedLevel='graph';elevated.evidenceLevel='static';
  assert.throws(()=>validateProjectProfile(elevated),/complete requested evidence/);
});

test('profile schema refuses forged execution, configuration evidence and duplicate adapters',()=>{
  const executed=profile();executed.execution.testsExecuted=true;
  assert.throws(()=>validateProjectProfile(executed),/cannot claim task execution/);
  const runtime=profile();runtime.runtime={version:1,gradleVersion:'9.4.1',javaVersion:'21',javaHome:'/tmp/java',javaVendor:'test',plugins:[],tests:[]};
  assert.throws(()=>validateProjectProfile(runtime),/runtime lacks configuration evidence/);
  const adapted=profile();adapted.adapters=[{id:'gradle-jvm',version:1,status:'unknown',evidenceLevel:'static',
    reason:'Unprobed',capabilities:[],testsExecuted:false}];
  adapted.adapters.push(structuredClone(adapted.adapters[0]));
  assert.throws(()=>validateProjectProfile(adapted),/adapter selections/);
  const graph=profile();graph.graph={status:'available',entries:[],nodes:[],unknown:[],outputSha256:sha,actionsExecuted:false};
  assert.throws(()=>validateProjectProfile(graph),/graph-level evidence/);
  const absent=profile();absent.staticDetection.isAndroidProject=false;
  assert.throws(()=>validateProjectProfile(absent),/detected Android build/);
});

test('static profile lists multiple nested build roots without selecting one',()=>{
  const root=mkdtempSync(join(tmpdir(),'profile-roots-'));
  try {
    assert.equal(spawnSync('git',['init','-q',root]).status,0);
    for(const name of ['client','library']) {
      mkdirSync(join(root,name,'app'),{recursive:true});
      writeFileSync(join(root,name,'settings.gradle'),"include ':app'\n");
      writeFileSync(join(root,name,'app/build.gradle'),"plugins { id 'com.android.library' }\n");
    }
    const unresolved=inspectProjectProfile({targetDirectory:root,level:'static',fingerprintKey:'k'.repeat(64)});
    assert.equal(unresolved.project.buildRoot,null);
    assert.equal(unresolved.status,'unknown');
    const finding=unresolved.diagnostics.find(item=>item.code==='BUILD_ROOT_AMBIGUOUS');
    assert.match(finding.summary,/client.*library/);
    const selected=inspectProjectProfile({targetDirectory:join(root,'client'),level:'static',fingerprintKey:'k'.repeat(64)});
    assert.equal(selected.project.buildRoot,join(root,'client'));
    assert.equal(selected.diagnostics.some(item=>item.code==='BUILD_ROOT_AMBIGUOUS'),false);
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('manual configuration remains a migration case with explicit preservation advice',()=>{
  const root=mkdtempSync(join(tmpdir(),'profile-manual-'));
  try {
    assert.equal(spawnSync('git',['init','-q',root]).status,0);
    mkdirSync(join(root,'app'));mkdirSync(join(root,'automation'));
    writeFileSync(join(root,'settings.gradle'),"include ':app'\n");
    writeFileSync(join(root,'app/build.gradle'),"plugins { id 'com.android.application' }\n");
    writeFileSync(join(root,'automation/config.json'),'{"schemaVersion":3}\n');
    const inspected=inspectProjectProfile({targetDirectory:root,level:'static',fingerprintKey:'k'.repeat(64)});
    assert.equal(inspected.installation.state,'legacy');
    assert.equal(inspected.installation.health,'migrationRequired');
    assert(inspected.installation.recommendations[0].includes('contracts and evidence'));
    assert(inspected.installation.recommendations[0].includes('Do not synthesize'));
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('project identity follows the Git common directory across task worktrees',()=>{
  const root=mkdtempSync(join(tmpdir(),'profile-identity-'));
  const sibling=mkdtempSync(join(tmpdir(),'profile-worktree-'));
  try {
    assert.equal(spawnSync('git',['init','-q',root]).status,0);
    mkdirSync(join(root,'client'));writeFileSync(join(root,'client/settings.gradle'),"rootProject.name='client'\n");
    assert.equal(spawnSync('git',['-C',root,'add','.']).status,0);
    assert.equal(spawnSync('git',['-C',root,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid',
      'commit','-qm','Fixture']).status,0);
    assert.equal(spawnSync('git',['-C',root,'worktree','add','--detach',sibling],{encoding:'utf8'}).status,0);
    assert.equal(projectIdentity(root,join(root,'client')),projectIdentity(sibling,join(sibling,'client')));
  }finally{
    spawnSync('git',['-C',root,'worktree','remove','--force',sibling]);
    rmSync(sibling,{recursive:true,force:true});rmSync(root,{recursive:true,force:true});
  }
});

test('configuration profile captures actual markers without running tests or trusting arbitrary Gradle arguments',()=>{
  const root=mkdtempSync(join(tmpdir(),'profile-configuration-'));
  try {
    const write=(path,text)=>writeFileSync(join(root,path),text);
    mkdirSync(join(root,'app'));mkdirSync(join(root,'gradle/wrapper'),{recursive:true});
    mkdirSync(join(root,'notes/archive'),{recursive:true});
    assert.equal(spawnSync('git',['init','-q',root]).status,0);
    write('settings.gradle',"rootProject.name='sample'\ninclude ':app'\n");
    write('build.gradle',"plugins { id 'com.android.application' version '8.9.1' apply false }\n");
    write('app/build.gradle',"plugins { id 'com.android.application' }\napply from: '../extras/versions.gradle'\nandroid { namespace 'example.sample' }\n");
    mkdirSync(join(root,'extras'));write('extras/versions.gradle','ext.sampleVersion = 1\n');
    write('notes/archive/build.gradle',"throw new GradleException('unrelated historical sample')\n");
    write('gradlew','#!/bin/sh\nexit 99\n');
    write('gradle/wrapper/gradle-wrapper.properties','distributionUrl=https://example.invalid/gradle-8.13-bin.zip\n');
    write('gradle/libs.versions.toml','[versions]\nkotlin = "2.0.21"\n');
    const sdk=join(root,'sdk');mkdirSync(join(sdk,'platforms/android-35'),{recursive:true});
    write('sdk/platforms/android-35/source.properties','Pkg.Revision=1\n');
    mkdirSync(join(sdk,'build-tools/35.0.0'),{recursive:true});
    write('sdk/build-tools/35.0.0/source.properties','Pkg.Revision=35.0.0\n');
    const module={gradlePath:':app',directory:join(root,'app'),buildFile:join(root,'app/build.gradle'),type:'application',
      namespace:'example.sample',applicationId:null,dependencies:[],
      sources:[{name:'main',kind:'production',paths:[join(root,'app/src/main/**')]},
        {name:'test',kind:'test',paths:[join(root,'app/src/test/**')]}],
      tasks:[{path:':app:testDebugUnitTest',kind:'unit',variant:'Debug'},
        {path:':app:assembleDebug',kind:'assemble',variant:'Debug'}]};
    const model='OPENCODE_ANDROID_ORCHESTRATOR_MODEL='+Buffer.from(JSON.stringify({version:1,buildRoot:root,modules:[module]})).toString('base64');
    const runtime='ORCHESTRATOR_BUILD_RUNTIME='+JSON.stringify({version:1,gradleVersion:'8.13',javaVersion:'17.0.2',
      javaHome:'/tmp/java17',javaVendor:'test',androidEnvironment:[{project:':app',
        sdkDirectory:sdk,ndkVersion:null,ndkDirectory:null,compileSdk:'android-35',buildToolsVersion:'35.0.0'}],
      plugins:[{project:':app',id:'com.android.application',
        implementation:'example.Plugin',version:'8.9.1',artifactSha256:null}],tests:[{task:':app:testDebugUnitTest',
        executable:'/tmp/java17/bin/java',languageVersion:'17',vendor:'test'}]});
    const features='ORCHESTRATOR_ADAPTER_FEATURES='+JSON.stringify({version:1,root:realpathSync(root),sourceModel:true,
      tests:[{task:':app:testDebugUnitTest',filtering:true,listener:true,junitXml:true}]});
    let invocation;
    const result=inspectProjectProfile({targetDirectory:root,level:'configuration',fingerprintKey:'k'.repeat(64),
      runProcess:(executable,args,options)=>{invocation={executable,args,options};
        mkdirSync(join(root,'.gradle'));writeFileSync(join(root,'.gradle','probe-cache'),'cache');
        return {status:0,stdout:[runtime,model,features,'ORCHESTRATOR_PROBE_DEPENDENCY_RESOLUTIONS=2'].join('\n'),
          stderr:'',error:null};}});
    assert.equal(result.evidenceLevel,'configuration');
    const directScript = readFileSync(join(root, 'app/build.gradle'), 'utf8');
    write('app/build.gradle', "plugins { id 'fixture.android-convention' }");
    const staticOnly = inspectProjectProfile({targetDirectory:root,level:'static'});
    assert.equal(staticOnly.staticDetection.isAndroidProject,false);
    assert(staticOnly.diagnostics.some(d => d.code === 'ANDROID_MODULE_UNCONFIRMED'));
    const configured = inspectProjectProfile({targetDirectory:root,level:'configuration',fingerprintKey:'k'.repeat(64),
      runProcess:()=>({status:0,stdout:[runtime,model,features].join('\n'),stderr:'',error:null})});
    assert.equal(configured.status,'available');
    assert.equal(configured.capabilities.modules[0].gradlePath,':app');
    write('app/build.gradle', directScript);
    const regenerated=structuredClone(result);regenerated.generatedAt='2026-11-01T10:00:00.000Z';
    assert.equal(profileFactsSha256(regenerated),profileFactsSha256(result));
    assert.equal(result.runtime.gradleVersion,'8.13');
    assert.equal(result.runtime.androidEnvironment[0].sdkDirectory,sdk);
    assert(result.versionHints.some(hint=>hint.kind==='gradle'&&hint.value==='8.13'));
    assert(result.versionHints.some(hint=>hint.kind==='agp'&&hint.value==='8.9.1'));
    assert(result.versionHints.some(hint=>hint.kind==='kotlin'&&hint.value==='2.0.21'));
    assert.equal(result.capabilities.modules[0].tasks[0].path,':app:testDebugUnitTest');
    assert.equal(result.adapters.find(a=>a.id==='jvm-test-listener').status,'available');
    assert(result.observations.some(item=>item.id==='task::app:testDebugUnitTest'&&item.evidenceLevel==='configuration'));
    assert(result.observations.some(item=>item.id==='test-jvm::app:testDebugUnitTest'&&
      item.reason.includes('/tmp/java17/bin/java')));
    assert(result.observations.some(item=>item.id==='android-environment::app'&&
      item.reason.includes(sdk)));
    assert.equal(invocation.args[0],'help');
    assert.equal(invocation.args.includes(':app:testDebugUnitTest'),false);
    assert.equal(result.execution.testsExecuted,false);
    assert.equal(result.installation.state,'absent');
    assert(result.installation.recommendations[0].includes('official init'));
    assert.equal(result.execution.probeSideEffects.projectCacheChanges,1);
    assert.equal(result.execution.probeSideEffects.dependencyResolutions,2);
    assert.equal(result.inputs.files.some(file=>file.startsWith('notes/')),false);
    assert(result.inputs.files.includes('extras/versions.gradle'));
    assert.equal(result.inputs.unknownInputs.some(item=>item.startsWith('applied-script-unbound:')),false);
    write('extras/versions.gradle','ext.sampleVersion = 2\n');
    const changedAppliedScript=inspectProjectProfile({targetDirectory:root,level:'configuration',fingerprintKey:'k'.repeat(64),
      runProcess:()=>({status:0,stdout:[runtime,model,features].join('\n'),stderr:'',error:null})});
    assert.notEqual(changedAppliedScript.inputsSha256,result.inputsSha256);
    const otherServiceEnvironment=inspectProjectProfile({targetDirectory:root,level:'configuration',fingerprintKey:'k'.repeat(64),
      environment:{JAVA_HOME:'/tmp/another-java'},
      runProcess:()=>({status:0,stdout:[runtime,model,features].join('\n'),stderr:'',error:null})});
    assert.notEqual(otherServiceEnvironment.inputsSha256,result.inputsSha256);
    assert.equal(JSON.stringify(otherServiceEnvironment).includes('/tmp/another-java'),false);
    const changedRuntime=inspectProjectProfile({targetDirectory:root,level:'configuration',fingerprintKey:'k'.repeat(64),
      runProcess:()=>({status:0,stdout:[runtime.replace('17.0.2','17.0.3'),model,features].join('\n'),stderr:'',error:null})});
    assert.notEqual(changedRuntime.inputsSha256,result.inputsSha256);
    write('sdk/platforms/android-35/source.properties','Pkg.Revision=2\n');
    const changedSdk=inspectProjectProfile({targetDirectory:root,level:'configuration',fingerprintKey:'k'.repeat(64),
      runProcess:()=>({status:0,stdout:[runtime,model,features].join('\n'),stderr:'',error:null})});
    assert.notEqual(changedSdk.inputsSha256,result.inputsSha256);
    write('sdk/build-tools/35.0.0/source.properties','Pkg.Revision=35.0.1\n');
    const changedBuildTools=inspectProjectProfile({targetDirectory:root,level:'configuration',fingerprintKey:'k'.repeat(64),
      runProcess:()=>({status:0,stdout:[runtime,model,features].join('\n'),stderr:'',error:null})});
    assert.notEqual(changedBuildTools.inputsSha256,changedSdk.inputsSha256);
    const policy={version:1,projectIdentity:result.project.identity,buildMode:'strict',
      allowedTaskPaths:[':app:testDebugUnitTest',':app:assembleDebug'],allowedEnvironmentKeys:['ANDROID_HOME'],
      enabledKinds:['unit','assemble']};
    const demand={version:1,taskKind:'behavior-change',criterionIds:['ANSWER'],
      targets:[{criterionId:'ANSWER',taskPath:':app:testDebugUnitTest',filter:'example.AnswerTest.approved'}],
      auxiliaryTasks:[':app:assembleDebug'],environmentKeys:['ANDROID_HOME']};
    const proposal=planTaskVerification(result,policy,demand);
    assert.equal(proposal.status,'readyForReview');
    assert.equal(proposal.authority,'none');
    assert.deepEqual(proposal.selectedTargets.map(target=>target.buildId),[':']);
    assert.deepEqual(proposal.commands.map(command=>({purpose:command.purpose,buildId:command.buildId,
      buildRoot:command.invocationBuildRoot,wrapper:command.wrapper,args:command.args,environmentKeys:command.environmentKeys})),[
      {purpose:'behavior',buildId:':',buildRoot:'.',wrapper:'gradlew',
        args:[':app:testDebugUnitTest','--tests','example.AnswerTest.approved','--no-configuration-cache','--console=plain'],
        environmentKeys:['ANDROID_HOME']},
      {purpose:'auxiliary',buildId:':',buildRoot:'.',wrapper:'gradlew',
        args:[':app:assembleDebug','--no-configuration-cache','--console=plain'],environmentKeys:['ANDROID_HOME']},
    ]);
    assert.match(proposal.commandsSha256,/^[a-f0-9]{64}$/);
    const selectionRequest={version:1,taskKind:'behavior-change',
      criteria:[{id:'ANSWER',testSourcePath:'app/src/test/java/example/AnswerTest.kt',filter:'example.AnswerTest.approved'}],
      affectedPaths:['app/src/main/java/example/Answer.kt'],includeAssemble:true,includeLint:false,variants:'all',environmentKeys:['ANDROID_HOME']};
    const planningHead='a'.repeat(40);
    const inferred=selectTaskVerification(result,policy,selectionRequest,planningHead);
    assert.equal(inferred.status,'readyForReview');
    assert.deepEqual(inferred.demand.targets,demand.targets);
    assert.deepEqual(inferred.demand.auxiliaryTasks,demand.auxiliaryTasks);
    assert.deepEqual(inferred.proposal.commands,proposal.commands);
    assert.equal(inferred.cache.status,'fresh');
    const repeated=selectTaskVerification(result,policy,selectionRequest,planningHead);
    assert.equal(repeated.cache.status,'reused');
    assert.deepEqual(repeated.proposal,planTaskVerification(result,policy,repeated.demand));
    repeated.proposal.commands[0].task=':app:unapproved';
    assert.equal(selectTaskVerification(result,policy,selectionRequest,planningHead).proposal.commands[0].task,
      ':app:testDebugUnitTest');
    assert.equal(selectTaskVerification(result,policy,selectionRequest,'b'.repeat(40)).cache.status,'fresh');
    const changedSelection=selectTaskVerification(result,policy,{...selectionRequest,
      criteria:[{...selectionRequest.criteria[0],filter:'example.AnswerTest.other'}]},planningHead);
    assert.equal(changedSelection.cache.status,'fresh');
    const changedPolicy=selectTaskVerification(result,{...policy,buildMode:'compatible'},selectionRequest,planningHead);
    assert.equal(changedPolicy.cache.status,'fresh');
    const changedFacts=structuredClone(result);
    changedFacts.inputs.sha256='b'.repeat(64);
    changedFacts.inputsSha256=changedFacts.inputs.sha256;
    assert.equal(selectTaskVerification(changedFacts,policy,selectionRequest,planningHead).cache.status,'fresh');
    const child=spawnSync(process.execPath,['--input-type=module','-e',
      "import{selectTaskVerification}from'./dist/index.js';let s='';for await(const c of process.stdin)s+=c;const [p,q,r,h]=JSON.parse(s);process.stdout.write(selectTaskVerification(p,q,r,h).cache.status);"],
    {cwd:process.cwd(),input:JSON.stringify([result,policy,selectionRequest,planningHead]),encoding:'utf8'});
    assert.equal(child.status,0,child.stderr);
    assert.equal(child.stdout,'fresh','another process must not reuse this process diagnostic plan');
    for(let index=0;index<65;index++)
      assert.equal(selectTaskVerification(result,policy,selectionRequest,index.toString(16).padStart(40,'0')).cache.status,'fresh');
    assert.equal(selectTaskVerification(result,policy,selectionRequest,planningHead).cache.status,'fresh',
      'the bounded cache must evict an older plan');
    const suggested=suggestProjectVerificationPolicy(result,selectionRequest);
    assert.equal(suggested.authority,'none');
    assert.equal(suggested.status,'requiresReview');
    assert.deepEqual(suggested.policy.allowedTaskPaths,[':app:assembleDebug',':app:testDebugUnitTest']);
    assert.deepEqual(suggested.policy.enabledKinds,['assemble','unit']);
    assert.deepEqual(suggested.gaps,['PROJECT_VERIFICATION_POLICY_REVIEW_REQUIRED']);
    assert.equal(suggested.selection.proposal.policySha256,
      planTaskVerification(result,suggested.policy,suggested.selection.demand).policySha256);
    const focusedOnly=suggestProjectVerificationPolicy(result,{...selectionRequest,includeAssemble:false});
    assert.equal(focusedOnly.status,'requiresReview');
    assert.deepEqual(focusedOnly.policy.allowedTaskPaths,[':app:testDebugUnitTest']);
    assert.deepEqual(focusedOnly.selection.demand.auxiliaryTasks,[]);
    const deviceProfile=structuredClone(result);
    deviceProfile.capabilities.modules[0].sources.push({name:'androidTest',kind:'test',
      paths:['app/src/androidTest/**']});
    deviceProfile.capabilities.modules[0].tasks.push({path:':app:connectedDebugAndroidTest',kind:'device',variant:'Debug'});
    const deviceSuggestion=suggestProjectVerificationPolicy(deviceProfile,{...selectionRequest,
      criteria:[{id:'DEVICE',testSourcePath:'app/src/androidTest/java/example/DeviceTest.kt',
        filter:'example.DeviceTest.approved'}],affectedPaths:[]});
    assert.equal(deviceSuggestion.status,'blocked');
    assert.equal(deviceSuggestion.policy,null);
    assert(deviceSuggestion.gaps.includes('TEST_TASK_OUTSIDE_POLICY:DEVICE'));
    const ambiguousProfile=structuredClone(result);
    const extraUnit=structuredClone(ambiguousProfile.capabilities.modules[0].tasks[0]);
    extraUnit.path=':app:testDemoDebugUnitTest';extraUnit.variant='DemoDebug';
    const extraAssemble=structuredClone(ambiguousProfile.capabilities.modules[0].tasks[1]);
    extraAssemble.path=':app:assembleDemoDebug';
    extraAssemble.variant='DemoDebug';
    ambiguousProfile.capabilities.modules[0].tasks.push(extraUnit,extraAssemble);
    const ambiguousPolicy={...policy,allowedTaskPaths:[...policy.allowedTaskPaths,extraUnit.path,extraAssemble.path]};
    const ambiguous=selectTaskVerification(ambiguousProfile,ambiguousPolicy,{...selectionRequest,variants:'debug'});
    assert.equal(ambiguous.status,'blocked');
    assert(ambiguous.gaps.includes('TEST_TASK_AMBIGUOUS:ANSWER'));
    assert(ambiguous.gaps.includes('AUXILIARY_TASK_AMBIGUOUS::app:assemble'));
    assert.equal(ambiguous.proposal,null);
    assert.equal(ambiguous.decisions.length,0);
    const oneVariant=selectTaskVerification(ambiguousProfile,policy,{...selectionRequest,variants:'debug'});
    assert.equal(oneVariant.status,'readyForReview');
    assert.deepEqual(oneVariant.proposal.commands.map(command=>command.task),
      [':app:testDebugUnitTest',':app:assembleDebug']);
    const withoutBuild=selectTaskVerification(result,{...policy,allowedTaskPaths:[':app:testDebugUnitTest']},selectionRequest);
    assert.equal(withoutBuild.status,'blocked');
    assert(withoutBuild.gaps.includes('AUXILIARY_TASK_OUTSIDE_POLICY::app:assemble'));
    const resolved=resolveStructuredGradleCommand(result,policy,demand,proposal,0,{ANDROID_HOME:'/private/sdk'});
    assert.equal(resolved.cwd,realpathSync(root));
    assert.deepEqual(resolved.args,proposal.commands[0].args);
    assert.deepEqual(resolved.environment,{ANDROID_HOME:'/private/sdk'});
    const changedCommand=structuredClone(proposal);changedCommand.commands[0].args.splice(1,0,'--init-script=evil');
    assert.throws(()=>resolveStructuredGradleCommand(result,policy,demand,changedCommand,0,{ANDROID_HOME:'/private/sdk'}),/command plan/);
    assert.throws(()=>resolveStructuredGradleCommand(result,policy,demand,proposal,0,{}),/environment reference/);
    assert.equal(compareVerificationCommand(result,policy,demand,proposal,proposal.commands[0]).status,'withinScope');
    const expandedFilter={...proposal.commands[0],filter:'example.AnswerTest.other',
      args:[':app:testDebugUnitTest','--tests','example.AnswerTest.other','--no-configuration-cache','--console=plain']};
    assert.deepEqual(compareVerificationCommand(result,policy,demand,proposal,expandedFilter).differences.map(item=>item.code),
      ['FILTER_CHANGED','ARGUMENTS_CHANGED']);
    const extraTest={...proposal.commands[0],task:':app:testReleaseUnitTest'};
    assert.deepEqual(compareVerificationCommand(result,policy,demand,proposal,extraTest).differences.map(item=>item.code),
      ['COMMAND_NOT_APPROVED','TASK_NOT_OBSERVED']);
    const changedBuild={...proposal.commands[0],buildId:':foreign'};
    assert.deepEqual(compareVerificationCommand(result,policy,demand,proposal,changedBuild).differences.map(item=>item.code),
      ['BUILD_IDENTITY_CHANGED']);
    const extraEnvironment={...proposal.commands[0],environmentKeys:['ANDROID_HOME','PRIVATE_TOKEN']};
    assert.deepEqual(compareVerificationCommand(result,policy,demand,proposal,extraEnvironment).differences.map(item=>item.code),
      ['ENVIRONMENT_CHANGED']);
    for (const args of [
      ['clean',...proposal.commands[0].args],
      [':app:publishRelease',...proposal.commands[0].args.slice(1)],
      [proposal.commands[0].args[0],...proposal.commands[0].args.slice(2),proposal.commands[0].args[1]],
      [...proposal.commands[0].args,'--init-script=/tmp/a;touch /tmp/pwned'],
    ]) {
      const changed={...proposal.commands[0],args};
      assert(compareVerificationCommand(result,policy,demand,proposal,changed).differences.some(item=>item.code==='ARGUMENTS_CHANGED'));
      const changedPlan=structuredClone(proposal);
      changedPlan.commands[0].args=args;
      assert.throws(()=>resolveStructuredGradleCommand(result,policy,demand,changedPlan,0,{ANDROID_HOME:'/private/sdk'}),/command plan/);
    }
    for (const task of [':app:clean',':app:publishRelease']) {
      const changed={...proposal.commands[0],task};
      assert(compareVerificationCommand(result,policy,demand,proposal,changed).differences.some(item=>item.code==='COMMAND_NOT_APPROVED'));
    }
    for (const field of ['wrapper','invocationBuildRoot','targetBuildRoot']) {
      const changed={...proposal.commands[0],[field]:'../foreign-build'};
      assert(compareVerificationCommand(result,policy,demand,proposal,changed).differences.some(item=>item.code==='BUILD_IDENTITY_CHANGED'));
    }
    const denied=planTaskVerification(result,{...policy,allowedTaskPaths:[':app:assembleDebug']},demand);
    assert.equal(denied.status,'blocked');assert(denied.gaps.includes('TASK_OUTSIDE_POLICY::app:testDebugUnitTest'));
    assert.deepEqual(denied.commands,[]);
    assert.throws(()=>planTaskVerification(result,{...policy,runAnything:true},demand),/bounded task/);
    const unsafe=structuredClone(demand);unsafe.targets[0].filter='*; echo injected';
    assert.throws(()=>planTaskVerification(result,policy,unsafe),/invalid criteria/);
    const failed=inspectProjectProfile({targetDirectory:root,level:'configuration',fingerprintKey:'k'.repeat(64),
      runProcess:()=>({status:1,stdout:'',stderr:'Could not resolve https://user:secret-value@example.invalid',error:null})});
    assert.equal(failed.status,'probeFailed');
    const unsafeModule=structuredClone(module);unsafeModule.directory='/outside-repository/app';
    const unsafeModel='OPENCODE_ANDROID_ORCHESTRATOR_MODEL='+Buffer.from(JSON.stringify({version:1,buildRoot:root,modules:[unsafeModule]})).toString('base64');
    const unsafeProfile=inspectProjectProfile({targetDirectory:root,level:'configuration',fingerprintKey:'k'.repeat(64),
      runProcess:()=>({status:0,stdout:[runtime,unsafeModel,features].join('\n'),stderr:'',error:null})});
    assert(unsafeProfile.diagnostics.some(item=>item.code==='BUILD_IDENTITY_OUTSIDE_REPOSITORY'));
    assert.equal(unsafeProfile.capabilities,null);
    assert.equal(JSON.stringify(failed).includes('secret-value'),false);
    assert.equal(planTaskVerification(failed,policy,demand).status,'blocked');
    const invalidJdk=inspectProjectProfile({targetDirectory:root,level:'configuration',fingerprintKey:'k'.repeat(64),
      runProcess:()=>({status:1,stdout:'ERROR: JAVA_HOME is set to an invalid directory: /private/secret-jdk',
        stderr:'',error:null})});
    assert.equal(invalidJdk.status,'environmentBlocked');
    assert(invalidJdk.diagnostics.some(item=>item.code==='CONFIGURATION_PROBE_FAILED'&&item.summary.includes('JDK')));
    assert.equal(JSON.stringify(invalidJdk).includes('secret-jdk'),false);
    const unsupportedBytecode=inspectProjectProfile({targetDirectory:root,level:'configuration',fingerprintKey:'k'.repeat(64),
      runProcess:()=>({status:1,stdout:'',stderr:"BUG! Unsupported class file major version 65 in /private/secret-script",
        error:null})});
    assert.equal(unsupportedBytecode.status,'environmentBlocked');
    assert(unsupportedBytecode.diagnostics.some(item=>item.code==='CONFIGURATION_PROBE_FAILED'&&
      item.summary.includes('JDK/bytecode compatibility')));
    assert.equal(JSON.stringify(unsupportedBytecode).includes('secret-script'),false);
    const nonExecutableWrapper=inspectProjectProfile({targetDirectory:root,level:'configuration',fingerprintKey:'k'.repeat(64),
      runProcess:()=>({status:-13,stdout:'',stderr:'',error:'spawn EACCES /private/secret-wrapper'})});
    assert.equal(nonExecutableWrapper.status,'environmentBlocked');
    assert(nonExecutableWrapper.diagnostics.some(item=>item.code==='CONFIGURATION_PROBE_FAILED'&&
      item.summary.includes('Gradle wrapper launch permission')));
    assert.equal(JSON.stringify(nonExecutableWrapper).includes('secret-wrapper'),false);
    const timedOut=inspectProjectProfile({targetDirectory:root,level:'configuration',fingerprintKey:'k'.repeat(64),
      runProcess:()=>({status:null,stdout:'',stderr:'',error:'Analysis time budget exhausted'})});
    assert.equal(timedOut.status,'environmentBlocked');
    assert(timedOut.diagnostics.some(item=>item.code==='CONFIGURATION_PROBE_FAILED'&&
      item.summary.includes('probe timeout')));
    const runtimeWithoutSdk=JSON.parse(runtime.slice('ORCHESTRATOR_BUILD_RUNTIME='.length));
    runtimeWithoutSdk.androidEnvironment[0].sdkDirectory=null;
    const missingSdk=inspectProjectProfile({targetDirectory:root,level:'configuration',fingerprintKey:'k'.repeat(64),
      runProcess:()=>({status:0,stdout:['ORCHESTRATOR_BUILD_RUNTIME='+JSON.stringify(runtimeWithoutSdk),model,features].join('\n'),
        stderr:'',error:null})});
    assert.equal(missingSdk.status,'environmentBlocked');
    assert(missingSdk.diagnostics.some(item=>item.code==='ANDROID_SDK_UNRESOLVED'));
    const nativeRuntime=JSON.parse(runtime.slice('ORCHESTRATOR_BUILD_RUNTIME='.length));
    nativeRuntime.androidEnvironment[0].nativeBuildRequired=true;
    const missingNdk=inspectProjectProfile({targetDirectory:root,level:'configuration',fingerprintKey:'k'.repeat(64),
      runProcess:()=>({status:0,stdout:['ORCHESTRATOR_BUILD_RUNTIME='+JSON.stringify(nativeRuntime),model,features].join('\n'),
        stderr:'',error:null})});
    assert.equal(missingNdk.status,'environmentBlocked');
    assert(missingNdk.diagnostics.some(item=>item.code==='ANDROID_NDK_UNRESOLVED'));
    nativeRuntime.androidEnvironment[0].nativeBuildRequired=false;
    const noNativeBuild=inspectProjectProfile({targetDirectory:root,level:'configuration',fingerprintKey:'k'.repeat(64),
      runProcess:()=>({status:0,stdout:['ORCHESTRATOR_BUILD_RUNTIME='+JSON.stringify(nativeRuntime),model,features].join('\n'),
        stderr:'',error:null})});
    assert.equal(noNativeBuild.diagnostics.some(item=>item.code==='ANDROID_NDK_UNRESOLVED'),false);
    const incompatibleRuntime=JSON.parse(runtime.slice('ORCHESTRATOR_BUILD_RUNTIME='.length));
    incompatibleRuntime.gradleVersion='6.7.1';
    const incompatible=inspectProjectProfile({targetDirectory:root,level:'configuration',fingerprintKey:'k'.repeat(64),
      runProcess:()=>({status:0,stdout:['ORCHESTRATOR_BUILD_RUNTIME='+JSON.stringify(incompatibleRuntime),model,features].join('\n'),
        stderr:'',error:null})});
    assert.equal(incompatible.status,'environmentBlocked');
    assert(incompatible.diagnostics.some(item=>item.code==='BUILD_JVM_INCOMPATIBLE'));
    const runtimeWithoutPlugin=JSON.parse(runtime.slice('ORCHESTRATOR_BUILD_RUNTIME='.length));
    runtimeWithoutPlugin.plugins=[];
    const unconfirmed=inspectProjectProfile({targetDirectory:root,level:'configuration',fingerprintKey:'k'.repeat(64),
      runProcess:()=>({status:0,stdout:['ORCHESTRATOR_BUILD_RUNTIME='+JSON.stringify(runtimeWithoutPlugin),model,features].join('\n'),
        stderr:'',error:null})});
    assert.equal(unconfirmed.status,'unknown');
    assert(unconfirmed.diagnostics.some(item=>item.code==='ANDROID_MODEL_ADAPTER_UNAVAILABLE'));
    const malformed=inspectProjectProfile({targetDirectory:root,level:'configuration',fingerprintKey:'k'.repeat(64),
      runProcess:()=>({status:0,stdout:[runtime,model,features,features].join('\n'),stderr:'',error:null})});
    assert.equal(malformed.status,'probeFailed');
    assert(malformed.diagnostics.some(item=>item.code==='CONFIGURATION_OUTPUT_INVALID'));
    for(const output of ['', [runtime,runtime,model,features].join('\n')]) {
      const invalid=inspectProjectProfile({targetDirectory:root,level:'configuration',fingerprintKey:'k'.repeat(64),
        runProcess:()=>({status:0,stdout:output,stderr:'',error:null})});
      assert.equal(invalid.status,'probeFailed');
      assert(invalid.diagnostics.some(item=>item.code==='CONFIGURATION_OUTPUT_INVALID'));
    }
    let configurationCalls=0;
    const graphOptions={targetDirectory:root,level:'graph',fingerprintKey:'k'.repeat(64),
      runProcess:()=>{configurationCalls++;return {status:0,stdout:[runtime,model,features].join('\n'),stderr:'',error:null};}};
    const noEntry=inspectProjectProfile(graphOptions);
    assert.equal(noEntry.graph,null);
    assert(noEntry.diagnostics.some(item=>item.code==='GRAPH_ENTRIES_REQUIRED'));
    let graphCalls=0;
    const unknownEntry=inspectProjectProfile({...graphOptions,entries:[':app:publish'],
      runGraphAnalysis:()=>{graphCalls++;throw new Error('should not analyze unknown entry');}});
    assert.equal(graphCalls,0);
    assert(unknownEntry.diagnostics.some(item=>item.code==='GRAPH_ENTRY_UNCONFIRMED'));
    const graphed=inspectProjectProfile({...graphOptions,gradleArguments:['--offline','--no-daemon'],entries:[':app:testDebugUnitTest'],
      runGraphAnalysis:(buildRoot,entries,timeoutMs,args)=>{graphCalls++;assert.deepEqual(args,['--offline','--no-daemon']);assert.equal(buildRoot,root);
        assert.deepEqual(entries,[':app:testDebugUnitTest']);assert.equal(timeoutMs,120000);
        return {result:{ok:true,error:null,outputSha256:'f'.repeat(64)},entries,
          nodes:[{task:':app:testDebugUnitTest',test:true}],unknown:[]};}});
    assert.equal(graphCalls,1);
    assert.equal(graphed.evidenceLevel,'graph');
    assert.equal(graphed.graph.status,'available');
    assert.equal(graphed.execution.taskActionsExecuted,false);
    const storedGraph=()=>({result:{ok:true,error:null,outputSha256:'f'.repeat(64)},
      entries:[':app:testDebugUnitTest'],nodes:[{task:':app:testDebugUnitTest',test:true}],unknown:[]});
    const beforeGraphRefresh=configurationCalls;
    assert.equal(refreshProjectProfile({...graphOptions,entries:[':app:testDebugUnitTest'],
      runGraphAnalysis:storedGraph}).status,'new');
    const reused=inspectProjectProfile({...graphOptions,entries:[':app:testDebugUnitTest'],
      runGraphAnalysis:()=>{throw new Error('same graph must be reused');}});
    assert.equal(reused.cache.graph,'reused');
    assert.equal(reused.graph.status,'available');
    assert.equal(reused.execution.taskActionsExecuted,false);
    assert.equal(configurationCalls,beforeGraphRefresh+2,'both graph refresh and reuse must probe fresh configuration facts');
    assert.equal(refreshProjectProfile({...graphOptions,entries:[':app:testDebugUnitTest'],
      runGraphAnalysis:()=>{throw new Error('same graph must be reused');}}).status,'unchanged');
    const unchangedBuild=readFileSync(join(root,'app/build.gradle'),'utf8');
    write('app/build.gradle',unchangedBuild+'\n// changed graph input\n');
    let freshGraphCalls=0;
    const invalidated=inspectProjectProfile({...graphOptions,entries:[':app:testDebugUnitTest'],
      runGraphAnalysis:()=>{freshGraphCalls++;return storedGraph();}});
    assert.equal(freshGraphCalls,1);
    assert.equal(invalidated.cache.graph,'fresh');
    assert.match(invalidated.cache.graphReason,/differ/);
    write('app/build.gradle',unchangedBuild);
    const raced=inspectProjectProfile({...graphOptions,entries:[':app:testDebugUnitTest'],gradleArguments:['--offline'],
      runGraphAnalysis:()=>{write('app/build.gradle',unchangedBuild+'\n// changed during graph\n');return storedGraph();}});
    assert.equal(raced.graph,null);
    assert.equal(raced.cache.graph,'unavailable');
    assert(raced.diagnostics.some(item=>item.code==='GRAPH_INPUT_CHANGED'));
    write('app/build.gradle',unchangedBuild);
    const exhausted=inspectProjectProfile({...graphOptions,timeoutMs:1000,entries:[':app:testDebugUnitTest'],
      runProcess:()=>{const until=Date.now()+1050;while(Date.now()<until){}
        return {status:0,stdout:[runtime,model,features].join('\n'),stderr:'',error:null};},
      runGraphAnalysis:()=>{throw new Error('graph must not start after the shared budget is exhausted');}});
    assert.equal(exhausted.status,'environmentBlocked');
    assert(exhausted.diagnostics.some(item=>item.code==='GRAPH_BUDGET_EXHAUSTED'));
    const failedGraph=inspectProjectProfile({...graphOptions,entries:[':app:testDebugUnitTest'],gradleArguments:['--offline'],
      runGraphAnalysis:()=>{throw new Error('secret-value');}});
    assert.equal(failedGraph.status,'probeFailed');
    assert.equal(JSON.stringify(failedGraph).includes('secret-value'),false);
    write('app/build.gradle',readFileSync(join(root,'app/build.gradle'),'utf8')+"\napply from: scriptLocation\n");
    const dynamicScript=inspectProjectProfile({targetDirectory:root,level:'configuration',fingerprintKey:'k'.repeat(64),
      runProcess:()=>({status:0,stdout:[runtime,model,features].join('\n'),stderr:'',error:null})});
    assert.equal(dynamicScript.inputs.complete,false);
    assert(dynamicScript.inputs.unknownInputs.includes('applied-script-unbound:app/build.gradle'));
    assert.throws(()=>inspectProjectProfile({targetDirectory:root,level:'configuration',gradleArguments:['test']}),/only accepts/);
  }finally{rmSync(root,{recursive:true,force:true});}
});
