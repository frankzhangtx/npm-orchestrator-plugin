import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import test from 'node:test';
import { validateProjectCapabilities, capabilityVerification, detectionWithCapabilities, detectAndroidProject,
  planAdaptiveProjectTemplates, parseProjectCapabilities } from '../dist/index.js';
import { createRequire } from 'node:module';
import { projectInputBinding } from '../dist/adaptation/fingerprint.js';
const { validateConfigurationModel, selectVerification } = createRequire(import.meta.url)('../templates/automation/verification/project.cjs');
const task = (module, name, kind, variant=null) => ({path:`:${module}:${name}`,kind,variant});
function fixture() {
  const root=mkdtempSync(join(tmpdir(),'android-model-'));
  const write=(name,text)=>{mkdirSync(dirname(join(root,name)),{recursive:true});writeFileSync(join(root,name),text);};
  mkdirSync(join(root,'.git'));
  write('settings.gradle',"rootProject.name='mobile'\ninclude ':handset', ':logic'\n");
  write('gradlew','#!/bin/sh\n'); write('gradle/wrapper/gradle-wrapper.properties','distributionUrl=fixture\n');
  write('handset/build.gradle',"plugins { id 'com.android.application' }\n");
  write('logic/build.gradle',"plugins { id 'java-library' }\n");
  const module=(name,type,dependencies,tasks)=>({gradlePath:`:${name}`,directory:name,buildFile:`${name}/build.gradle`,type,
    namespace:type==='application'?'example.mobile':null,applicationId:null,dependencies,
    sources:[{name:'main',kind:'production',paths:[`${name}/code/**`]},{name:'test',kind:'test',paths:[`${name}/checks/**`]}],tasks});
  const model={version:1,buildRoot:'.',modules:[module('handset','application',[':logic'],[
    task('handset','testDemoStagingUnitTest','unit','DemoStaging'),task('handset','assembleDemoStaging','assemble','DemoStaging')]),
    module('logic','jvm-library',[],[task('logic','test','unit'),task('logic','assemble','assemble')])]};
  return {root,write,model,cleanup:()=>rmSync(root,{recursive:true,force:true})};
}
test('custom sources, non-Debug tasks and reachable JVM dependencies drive configuration and Shell validation',()=>{
  const f=fixture();try {
    const detection=detectionWithCapabilities(detectAndroidProject(f.root),f.model);
    const matrix=capabilityVerification(f.model,':handset');
    const plan=planAdaptiveProjectTemplates(f.root,{projectDetection:detection,gradleVerification:matrix});
    assert.deepEqual(matrix.fullUnitTestTasks,[':handset:testDemoStagingUnitTest',':logic:test']);
    assert.deepEqual(matrix.assembleTasks,[':handset:assembleDemoStaging',':logic:assemble']);
    assert.deepEqual(matrix.deviceTestTasks,[]);assert.deepEqual(matrix.lintTasks,[]);
    assert.deepEqual(plan.taskContractExample.allowedPaths,['handset/code/**','handset/checks/**']);
    assert.deepEqual(plan.taskContractExample.verification.scope,{version:3,mode:'bounded',maxManualRetries:1,baseline:'snapshot',buildMode:'incremental',regressionTests:[],tasks:{assembleTasks:[],lintTasks:[],deviceTestTasks:[]}});
    const preview=selectVerification(plan.automationConfig,plan.taskContractExample,f.root,[],true);
    assert.deepEqual(preview.buildDependencies,[':logic']);
    assert.deepEqual(preview.tasks.assembleTasks,[]);
    assert.equal(plan.automationConfig.androidProject.primaryModule,':handset');
    validateConfigurationModel(plan.automationConfig,f.root);
    const primary=planAdaptiveProjectTemplates(f.root,{projectDetection:detection,moduleScope:'primary',primaryModule:':logic',gradleVerification:matrix});
    assert.deepEqual(primary.taskContractExample.allowedPaths,['logic/code/**','logic/checks/**']);
    assert.equal(primary.taskContractExample.targetTests[0].gradleTask,':logic:test');
    assert.equal(primary.taskContractExample.targetTests[0].filter,'example.ReplaceWithFocusedTest');
    selectVerification(primary.automationConfig,primary.taskContractExample,f.root,[],true);
    assert.deepEqual(primary.automationConfig.gradleVerification.fullUnitTestTasks,matrix.fullUnitTestTasks);
    f.write('config.json',JSON.stringify(plan.automationConfig));
    const shell=spawnSync('node',['templates/automation/verification/project.cjs',join(f.root,'config.json'),f.root],{encoding:'utf8'});
    assert.equal(shell.status,0,shell.stderr);
    const bad=structuredClone(plan.automationConfig);bad.gradleVerification.fullUnitTestTasks=[':logic:test'];
    assert.throws(()=>validateConfigurationModel(bad,f.root),/omits module/);
    bad.gradleVerification.fullUnitTestTasks=matrix.fullUnitTestTasks;bad.androidProject.productionPaths.push('other/**');
    assert.throws(()=>validateConfigurationModel(bad,f.root),/source paths differ/);
  }finally{f.cleanup();}
});
test('new model refuses unrelated JVM modules, missing edges, unsafe/overlapping roots and fabricated tasks',()=>{
  const f=fixture();try {
    for(const mutate of [
      m=>{m.modules[0].dependencies=[]},m=>{m.modules[0].dependencies=[':missing']},
      m=>{m.modules[0].sources[0].paths=['../outside/**']},m=>{m.modules[0].sources[0].paths=['handset/build/generated/**']},
      m=>{m.modules[0].sources[0].paths=['handset/checks/**']},m=>{m.modules[0].sources[0].paths=['handset/**']},
      m=>{m.modules[0].tasks[0].path=':outside:test'},m=>{m.modules[0].type='jvm-library'},
    ]){const model=structuredClone(f.model);mutate(model);assert.throws(()=>validateProjectCapabilities(model,f.root));}
    symlinkSync('/does-not-exist',join(f.root,'linked'));
    const symlink=structuredClone(f.model);symlink.modules[0].sources[0].paths=['linked/code/**'];
    assert.throws(()=>validateProjectCapabilities(symlink,f.root),/symbolic-link/);
  }finally{f.cleanup();}
});
test('runtime model is portable and rejects duplicate, malformed and out-of-build output',()=>{
  const f=fixture();try {
    const raw=structuredClone(f.model);raw.buildRoot=f.root;
    for(const m of raw.modules){m.directory=join(f.root,m.directory);m.buildFile=join(f.root,m.buildFile);for(const s of m.sources)s.paths=s.paths.map(p=>join(f.root,p));}
    const line=m=>'OPENCODE_ANDROID_ORCHESTRATOR_MODEL='+Buffer.from(JSON.stringify(m)).toString('base64');
    assert.deepEqual(parseProjectCapabilities(line(raw),f.root,f.root),f.model);
    assert.throws(()=>parseProjectCapabilities(line(raw)+'\n'+line(raw),f.root,f.root),/duplicate/);
    raw.modules[0].sources[0].paths=['/outside/code/**'];
    assert.throws(()=>parseProjectCapabilities(line(raw),f.root,f.root));
  }finally{f.cleanup();}
});
test('Debug leads focused feedback while non-Debug variants and Android consumers remain required',()=>{
  const f=fixture();try {
    f.model.modules[0].tasks.push(task('handset','testDemoDebugUnitTest','unit','DemoDebug'),task('handset','assembleDemoDebug','assemble','DemoDebug'));
    const matrix=capabilityVerification(f.model,':handset');
    assert.deepEqual(matrix.fullUnitTestTasks,[':handset:testDemoDebugUnitTest',':handset:testDemoStagingUnitTest',':logic:test']);
    assert.deepEqual(matrix.assembleTasks,[':handset:assembleDemoStaging',':handset:assembleDemoDebug',':logic:assemble']);
  }finally{f.cleanup();}
});

test('variants without local tests retain build, lint and device gates and cannot be omitted',()=>{
  const f=fixture();try {
    f.model.modules[0].tasks.push(task('handset','assembleRelease','assemble','Release'),
      task('handset','lintRelease','lint','Release'),task('handset','connectedReleaseAndroidTest','device','Release'));
    const matrix=capabilityVerification(f.model,':handset');
    assert(matrix.assembleTasks.includes(':handset:assembleRelease'));
    assert.deepEqual(matrix.lintTasks,[':handset:lintRelease']);
    assert.deepEqual(matrix.deviceTestTasks,[':handset:connectedReleaseAndroidTest']);
    const detection=detectionWithCapabilities(detectAndroidProject(f.root),f.model);
    const plan=planAdaptiveProjectTemplates(f.root,{projectDetection:detection,gradleVerification:matrix});
    plan.automationConfig.gradleVerification.assembleTasks=matrix.assembleTasks.filter(t=>!t.endsWith('assembleRelease'));
    assert.throws(()=>validateConfigurationModel(plan.automationConfig,f.root),/build verification omits module/);
  }finally{f.cleanup();}
});

test('composite discovery keeps identical local task names bound to their build and rejects missing build records',()=>{
  const f=fixture();try {
    f.write('alpha/settings.gradle',"rootProject.name='alpha'\ninclude ':logic'\n");
    f.write('alpha/logic/build.gradle',"plugins { id 'java-library' }\n");
    const absolute=m=>({...m,directory:join(f.root,m.directory),buildFile:join(f.root,m.buildFile),
      sources:m.sources.map(s=>({...s,paths:s.paths.map(p=>join(f.root,p))}))});
    const rootModules=f.model.modules.map(absolute);
    rootModules[0].dependencies=[{buildId:':alpha',path:':logic'}];
    const included=absolute({...structuredClone(f.model.modules[1]),directory:'alpha/logic',buildFile:'alpha/logic/build.gradle',
      sources:[{name:'main',kind:'production',paths:['alpha/logic/code/**']},{name:'test',kind:'test',paths:['alpha/logic/checks/**']}],
      tasks:[task('logic','test','unit'),task('logic','assemble','assemble')]});
    const main={version:2,buildId:':',buildRoot:f.root,buildName:'mobile',kind:'business',
      includes:[{name:'alpha',root:join(f.root,'alpha')}],modules:rootModules};
    const alpha={version:2,buildId:':alpha',buildRoot:join(f.root,'alpha'),buildName:'alpha',kind:'business',
      includes:[],modules:[included]};
    const line=m=>'OPENCODE_ANDROID_ORCHESTRATOR_MODEL='+Buffer.from(JSON.stringify(m)).toString('base64');
    const model=parseProjectCapabilities(`${line(main)}\n${line(alpha)}`,f.root,f.root);
    assert.equal(model.version,2);
    const relocated=mkdtempSync(join(tmpdir(),'android-model-relocated-'));
    try {
      assert.equal(validateProjectCapabilities(model,relocated),model);
      assert.deepEqual(model.builds.map(build=>build.root),['.','alpha']);
    }finally{rmSync(relocated,{recursive:true,force:true});}
    assert(model.modules.some(m=>m.gradlePath===':alpha:logic' && m.buildId===':alpha' && m.localGradlePath===':logic' &&
      m.tasks.some(t=>t.path===':alpha:logic:test'&&t.buildId===':alpha'&&t.localPath===':logic:test')));
    assert(model.modules.some(m=>m.gradlePath===':logic' && m.tasks.some(t=>t.path===':logic:test'))===false);
    const forgedTask=structuredClone(model);
    forgedTask.modules.find(m=>m.gradlePath===':alpha:logic').tasks[0].buildId=':';
    assert.throws(()=>validateProjectCapabilities(forgedTask,f.root),/task does not belong/);
    const forgedLocalPath=structuredClone(model);
    forgedLocalPath.modules.find(m=>m.gradlePath===':alpha:logic').tasks[0].localPath=':another:test';
    assert.throws(()=>validateProjectCapabilities(forgedLocalPath,f.root),/task does not belong/);
    assert.throws(()=>parseProjectCapabilities(line(main),f.root,f.root),/completely configured/);
  }finally{f.cleanup();}
});

test('runtime included build records infer stable aliases and substituted product dependencies',()=>{
  const f=fixture();try {
    f.write('build-logic/settings.gradle',"rootProject.name='conventions'\n");
    f.write('business/settings.gradle',"rootProject.name='domain'\n");
    f.write('business/build.gradle',"plugins { id 'java-library' }\n");
    const absolute=m=>({...m,directory:join(f.root,m.directory),buildFile:join(f.root,m.buildFile),
      sources:m.sources.map(s=>({...s,paths:s.paths.map(p=>join(f.root,p))}))});
    const android=absolute(structuredClone(f.model.modules[0]));
    android.dependencies=[{group:'sample',name:'domain'}];
    const domain=absolute({...structuredClone(f.model.modules[1]),gradlePath:':',directory:'business',buildFile:'business/build.gradle',
      dependencies:[],sources:[{name:'main',kind:'production',paths:['business/code/**']},{name:'test',kind:'test',paths:['business/checks/**']}],
      tasks:[{path:':test',kind:'unit',variant:null},{path:':assemble',kind:'assemble',variant:null}]});
    const main={version:2,buildRoot:f.root,buildName:'mobile',kind:'business',
      includes:[{name:'convention-alias',root:join(f.root,'build-logic')},{name:'business',root:join(f.root,'business')}],
      coordinates:[],modules:[android]};
    const plugin={version:2,buildRoot:join(f.root,'build-logic'),buildName:'conventions',kind:'plugin',includes:[],coordinates:[],modules:[]};
    const business={version:2,buildRoot:join(f.root,'business'),buildName:'domain',kind:'business',includes:[],
      coordinates:[{path:':',group:'sample',name:'domain'}],modules:[domain]};
    const line=m=>'OPENCODE_ANDROID_ORCHESTRATOR_MODEL='+Buffer.from(JSON.stringify(m)).toString('base64');
    const model=parseProjectCapabilities([plugin,business,main].map(line).join('\n'),f.root,f.root);
    assert.deepEqual(model.builds.map(b=>b.id),[':',':business',':convention-alias']);
    assert.deepEqual(model.modules.find(m=>m.gradlePath===':handset').dependencies,[':business']);
    assert(model.modules.some(m=>m.gradlePath===':business'&&m.tasks.some(t=>t.path===':business:test')));
    const outside=mkdtempSync(join(tmpdir(),'android-external-build-'));
    try {
      const externalMain=structuredClone(main);
      externalMain.includes[1].root=outside;
      const externalBusiness=structuredClone(business);
      externalBusiness.buildRoot=outside;
      assert.throws(()=>parseProjectCapabilities([plugin,externalBusiness,externalMain].map(line).join('\n'),f.root,f.root),
        /unsafe repository path/);
    }finally{rmSync(outside,{recursive:true,force:true});}
    symlinkSync('business',join(f.root,'business-alias'));
    const aliasMain=structuredClone(main);
    aliasMain.includes[1].root=join(f.root,'business-alias');
    const aliasBusiness=structuredClone(business);
    aliasBusiness.buildRoot=join(f.root,'business-alias');
    assert.throws(()=>parseProjectCapabilities([plugin,aliasBusiness,aliasMain].map(line).join('\n'),f.root,f.root),
      /symbolic-link/);
    const wrongOwner=structuredClone(model);
    wrongOwner.modules.find(m=>m.gradlePath===':business').directory='handset';
    assert.throws(()=>validateProjectCapabilities(wrongOwner,f.root),/module outside selected build/);
    const wrongBuildFile=structuredClone(model);
    wrongBuildFile.modules.find(m=>m.gradlePath===':business').buildFile='handset/build.gradle';
    assert.throws(()=>validateProjectCapabilities(wrongBuildFile,f.root),/module outside selected build/);
    const wrongSource=structuredClone(model);
    wrongSource.modules.find(m=>m.gradlePath===':business').sources[0].paths=['handset/code/**'];
    assert.throws(()=>validateProjectCapabilities(wrongSource,f.root),/generated or protected source root/);
    const stolenIncludedSource=structuredClone(model);
    stolenIncludedSource.modules.find(m=>m.gradlePath===':handset').sources[0].paths=['business/code/**'];
    assert.throws(()=>validateProjectCapabilities(stolenIncludedSource,f.root),/source root overlaps another included build/);
    const stolenIncludedModule=structuredClone(model);
    stolenIncludedModule.modules.find(m=>m.gradlePath===':handset').directory='business';
    assert.throws(()=>validateProjectCapabilities(stolenIncludedModule,f.root),/module overlaps another included build/);
    const detection=detectionWithCapabilities(detectAndroidProject(f.root),model);
    const plan=planAdaptiveProjectTemplates(f.root,{projectDetection:detection,gradleVerification:capabilityVerification(model)});
    assert(plan.automationConfig.protectedPaths.includes('build-logic/**'));
    validateConfigurationModel(plan.automationConfig,f.root);
    f.write('build-logic/src/main/java/Plugin.java','class Plugin { int version = 1; }\n');
    assert.equal(spawnSync('git',['init','-q'],{cwd:f.root}).status,0);
    assert.equal(spawnSync('git',['add','.'],{cwd:f.root}).status,0);
    const bind=()=>projectInputBinding({gitRoot:f.root,buildRoot:f.root,environment:{},fingerprintKey:'x'.repeat(64),capabilities:model});
    const before=bind();
    assert(before.files.includes('gradlew'));
    f.write('gradlew','#!/bin/sh\n# changed wrapper\n');
    assert.notEqual(bind().sha256,before.sha256);
    f.write('gradlew','#!/bin/sh\n');
    unlinkSync(join(f.root,'gradlew'));
    const missingWrapper=bind();
    assert.equal(missingWrapper.complete,false);
    assert(missingWrapper.unknownInputs.includes('missing:gradlew'));
    f.write('gradlew','#!/bin/sh\n');
    unlinkSync(join(f.root,'build-logic/settings.gradle'));
    const missingScript=bind();
    assert.equal(missingScript.complete,false);
    assert(missingScript.unknownInputs.includes('missing:build-logic/settings.gradle'));
    f.write('build-logic/settings.gradle',"rootProject.name='conventions'\n");
    f.write('build-logic/real-settings.gradle',"rootProject.name='conventions'\n");
    unlinkSync(join(f.root,'build-logic/settings.gradle'));
    symlinkSync('real-settings.gradle',join(f.root,'build-logic/settings.gradle'));
    const linkedScript=bind();
    assert.equal(linkedScript.complete,false);
    assert(linkedScript.unknownInputs.includes('unsafe-build-input:build-logic/settings.gradle'));
    unlinkSync(join(f.root,'build-logic/settings.gradle'));
    unlinkSync(join(f.root,'build-logic/real-settings.gradle'));
    f.write('build-logic/settings.gradle',"rootProject.name='conventions'\n");
    f.write('gradlew-target','#!/bin/sh\n');
    unlinkSync(join(f.root,'gradlew'));
    symlinkSync('gradlew-target',join(f.root,'gradlew'));
    const linkedWrapper=bind();
    assert.equal(linkedWrapper.complete,false);
    assert(linkedWrapper.unknownInputs.includes('unsafe-build-input:gradlew'));
    unlinkSync(join(f.root,'gradlew'));
    unlinkSync(join(f.root,'gradlew-target'));
    f.write('gradlew','#!/bin/sh\n');
    assert(before.files.includes('build-logic/src/main/java/Plugin.java'));
    f.write('build-logic/src/main/java/Plugin.java','class Plugin { int version = 2; }\n');
    assert.notEqual(bind().sha256,before.sha256);
    f.write('automation/project-verification-policy.json','{"version":1}\n');
    const beforePolicy=bind();
    assert(beforePolicy.files.includes('automation/project-verification-policy.json'));
    f.write('automation/project-verification-policy.json','{"version":2}\n');
    assert.notEqual(bind().sha256,beforePolicy.sha256);
    const beforeBuildPolicy=bind();
    f.write('automation/build-task-policy.json','{"version":1,"rules":[]}\n');
    assert.notEqual(bind().sha256,beforeBuildPolicy.sha256);
    f.write('handset/gradle.properties','feature=one\n');
    const beforeGradleProperties=bind();
    assert(beforeGradleProperties.files.includes('handset/gradle.properties'));
    f.write('handset/gradle.properties','feature=two\n');
    assert.notEqual(bind().sha256,beforeGradleProperties.sha256);
    f.write('gradle.properties','org.gradle.parallel=false\n');
    const beforeRootProperties=bind();
    assert(beforeRootProperties.files.includes('gradle.properties'));
    f.write('gradle.properties','org.gradle.parallel=true\n');
    assert.notEqual(bind().sha256,beforeRootProperties.sha256);
    f.write('gradle/gradle-daemon-jvm.properties','toolchainVersion=17\n');
    const beforeDaemonProperties=bind();
    assert(beforeDaemonProperties.files.includes('gradle/gradle-daemon-jvm.properties'));
    f.write('gradle/gradle-daemon-jvm.properties','toolchainVersion=21\n');
    assert.notEqual(bind().sha256,beforeDaemonProperties.sha256);
    f.write('local.properties','sdk.dir=/tmp/sdk-one\n');
    const beforeLocalProperties=bind();
    assert(beforeLocalProperties.files.includes('local.properties'));
    f.write('local.properties','sdk.dir=/tmp/sdk-two\n');
    assert.notEqual(bind().sha256,beforeLocalProperties.sha256);
    f.write('automation/project-inputs.json',JSON.stringify({version:1,
      files:['private/repository.properties'],environmentKeys:['ORCHESTRATOR_PRIVATE_TOKEN']})+'\n');
    const missingPrivate=bind();
    assert(missingPrivate.unknownInputs.includes('declared-private-file-unavailable:private/repository.properties'));
    assert(missingPrivate.unknownInputs.includes('declared-environment-unavailable:ORCHESTRATOR_PRIVATE_TOKEN'));
    f.write('private/repository.properties','repositoryPassword=secret-one\n');
    const privateBind=token=>projectInputBinding({gitRoot:f.root,buildRoot:f.root,
      environment:{ORCHESTRATOR_PRIVATE_TOKEN:token},fingerprintKey:'x'.repeat(64),capabilities:model});
    const privateBefore=privateBind('token-one');
    assert(privateBefore.files.includes('declared-private:private/repository.properties'));
    assert(privateBefore.environmentKeys.includes('ORCHESTRATOR_PRIVATE_TOKEN'));
    assert.equal(privateBefore.unknownInputs.some(item=>item.startsWith('declared-')),false);
    assert.equal(JSON.stringify(privateBefore).includes('secret-one'),false);
    assert.equal(JSON.stringify(privateBefore).includes('token-one'),false);
    f.write('private/repository.properties','repositoryPassword=secret-two\n');
    assert.notEqual(privateBind('token-one').sha256,privateBefore.sha256);
    assert.notEqual(privateBind('token-two').sha256,privateBind('token-one').sha256);
    f.write('automation/project-inputs.json',JSON.stringify({version:1,
      files:['../outside.properties'],environmentKeys:[]})+'\n');
    assert(bind().unknownInputs.includes('project-input-declaration-invalid'));
    f.write('handset/gradle.lockfile','example:library:1.0=compileClasspath\n');
    const beforeLock=bind();
    assert(beforeLock.files.includes('handset/gradle.lockfile'));
    f.write('handset/gradle.lockfile','example:library:2.0=compileClasspath\n');
    assert.notEqual(bind().sha256,beforeLock.sha256);
    f.write('jdk/release','JAVA_VERSION="17.0.1"\n');
    const actualJvm=()=>projectInputBinding({gitRoot:f.root,buildRoot:f.root,environment:{},
      fingerprintKey:'x'.repeat(64),capabilities:model,runtime:{javaHome:join(f.root,'jdk'),androidEnvironment:[]}});
    const originalJvm=actualJvm();
    assert(originalJvm.files.includes('actual-build-java/release'));
    f.write('jdk/release','JAVA_VERSION="17.0.2"\n');
    assert.notEqual(actualJvm().sha256,originalJvm.sha256);
    f.write('tablet/build.gradle',"plugins { id 'com.android.application' }\n");
    f.write('settings.gradle',"rootProject.name='mobile'\ninclude ':handset', ':logic', ':tablet'\n");
    const shifted=structuredClone(model);
    shifted.modules.find(m=>m.gradlePath===':handset').dependencies=[];
    shifted.modules.push({buildId:':',localGradlePath:':tablet',gradlePath:':tablet',directory:'tablet',
      buildFile:'tablet/build.gradle',type:'application',namespace:'example.tablet',applicationId:null,
      dependencies:[':business'],sources:[{name:'main',kind:'production',paths:['tablet/code/**']},
        {name:'test',kind:'test',paths:['tablet/checks/**']}],
      tasks:[{path:':tablet:testDemoStagingUnitTest',localPath:':tablet:testDemoStagingUnitTest',buildId:':',kind:'unit',variant:'DemoStaging'},
        {path:':tablet:assembleDemoStaging',localPath:':tablet:assembleDemoStaging',buildId:':',kind:'assemble',variant:'DemoStaging'}]});
    validateProjectCapabilities(shifted,f.root);
    const shiftedDetection=detectionWithCapabilities(detectAndroidProject(f.root),shifted);
    const shiftedPlan=planAdaptiveProjectTemplates(f.root,{projectDetection:shiftedDetection,
      gradleVerification:capabilityVerification(shifted)});
    const selected=selectVerification({...shiftedPlan.automationConfig,lintEnabled:false},
      {id:'TASK-EDGE',planPath:'docs/plans/TASK-EDGE.md',allowedPaths:['business/code/**'],
        targetTests:[{gradleTask:':business:test'}],verification:{scope:{version:1,mode:'affected',variants:'all',maxManualRetries:1}}},
      f.root,['business/code/Bridge.java']);
    assert.deepEqual(selected.affectedModules,[':business',':tablet']);
    assert(selected.entryDecisions.every(entry=>entry.module!==':handset'||entry.decision==='excluded'));
  }finally{f.cleanup();}
});
