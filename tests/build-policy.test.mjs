import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtempSync,realpathSync,mkdirSync,writeFileSync,readFileSync,rmSync,symlinkSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
const require=createRequire(import.meta.url);
const p=require('../templates/automation/verification/build-policy.cjs');
const {buildPolicyCli}=await import('../dist/doctor/build-policy-cli.js');
function fixture(t){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'build-policy-')));t.after(()=>rmSync(root,{recursive:true,force:true}));
 assert.equal(spawnSync('git',['init','-q'],{cwd:root}).status,0);
 writeFileSync(join(root,'settings.gradle'),'rootProject.name="fixture"\n');
 writeFileSync(join(root,'build.gradle'),'// build\n');
 const graph={version:1,root,nodes:[{task:':assemble',type:'org.gradle.api.DefaultTask',test:false,delete:false,deleteTargets:[],unknown:[],dependencies:[],finalizers:[]}]};
 writeFileSync(join(root,'gradlew'),`#!/usr/bin/env node\nconsole.log('ORCHESTRATOR_BUILD_GRAPH='+${JSON.stringify(JSON.stringify(graph))});\n`);chmodSync(join(root,'gradlew'),0o755);
 return root;
}
test('analysis cache distinguishes missing/current/stale/invalid and stores immutable logs',t=>{
 const root=fixture(t),entries=[':assemble'];
 assert.equal(p.cachedAnalysis(root,entries).status,'missing');
 const saved=p.saveAnalysis(root,entries);assert(saved.report.result.ok);
 assert.equal(p.cachedAnalysis(root,entries).status,'current');
 const old=readFileSync(saved.evidence,'utf8');
 writeFileSync(join(root,'build.gradle'),'// edited build\n');
 assert.equal(p.cachedAnalysis(root,entries).status,'stale');
 assert.equal(readFileSync(saved.evidence,'utf8'),old);
 const current=p.saveAnalysis(root,entries);assert.notEqual(current.evidence,saved.evidence);
 const file=p.cachedAnalysis(root,entries).file;writeFileSync(file,'{broken');assert.equal(p.cachedAnalysis(root,entries).status,'invalid');
});
test('analysis timeout and output failures cannot become policy suggestions',t=>{
 const root=fixture(t);
 writeFileSync(join(root,'gradlew'),'#!/usr/bin/env node\nsetInterval(()=>{},1000);\n');
 const report=p.analyze(root,[':assemble'],{timeoutMs:1000});
 assert.equal(report.result.ok,false);assert.match(report.result.error,/time budget/);
 assert.throws(()=>p.suggest(report,{source:'operator'}),/failed or unknown/);
 assert.throws(()=>p.analyze(root,['clean;rm'],{}),/Exact Gradle/);
 assert.throws(()=>p.analyze(root,[':assemble'],{args:['--init-script=evil']}),/Unsupported/);
});
test('strict policy rejects unknown deletion targets, unapproved subsets and path aliases',t=>{
 const root=fixture(t);mkdirSync(join(root,'automation'));
 const report=p.analyze(root,[':assemble']);
 const policy=p.suggest(report,{source:'explicit fixture authorization'});
 writeFileSync(join(root,'automation/build-task-policy.json'),JSON.stringify(policy));
 const c={schemaVersion:9,buildPolicy:{version:1,buildTaskAllowlistEnabled:true,policySha256:p.digest(policy),rules:p.closureSnapshots(policy)}};
 assert.equal(p.runtimeRules(c,root,root,[':assemble'],'focused').length,1);
 assert.throws(()=>p.runtimeRules(c,root,root,[':assemble'],'prepare'),/No authorized/);
 const bad=structuredClone(c);bad.buildPolicy.rules[0].sha256='0'.repeat(64);assert.throws(()=>p.checkSnapshot(bad,root),/unauthorized/);
 report.unknown=[{task:':purge',reason:'provider'}];assert.throws(()=>p.suggest(report,{source:'operator'}),/unknown/);
 symlinkSync(tmpdir(),join(root,'outside'));assert.throws(()=>p.contained(root,'outside/data'),/symbolic link/);
 assert.throws(()=>p.contained(root,'../escape'),/Invalid/);
 assert.throws(()=>p.contained(root,'.git/objects'),/Invalid/);
});
test('material graph preview distinguishes reviewed closure from delete, Exec and publish changes',t=>{
 const root=fixture(t),report=p.analyze(root,[':assemble']);
 const policy=p.suggest(report,{source:'fixture-review'});
 assert.equal(p.materialDifferences(report,policy).status,'withinReviewedScope');
 assert.equal(p.materialDifferences(report,null).status,'noReviewedPolicy');
 assert.equal(p.materialDifferences(report,{version:1,rules:[]}).status,'noReviewedPolicy');
 const changed=structuredClone(report);
 changed.nodes[0].deleteTargets=[{kind:'path',root:'build/output.bin',includes:[],excludes:[]}];
 changed.nodes.push({...structuredClone(changed.nodes[0]),task:':runTool',type:'org.gradle.api.tasks.Exec',deleteTargets:[],
   unknown:['Executable cannot be proven safe']});
 changed.nodes.push({...structuredClone(changed.nodes[0]),task:':publishRelease',type:'org.gradle.api.publish.maven.tasks.PublishToMavenRepository',deleteTargets:[]});
 const codes=p.materialDifferences(changed,policy).differences.map(item=>item.code);
 assert(codes.includes('DELETE_SCOPE_CHANGE'));
 assert(codes.includes('UNKNOWN_ACTION'));
 assert(codes.includes('EXEC_ACTION_CHANGE'));
 assert(codes.includes('PUBLISH_ACTION_CHANGE'));
 assert(codes.includes('TASK_OUTSIDE_POLICY'));
});
test('build-policy diff CLI requires current graph inputs and never grants authority',t=>{
 const root=fixture(t),report=p.analyze(root,[':assemble']);
 mkdirSync(join(root,'automation'));writeFileSync(join(root,'automation/config.json'),JSON.stringify({buildTaskAllowlistEnabled:false}));
 const file=join(root,'report.json');writeFileSync(file,JSON.stringify(report));
 assert.deepEqual(buildPolicyCli(['diff',root,file]),{materialDifferences:{version:1,status:'noReviewedPolicy',differences:[]},authority:'none'});
 writeFileSync(join(root,'build.gradle'),'// changed\n');
 assert.throws(()=>buildPolicyCli(['diff',root,file]),/stale/);
});
test('fingerprints include untracked build logic and environment without exposing secrets',t=>{
 const root=fixture(t),env={...process.env,ORG_GRADLE_PROJECT_token:'secret-one'};
 const first=p.inputFingerprint(root,[':assemble'],[],env);
 env.ORG_GRADLE_PROJECT_token='secret-two';assert.notEqual(p.inputFingerprint(root,[':assemble'],[],env),first);
 mkdirSync(join(root,'buildSrc'));writeFileSync(join(root,'buildSrc','Convention.kt'),'// new convention');
 assert.notEqual(p.inputFingerprint(root,[':assemble'],[],{...env,ORG_GRADLE_PROJECT_token:'secret-one'}),first);
});
test('uninstall history and local cache scripts do not enter the active build fingerprint',t=>{
 const root=fixture(t),entries=[':assemble'];
 const first=p.inputFingerprint(root,entries);
 for(const directory of ['.automation-plugin/uninstalls/old/gradle','.gradle/init.d','.opencode/examples','node_modules/sample']){
  mkdirSync(join(root,directory),{recursive:true});
  writeFileSync(join(root,directory,'build.gradle'),'throw new Error("historical or generated input")\n');
 }
 assert.equal(p.inputFingerprint(root,entries),first);
 assert.equal(p.analyze(root,entries).result.ok,true);
});
test('nested build fingerprint includes sibling included-build logic',t=>{
 const root=fixture(t),nested=join(root,'nested'),sibling=join(root,'business');
 mkdirSync(nested);mkdirSync(sibling);
 writeFileSync(join(nested,'settings.gradle'),'rootProject.name="nested"\n');
 writeFileSync(join(nested,'build.gradle'),'// nested\n');
 writeFileSync(join(sibling,'settings.gradle'),'rootProject.name="business"\n');
 writeFileSync(join(sibling,'build.gradle'),'// original\n');
 const before=p.inputFingerprint(nested,[':test']);
 writeFileSync(join(sibling,'build.gradle'),'// changed\n');
 assert.notEqual(p.inputFingerprint(nested,[':test']),before);
});
test('composite graph keeps same local task names and cross-build edges separate',t=>{
 const root=fixture(t),child=join(root,'business');
 mkdirSync(child);writeFileSync(join(child,'settings.gradle'),'rootProject.name="business"\n');
 const node=(task,dependencies,dependencyRefs)=>({task,type:'org.gradle.api.DefaultTask',test:true,delete:false,
  deleteTargets:[],unknown:[],dependencies,finalizers:[],dependencyRefs,finalizerRefs:[]});
 const childGraph={version:2,root:child,includes:[],nodes:[node(':test',[],[])]};
 const mainGraph={version:2,root,includes:[{name:'business',root:child}],nodes:[
  node(':test',[],[]),node(':app:test',[':test'],[{root:child,task:':test'}]),
  {...node(':app:compileJava',[':test'],[{root:child,task:':test'}]),test:false}]};
 const wrapper=`#!/usr/bin/env node\nfor(const graph of ${JSON.stringify([childGraph,mainGraph])}) console.log('ORCHESTRATOR_BUILD_GRAPH='+JSON.stringify(graph));\n`;
 writeFileSync(join(root,'gradlew'),wrapper);
 const report=p.analyze(root,[':app:test']);
 assert.equal(report.result.ok,true,report.result.error);
 assert.deepEqual(report.nodes.map(n=>n.task),[':app:compileJava',':app:test',':business:test',':test']);
 assert.deepEqual(report.nodes.find(n=>n.task===':app:test').dependencies,[':business:test']);
 assert.deepEqual(report.nodes.find(n=>n.task===':business:test').buildId,':business');
 const policy=p.suggest(report,{source:'fixture'});
 assert.equal(policy.version,2);
 assert.equal(policy.rules.length,4);
 assert.equal(p.materialDifferences(report,policy).status,'withinReviewedScope');
 const mistakenBuild=structuredClone(report);
 mistakenBuild.nodes.find(node=>node.task===':app:compileJava').buildId=':other-build';
 assert(p.materialDifferences(mistakenBuild,policy).differences.some(item=>
   item.code==='TASK_OUTSIDE_POLICY'&&item.task===':app:compileJava'));
 assert.deepEqual(policy.rules.filter(rule=>rule.task===':app:compileJava').map(rule=>({task:rule.task,buildId:rule.buildId,buildRoot:rule.buildRoot,
  dependencies:rule.dependencies,dependencyRefs:rule.dependencyRefs})),[{
    task:':app:compileJava',buildId:':',buildRoot:'.',dependencies:[':business:test'],
    dependencyRefs:[{buildRoot:'business',task:':test'}]}]);
 const buildReport=p.analyze(root,[':app:compileJava']);
 assert.equal(buildReport.result.ok,true,buildReport.result.error);
 const buildPolicy=p.suggest(buildReport,{stage:'build',source:'fixture'});
 policy.rules.push(...buildPolicy.rules);
 mkdirSync(join(root,'automation'));writeFileSync(join(root,'automation/build-task-policy.json'),JSON.stringify(policy));
 const c={schemaVersion:9,buildPolicy:{version:1,buildTaskAllowlistEnabled:true,
  policySha256:p.digest(policy),rules:p.closureSnapshots(policy)}};
 assert.equal(p.runtimeRules(c,root,root,[':app:test'],'focused').length,4);
 assert.equal(p.runtimeRules(c,root,root,[':app:compileJava'],'build').length,4);
 assert.throws(()=>p.runtimeRules(c,root,root,[':app:test'],'build'),/No authorized/);
 const forged=structuredClone(mainGraph);forged.nodes[1].dependencyRefs[0].root=tmpdir();
 writeFileSync(join(root,'gradlew'),`#!/usr/bin/env node\nfor(const graph of ${JSON.stringify([childGraph,forged])}) console.log('ORCHESTRATOR_BUILD_GRAPH='+JSON.stringify(graph));\n`);
 assert.equal(p.analyze(root,[':app:test']).result.ok,false);
});
