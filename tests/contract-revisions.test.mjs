import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRevisionAdaptationKind,preauthorizedRevision} from '../dist/queue/revisions.js';

function fixture() {
 const contract={schemaVersion:9,id:'TASK-PARENT',title:'Behavior',planPath:'docs/plans/TASK-PARENT.md',
  revisionPolicy:{version:1,maxCompatibilityRevisions:2,maxSupplementalRevisions:1,autoWithinScope:true},
  allowedPaths:['app/src/main/**','app/src/test/**'],acceptanceCriteria:['Preserve behavior'],
  buildPolicy:{version:1,buildTaskAllowlistEnabled:false,policySha256:null,rules:[]},
  verification:{cases:[{id:'original'}],maxPreparationFixes:2}};
 const parent={contract,targetBranch:'main',workspaceStrategy:'isolatedWorktree',commitPolicy:'autoCommit'};
 const input={contract:structuredClone(contract),targetBranch:'main',revision:{kind:'supplemental'}};
 input.contract.id='TASK-SUCCESSOR';input.contract.planPath='docs/plans/TASK-SUCCESSOR.md';
 input.contract.verification.cases.push({id:'additional'});
 return {parent,input};
}
test('supplemental preauthorization is restricted to unchanged policy and scope',()=>{
 const {parent,input}=fixture();assert.equal(preauthorizedRevision(parent,input),true);
 for(const mutate of [
  x=>x.contract.allowedPaths.push('other/**'),
  x=>x.contract.acceptanceCriteria.push('New product requirement'),
  x=>x.contract.buildPolicy.buildTaskAllowlistEnabled=true,
  x=>x.contract.verification.maxPreparationFixes++,
  x=>x.contract.revisionPolicy.maxSupplementalRevisions++,
  x=>x.revision.kind='compatibility',
  x=>x.targetBranch='other',
  x=>x.commitPolicy='humanApproval',
  x=>x.workspaceStrategy='inPlaceExclusive'
 ]) {
  const changed=structuredClone(input);mutate(changed);
  assert.equal(preauthorizedRevision(parent,changed),false);
 }
 parent.state='BLOCKED';
 assert.equal(preauthorizedRevision(parent,input),false);
 delete parent.state;
 parent.revision={supplementalUsed:1};assert.equal(preauthorizedRevision(parent,input),false);
 delete parent.revision;delete parent.contract.revisionPolicy;
 assert.equal(preauthorizedRevision(parent,input),false);
});
test('a V10 revision cannot reclassify a failed behavior or change verification identity',()=>{
 const parent={schemaVersion:10,adaptation:{taskKind:'behavior-change',verificationKind:'jvm',
  projectPolicy:{projectIdentity:'git:original'}}};
 const next=structuredClone(parent);
 assert.doesNotThrow(()=>assertRevisionAdaptationKind(parent,next));
 for(const mutate of [
  value=>{value.adaptation.taskKind='preservation';},
  value=>{value.adaptation.verificationKind='device';},
  value=>{value.adaptation.projectPolicy.projectIdentity='git:other';},
  value=>{value.schemaVersion=9;delete value.adaptation;}
 ]) {
  const changed=structuredClone(next);mutate(changed);
  assert.throws(()=>assertRevisionAdaptationKind(parent,changed),/cannot change the approved task kind/);
 }
});
test('V10 supplemental preauthorization permits only the recomputed plan digest',()=>{
 const {parent,input}=fixture();
 parent.contract.schemaVersion=10;
 parent.contract.adaptation={taskKind:'behavior-change',verificationKind:'jvm',
  verificationPlanSha256:'a'.repeat(64),commandsSha256:'b'.repeat(64)};
 input.contract.schemaVersion=10;
 input.contract.adaptation={...parent.contract.adaptation,verificationPlanSha256:'c'.repeat(64)};
 assert.equal(preauthorizedRevision(parent,input),true);
 for(const field of ['taskKind','verificationKind','commandsSha256']) {
  const changed=structuredClone(input);
  changed.contract.adaptation[field]=field==='taskKind'?'preservation':'changed';
  assert.equal(preauthorizedRevision(parent,changed),false);
 }
});
