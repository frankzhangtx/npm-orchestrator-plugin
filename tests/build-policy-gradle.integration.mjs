import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {existsSync,mkdtempSync,mkdirSync,readdirSync,writeFileSync,readFileSync,chmodSync,rmSync,symlinkSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {spawnSync} from 'node:child_process';
const require=createRequire(import.meta.url);
const {analyze,suggest,digest,closureSnapshots,materialDifferences}=require('../templates/automation/verification/build-policy.cjs');
const {gradleArguments}=require('../templates/automation/verification/bounded-execution.cjs');
const files=root=>!existsSync(root)?[]:readdirSync(root,{withFileTypes:true}).flatMap(e=>e.isDirectory()?files(join(root,e.name)):[join(root,e.name)]);
test('actual Gradle dry-run reports patterned Delete even for empty trees; compatible mode permits closure while retaining Test boundaries',()=>{
 const root=mkdtempSync(join(tmpdir(),'orchestrator-policy-gradle-'));
 try {
  const gradle=files(join(homedir(),'.gradle/wrapper/dists/gradle-9.4.1-all')).find(p=>p.endsWith('/bin/gradle'));assert(gradle);
  const put=(p,s)=>{mkdirSync(dirname(join(root,p)),{recursive:true});writeFileSync(join(root,p),s);};
  put('settings.gradle','rootProject.name="policy-fixture"\ninclude(":app")\n');
  put('gradlew',`#!/bin/sh\nexec '${gradle.replaceAll("'","'\\''")}' "$@"\n`);chmodSync(join(root,'gradlew'),0o755);
  put('.gitignore','.gradle/\n**/build/\n');
  const base=`plugins { id 'java' }
tasks.register('cleanLabel') { doLast { file('build/ran').text = 'yes' } }
tasks.register('lintDebug') {}
tasks.register('removeMaps', Delete) { delete fileTree(dir: 'build/assets', includes: ['**/*.bundle.map']) }
tasks.register('otherTest', Test) {}
test.dependsOn(cleanLabel, lintDebug)
test.finalizedBy(removeMaps)
`;
  put('app/build.gradle',base);
  const git=spawnSync('git',['init','-q'],{cwd:root});assert.equal(git.status,0);
  const report=analyze(root,[':app:test']);assert.equal(report.result.ok,true,report.log);
  assert(!existsSync(join(root,'app/build/ran')));
  const deletion=report.nodes.find(n=>n.task===':app:removeMaps');assert(deletion);
  assert.deepEqual(deletion.deleteTargets,[{root:'app/build/assets',includes:['**/*.bundle.map'],excludes:[],kind:'tree'}]);
  assert.deepEqual(report.unknown,[]);
  const policy=suggest(report,{source:'fixture explicit approval'});
  assert.equal(materialDifferences(report,policy).status,'withinReviewedScope');
  put('automation/build-task-policy.json',JSON.stringify(policy));
  const c={schemaVersion:9,buildPolicy:{version:1,buildTaskAllowlistEnabled:false,policySha256:null,rules:[]},targetTests:[{gradleTask:':app:test',filter:'example.FeatureTest'}],verification:{scope:{version:3,mode:'bounded',regressionTests:[],tasks:{assembleTasks:[],lintTasks:[],deviceTestTasks:[]}}}};
  const config={gradleVerification:{lintTasks:[':app:lintDebug']}};
  const run=()=>spawnSync(gradle,[':app:test','--dry-run','--offline','--no-daemon',...gradleArguments(c,[':app:test'],config,root)],{cwd:root,encoding:'utf8',timeout:120000});
  let result=run();assert.equal(result.status,0,result.stdout+result.stderr);
  c.buildPolicy={version:1,buildTaskAllowlistEnabled:true,policySha256:digest(policy),rules:closureSnapshots(policy)};
  result=run();assert.equal(result.status,0,result.stdout+result.stderr);
  // Runtime graph changes must not silently reuse policy, including changed patterns.
  put('app/build.gradle',base.replace('**/*.bundle.map','**/*'));
  assert.throws(()=>run(),/fingerprint changed/);
  c.buildPolicy={version:1,buildTaskAllowlistEnabled:false,policySha256:null,rules:[]};
  put('app/build.gradle',base+'\ntest.dependsOn(otherTest)\n');
  result=run();assert.notEqual(result.status,0);assert.match(result.stdout+result.stderr,/Test task exceeds/);
  delete c.buildPolicy;c.schemaVersion=7;
  put('app/build.gradle',base);
  result=run();assert.notEqual(result.status,0);assert.match(result.stdout+result.stderr,/Cleanup requires explicit approval|Verification task exceeds/);
  for (const extra of [
    "removeMaps.doLast { throw new GradleException('must not execute') }",
    "removeMaps.actions.clear(); removeMaps.doLast { throw new GradleException('must not execute') }",
    "removeMaps.delete(providers.provider { file('build/dynamic') })",
    "removeMaps.delete(file('src/main'))"
  ]) {
    put('app/build.gradle',base+'\n'+extra+'\n');
    const unknown=analyze(root,[':app:test']);
    assert.equal(unknown.result.ok,true,unknown.log);
    assert(unknown.unknown.some(item=>item.task===':app:removeMaps'),extra);
    assert.throws(()=>suggest(unknown,{source:'fixture'}),/unknown/);
  }
  for(const [name,definition] of [
    ['execUnsafe',`tasks.register('execUnsafe', Exec) { commandLine 'echo', 'unsafe' }`],
    ['publishDemo',`tasks.register('publishDemo') { doLast { file('build/published').text='yes' } }`],
  ]) {
    put('app/build.gradle',base+'\n'+definition+`\ntest.dependsOn(${name})\n`);
    const unknown=analyze(root,[':app:test']);
    assert.equal(unknown.result.ok,true,unknown.log);
    assert(unknown.unknown.some(item=>item.task===`:app:${name}`),name);
    const differences=materialDifferences(unknown,policy).differences;
    assert(differences.some(item=>item.code==='UNKNOWN_ACTION'&&item.task===`:app:${name}`),name);
    assert(differences.some(item=>item.code===(name==='execUnsafe'?'EXEC_ACTION_CHANGE':'PUBLISH_ACTION_CHANGE')&&
      item.task===`:app:${name}`),name);
    assert.throws(()=>suggest(unknown,{source:'fixture'}),/unknown/);
  }
  mkdirSync(join(root,'app/build'),{recursive:true});
  symlinkSync(join(root,'app/build'),join(root,'app/linked-build'));
  put('app/build.gradle',base.replace('build/assets','linked-build/assets'));
  const linked=analyze(root,[':app:test']);
  assert.equal(linked.result.ok,true,linked.log);
  assert(linked.unknown.some(item=>item.task===':app:removeMaps'));
  assert(!existsSync(join(root,'app/build/ran')),'analysis must never execute task actions');
 }finally{rmSync(root,{recursive:true,force:true});}
});
