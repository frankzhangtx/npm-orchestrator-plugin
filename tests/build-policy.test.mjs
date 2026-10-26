import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtempSync,realpathSync,mkdirSync,writeFileSync,readFileSync,rmSync,symlinkSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
const require=createRequire(import.meta.url);
const p=require('../templates/automation/verification/build-policy.cjs');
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
test('fingerprints include untracked build logic and environment without exposing secrets',t=>{
 const root=fixture(t),env={...process.env,ORG_GRADLE_PROJECT_token:'secret-one'};
 const first=p.inputFingerprint(root,[':assemble'],[],env);
 env.ORG_GRADLE_PROJECT_token='secret-two';assert.notEqual(p.inputFingerprint(root,[':assemble'],[],env),first);
 mkdirSync(join(root,'buildSrc'));writeFileSync(join(root,'buildSrc','Convention.kt'),'// new convention');
 assert.notEqual(p.inputFingerprint(root,[':assemble'],[],{...env,ORG_GRADLE_PROJECT_token:'secret-one'}),first);
});
