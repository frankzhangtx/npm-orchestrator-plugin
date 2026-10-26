import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fixture,taskContract,command} from './queue-fixture.mjs';
import {assertAuthorized} from '../dist/queue/queue.js';
import {matchesManifestModuloVerificationPolicy} from '../dist/config/verification-policy.js';
const require=createRequire(import.meta.url);
const {buildMode,configuredBuildMode}=require('../templates/automation/verification/contract-protocol.cjs');
const compatible=()=>({version:1,buildTaskAllowlistEnabled:false,policySha256:null,rules:[]});
test('V9 requires explicit policy and historical contracts cannot acquire new authority',()=>{
 assert.equal(configuredBuildMode({}),false);
 assert.equal(configuredBuildMode({buildTaskAllowlistEnabled:true}),true);
 assert.throws(()=>configuredBuildMode({buildTaskAllowlistEnabled:'false'}));
 for(const schemaVersion of [4,5,6,7,8]) {
  assert.equal(buildMode({schemaVersion}),'legacyStrict');
  assert.throws(()=>buildMode({schemaVersion,buildPolicy:compatible()}),/V9/);
 }
 assert.throws(()=>buildMode({schemaVersion:9}),/explicit/);
 const c={schemaVersion:9,buildPolicy:compatible()};
 assert.equal(buildMode(c),'compatible');
 c.buildPolicy.buildTaskAllowlistEnabled=true;
 assert.throws(()=>buildMode(c),/digest/);
 c.buildPolicy.policySha256='a'.repeat(64);c.buildPolicy.rules=[{stage:'focused',entryTasks:[':app:test'],sha256:'b'.repeat(64)}];assert.equal(buildMode(c),'allowlist');
 c.buildPolicy.buildTaskAllowlistEnabled=false;assert.throws(()=>buildMode(c),/Compatibility/);
});
test('managed configuration accepts only operator switch changes, never protected content edits',()=>{
 const config=JSON.parse(readFileSync(new URL('../templates/automation/config.json',import.meta.url)));
 assert.equal(config.buildTaskAllowlistEnabled,false);
 for(const old of [undefined,false,true]) {
  const original={...config};delete original.buildTaskAllowlistEnabled;
  if(old!==undefined)original.buildTaskAllowlistEnabled=old;
  const bytes=Buffer.from(JSON.stringify(original,null,2)+'\n');
  const expected={size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
  for(const next of [false,true]) {
   const value={...original,buildTaskAllowlistEnabled:next};
   const encode=()=>Buffer.from(JSON.stringify(value,null,2)+'\n');
   assert(matchesManifestModuloVerificationPolicy(encode(),expected));
   value.pushAfterAcceptance=true;assert(!matchesManifestModuloVerificationPolicy(encode(),expected));
  }
 }
});
test('V9 draft approval binds build mode; editing an approved policy invalidates authorization',()=>{
 const f=fixture({inventoryMode:true});
 try {
  const module={gradlePath:':app',directory:'app',buildFile:'app/build.gradle.kts',type:'application',namespace:'example.queue',applicationId:'example.queue',dependencies:[],sources:[{name:'main',kind:'production',paths:['app/src/main/**']},{name:'test',kind:'test',paths:['app/src/test/**','app/src/androidTest/**']}],tasks:[{path:':app:testDebugUnitTest',kind:'unit',variant:'Debug'},{path:':app:assembleDebug',kind:'assemble',variant:'Debug'}]};
  f.config.androidProject.capabilities={version:1,buildRoot:'.',modules:[module]};
  f.config.gradleVerification={fullUnitTestTasks:[':app:testDebugUnitTest'],focusedTestTasks:[':app:testDebugUnitTest'],assembleTasks:[':app:assembleDebug'],lintTasks:[],deviceTestTasks:[]};
  f.config.lintEnabled=false;
  writeFileSync(join(f.root,'automation/config.json'),JSON.stringify(f.config,null,2)+'\n');command(f.root,['add','automation/config.json']);command(f.root,['commit','-qm','Record capability baseline']);
  const retry={version:1,maxEnvironmentRetries:1,maxElapsedMs:600000,initialDelayMs:1000,maxDelayMs:1000,maxSameFailureRetries:1};
  const c={...taskContract(f,'TASK-POLICY'),schemaVersion:9,buildPolicy:compatible(),
   recovery:{...retry,scope:'baseline',maxManualRetries:1},stageRecovery:retry,
   execution:{version:1,maxRunMs:600000,maxStageMs:300000,terminationGraceMs:1000}};
  c.verification.scope={version:3,mode:'bounded',maxManualRetries:1,regressionTests:[],tasks:{assembleTasks:[],lintTasks:[],deviceTestTasks:[]}};
  const unbounded=structuredClone(c);delete unbounded.verification.scope;
  assert.throws(()=>f.queue.draft({contract:unbounded,plan:'# A policy cannot bypass bounded execution guards\n',...f.queue.snapshot()}),/bounded verification scope/);
  const draft=f.queue.draft({contract:c,plan:'# Preserve product behavior with explicit verification\n',...f.queue.snapshot()});
  assert.match(f.queue.approvalText(draft),/放行所选入口/);
  const item=f.queue.enqueue(draft.key,draft.digest,f.queue.approvalText(draft));assertAuthorized(item);
  item.contract.buildPolicy.buildTaskAllowlistEnabled=true;
  assert.throws(()=>assertAuthorized(item),/approval/);
 }finally{f.cleanup();}
});
