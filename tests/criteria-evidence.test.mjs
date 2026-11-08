import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';

const require=createRequire(import.meta.url);
const {acceptanceEvidence}=require('../templates/automation/verification/criteria-evidence.cjs');

test('V10 acceptance binds each product criterion to passed behavior or Review compilation',()=>{
  const contract={schemaVersion:10,acceptanceCriteria:['Behavior works','Debug artifact compiles'],
    verification:{cases:[{id:'CASE-1',criterion:1}],criteriaEvidence:[
      {criterion:2,kind:'build',obligation:'compile',references:[':app:assembleDebug']}]}};
  const green={valid:true,cases:[{id:'CASE-1',classification:'behavior',valid:true,actual:{result:'SUCCESS'}}]};
  const review={state:'PASSED',plan:{tasks:{assembleTasks:[':app:assembleDebug']}},
    checkpoints:{assemble:{attempt:1}},attempts:[{part:'focused',state:'PASSED',exitCode:0},
      {part:'assemble',state:'PASSED',exitCode:0}]};
  assert.deepEqual(acceptanceEvidence(contract,green,review),[
    {criterion:1,requirement:'Behavior works',obligations:[{kind:'behavior',references:['CASE-1'],phase:'GREEN'}]},
    {criterion:2,requirement:'Debug artifact compiles',obligations:[{kind:'compile',references:[':app:assembleDebug'],phase:'REVIEW'}]}
  ]);
  assert.throws(()=>acceptanceEvidence(contract,green,{...review,checkpoints:{}}),/lacks executed Review compile evidence/);
  assert.throws(()=>acceptanceEvidence(contract,green,{...review,plan:{tasks:{assembleTasks:[]}}}),/lacks executed Review compile evidence/);
  assert.throws(()=>acceptanceEvidence(contract,green,{...review,attempts:[review.attempts[0],{...review.attempts[1],state:'FAILED'}]}),/lacks executed Review compile evidence/);
  assert.throws(()=>acceptanceEvidence(contract,{...green,cases:[]},review),/lacks a passing GREEN behavior case/);
  assert.throws(()=>acceptanceEvidence(contract,{...green,cases:[{...green.cases[0],actual:{result:'SKIPPED'}}]},review),/lacks a passing GREEN behavior case/);
  assert.throws(()=>acceptanceEvidence(contract,green,{...review,state:'FAILED'}),/requires valid GREEN inventory/);
  assert.equal(acceptanceEvidence({...contract,schemaVersion:9},green,review),null);
});
