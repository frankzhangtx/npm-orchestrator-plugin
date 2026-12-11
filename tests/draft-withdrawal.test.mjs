import assert from 'node:assert/strict';
import { readFileSync, existsSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { fixture, draft, enqueue, command } from './queue-fixture.mjs';
import { TaskQueue } from '../dist/queue/queue.js';
import { compactTaskDetails, readTaskEvidence } from '../dist/queue/presentation.js';
import { createQueueTools } from '../dist/queue/tools.js';
import { runProjectInitialization, verifyInstallationIntegrity } from '../dist/index.js';
import { runtimeOutput } from './runtime-fixture.mjs';
import { ApprovalLedger } from '../dist/queue/approvals.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const context = f => ({directory:f.root, worktree:f.root, agent:'scheduled-planner',
  sessionID:'withdraw-session', messageID:'withdraw-message', abort:new AbortController().signal});

test('withdrawal preserves the sealed draft, audit history and unrelated queue state across restart', () => {
  const f = fixture();
  try {
    const completed = enqueue(f, 'TASK-HISTORY');
    f.queue.storage.transaction(d => { d.items[0].state = 'COMPLETED'; });
    const selected = draft(f, 'TASK-WITHDRAW'), other = draft(f, 'TASK-OTHER');
    f.queue.control('pause');
    const before = f.queue.storage.read(), head = command(f.root, ['rev-parse','HEAD']);
    const result = f.queue.withdrawDraft(selected.key, selected.digest, '用户撤回本次规划');
    const after = f.queue.storage.read();
    assert.deepEqual(result.draft, selected);
    assert.equal(result.reason, '用户撤回本次规划');
    assert(Number.isFinite(Date.parse(result.withdrawnAt)));
    assert.deepEqual(after.drafts, before.drafts.filter(d => d.key !== selected.key));
    const {drafts:a, withdrawnDrafts:b, ...restAfter} = after;
    const {drafts:c, ...restBefore} = before;
    assert.deepEqual(restAfter, restBefore);
    assert.equal(after.items[0].key, completed.key);
    assert(after.drafts.some(d => d.key === other.key));
    const restarted = new TaskQueue(f.root);
    const details = restarted.details(selected.key);
    assert.equal(details.state, 'WITHDRAWN');
    assert.deepEqual(details.contract, selected.contract);
    assert.equal(details.plan, selected.plan);
    assert.equal(details.authorization.revoked, true);
    const summary = compactTaskDetails(details);
    assert.deepEqual(summary.withdrawal, {withdrawnAt:result.withdrawnAt, reason:result.reason});
    for (const name of ['contract','plan']) {
      const page = readTaskEvidence(details, name, summary.evidence[name].sha256);
      assert.equal(page.content, name === 'plan' ? selected.plan : JSON.stringify(selected.contract));
    }
    const sealedQueue = readFileSync(f.queue.storage.path, 'utf8');
    assert.deepEqual(restarted.withdrawDraft(selected.key, selected.digest, '再次撤回'), result);
    assert.equal(readFileSync(f.queue.storage.path, 'utf8'), sealedQueue);
    assert.equal(command(f.root,['rev-parse','HEAD']), head);
    assert.equal(command(f.root,['status','--porcelain']), '');
    assert(!existsSync(join(f.queue.storage.runtime,'locks/service.lock')));
    assert(!existsSync(join(f.queue.storage.runtime,'wake.json')));
  } finally { f.cleanup(); }
});

test('withdrawn drafts reject old approvals and reviews, while new versions retain unique keys', () => {
  const f = fixture();
  try {
    const selected = draft(f, 'TASK-VERSION');
    const ledger = new ApprovalLedger(), ctx = context(f);
    const question = ledger.prepare(ctx.sessionID,'enqueue',`${selected.key}:${selected.digest}`,'合同确认','Approve?',f.queue.approvalText(selected));
    const hook = {tool:'question', sessionID:ctx.sessionID, callID:'old-approval'};
    ledger.before(hook,{args:question});ledger.after(hook,{metadata:{answers:[[f.queue.approvalText(selected)]]}});
    const proof = ledger.consume(ctx,'enqueue',`${selected.key}:${selected.digest}`);
    f.queue.withdrawDraft(selected.key, selected.digest, 'Cancel planning');
    assert.throws(() => f.queue.enqueue(selected.key, selected.digest, f.queue.approvalText(selected), proof), /withdrawn/i);
    assert.throws(() => f.queue.draftForReview(selected.key, selected.digest), /withdrawn/i);
    assert.throws(() => f.queue.reviewDraft(selected), /withdrawn/i);
    const next = draft(f, 'TASK-VERSION');
    assert.equal(next.key, 'TASK-VERSION@2');
    assert.equal(f.queue.details(selected.key).state, 'WITHDRAWN');
    assert.equal(f.queue.details(next.key).state, 'DRAFT');
    assert.equal(f.queue.storage.read().items.length,0);
  } finally { f.cleanup(); }
});

test('withdrawal requires an exact key, matching digest and bounded reason without changing state on rejection', () => {
  const f=fixture();
  try {
    const selected=draft(f,'TASK-EXACT');
    const before=readFileSync(f.queue.storage.path,'utf8');
    for (const args of [[selected.taskId,selected.digest,'reason'],[selected.key,'0'.repeat(64),'reason'],
      ['TASK-MISSING@1',selected.digest,'reason'],[selected.key,selected.digest,'   '],
      [selected.key,selected.digest,'中'.repeat(1000)]]) {
      assert.throws(() => f.queue.withdrawDraft(...args));
      assert.equal(readFileSync(f.queue.storage.path,'utf8'),before);
    }
    f.queue.storage.transaction(d => { d.drafts[0].plan += 'tampered'; });
    const changed=readFileSync(f.queue.storage.path,'utf8');
    assert.throws(() => f.queue.withdrawDraft(selected.key,selected.digest,'reason'),/changed/i);
    assert.equal(readFileSync(f.queue.storage.path,'utf8'),changed);
  } finally {f.cleanup();}
});

test('queued, started and completed tasks cannot be withdrawn as drafts', () => {
  for (const state of ['QUEUED','CODING','COMPLETED','CANCELLED']) {
    const f=fixture();
    try {
      const item=enqueue(f,'TASK-QUEUED');
      f.queue.storage.transaction(d => {d.items[0].state=state;});
      const before=readFileSync(f.queue.storage.path,'utf8');
      assert.throws(() => f.queue.withdrawDraft(item.key,item.digest,'reason'),/already.*enqueued|cancel.*abort/i);
      assert.equal(readFileSync(f.queue.storage.path,'utf8'),before);
    } finally {f.cleanup();}
  }
});

test('CLI withdrawal returns a bounded receipt and never starts or wakes the scheduler', () => {
  const f=fixture();
  try {
    const selected=draft(f,'TASK-CLI');f.queue.control('pause');
    const result=spawnSync(process.execPath,[cli,'queue','withdraw-draft',f.root,selected.key,selected.digest,'用户撤回草稿'],{encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);
    const receipt=JSON.parse(result.stdout);
    assert.equal(receipt.key,selected.key);assert.equal(receipt.state,'WITHDRAWN');
    assert.equal(receipt.digest,selected.digest);assert.equal(receipt.pushed,false);
    assert(Buffer.byteLength(result.stdout)<16384);
    assert.equal(f.queue.storage.read().paused,true);
    assert(!existsSync(join(f.queue.storage.runtime,'locks/service.lock')));
    assert(!existsSync(join(f.queue.storage.runtime,'wake.json')));
    const bad=spawnSync(process.execPath,[cli,'queue','withdraw-draft',f.root,selected.key],{encoding:'utf8'});
    assert.notEqual(bad.status,0);assert.match(bad.stderr,/key.*digest.*reason/i);
  } finally {f.cleanup();}
});

test('withdrawal preserves an unrelated active run and cannot retire delegated or orphaned execution history', () => {
  const f=fixture(), other=fixture();
  try {
    const selected=draft(f,'TASK-SCOPED');enqueue(f,'TASK-RUNNING');f.queue.reserve();
    const before=f.queue.storage.read();
    f.queue.withdrawDraft(selected.key,selected.digest,'Withdraw only this draft');
    const after=f.queue.storage.read();
    for (const field of ['items','active','runs','paused','fault','notifications']) assert.deepEqual(after[field],before[field],field);
    const bound=draft(other,'TASK-DELEGATED');
    other.queue.storage.transaction(d => {d.delegations=[{draft:{key:bound.key,digest:bound.digest}}];});
    assert.throws(() => other.queue.withdrawDraft(bound.key,bound.digest,'reason'),/trusted driver/);
    const orphan=draft(other,'TASK-ORPHAN');
    other.queue.storage.transaction(d => {d.runs.push({key:orphan.key});});
    assert.throws(() => other.queue.withdrawDraft(orphan.key,orphan.digest,'reason'),/execution history/);
    const foreign=draft(f,'TASK-FOREIGN');
    other.queue.storage.transaction(d => {d.drafts.push(foreign);});
    assert.throws(() => other.queue.withdrawDraft(foreign.key,foreign.digest,'reason'),/another repository/);
  } finally { f.cleanup();other.cleanup(); }
});

test('withdrawal races atomically with enqueue and never leaves a runnable archived draft', async () => {
  const module = new URL('../dist/queue/queue.js',import.meta.url).href;
  const script = `import {existsSync} from 'node:fs';import {TaskQueue} from ${JSON.stringify(module)};
const [root,action,key,digest,approval,gate]=process.argv.slice(1);
while(!existsSync(gate)) await new Promise(resolve=>setTimeout(resolve,5));
try {const q=new TaskQueue(root);action==='withdraw'?q.withdrawDraft(key,digest,'Concurrent withdrawal'):q.enqueue(key,digest,approval);console.log(JSON.stringify({ok:true,action}));}
catch(error){console.log(JSON.stringify({ok:false,action,error:String(error)}));}`;
  for (let attempt=0;attempt<2;attempt++) {
    const f=fixture();
    try {
      const selected=draft(f,'TASK-RACE'),gate=join(f.base,'race-gate');
      const launch=action=>new Promise((resolve,reject)=>{
        const child=spawn(process.execPath,['--input-type=module','-e',script,f.root,action,selected.key,selected.digest,f.queue.approvalText(selected),gate]);
        let out='',err='';child.stdout.on('data',chunk=>{out+=chunk;});child.stderr.on('data',chunk=>{err+=chunk;});
        child.on('error',reject);child.on('exit',code=>{if(code!==0)reject(new Error(err));else resolve(JSON.parse(out));});
      });
      const withdrawals=launch('withdraw'),enqueues=launch('enqueue');
      writeFileSync(gate,'start');const results=await Promise.all([withdrawals,enqueues]);
      assert.equal(results.filter(r=>r.ok).length,1,JSON.stringify(results));
      const d=f.queue.storage.read(),archived=d.withdrawnDrafts?.length??0;
      assert.equal(d.items.length+archived,1);
      if (archived) {
        assert.equal(d.drafts.length,0);
        assert.throws(()=>f.queue.enqueue(selected.key,selected.digest,f.queue.approvalText(selected)),/withdrawn/);
      } else assert.throws(()=>f.queue.withdrawDraft(selected.key,selected.digest,'reason'),/enqueued/);
    } finally {f.cleanup();}
  }
});

test('withdrawn history remains readable after deleting the former target branch', () => {
  const f=fixture();
  try {
    const selected=draft(f,'TASK-OLD-BRANCH');f.queue.withdrawDraft(selected.key,selected.digest,'Withdraw');
    command(f.root,['checkout','-qb','replacement']);command(f.root,['branch','-d',selected.targetBranch]);
    const details=f.queue.details(selected.key);assert.equal(details.state,'WITHDRAWN');assert.equal(details.currentTargetHead,null);
    assert.equal(details.plan,selected.plan);
  } finally {f.cleanup();}
});

test('withdrawal remains possible after planning drift and preserves user working changes', () => {
  const f=fixture();
  try {
    const selected=draft(f,'TASK-STALE');
    command(f.root,['commit','--allow-empty','-qm','Later baseline']);
    writeFileSync(join(f.root,'user-notes.txt'),'keep this file\n');
    const head=command(f.root,['rev-parse','HEAD']),status=command(f.root,['status','--porcelain']);
    f.queue.withdrawDraft(selected.key,selected.digest,'Withdraw stale planning');
    assert.equal(command(f.root,['rev-parse','HEAD']),head);
    assert.equal(command(f.root,['status','--porcelain']),status);
    assert.equal(readFileSync(join(f.root,'user-notes.txt'),'utf8'),'keep this file\n');
  } finally {f.cleanup();}
});

// Official installer with deterministic diagnostic outputs. Business execution
// is never invoked; this verifies the real Planner mutation installation gate.
function installedFixture() {
  const f=fixture({inventoryMode:true});
  try {
    for(const path of ['.opencode','automation','scripts','docs']) rmSync(join(f.root,path),{recursive:true,force:true});
    writeFileSync(join(f.root,'app/build.gradle.kts'),'plugins { id("com.android.application") }\nandroid { namespace = "example.queue"\n defaultConfig { applicationId = "example.queue" } }\n');
    mkdirSync(join(f.root,'gradle/wrapper'),{recursive:true});
    writeFileSync(join(f.root,'gradle/wrapper/gradle-wrapper.properties'),'distributionUrl=fixture\n');
    mkdirSync(join(f.base,'platforms'));mkdirSync(join(f.base,'build-tools'));
    const result=stdout=>({status:0,stdout,stderr:'',error:null});
    const runner=(exe,args)=>{
      if(exe==='opencode'&&args[0]==='--version') return result('1.15.13\n');
      if(exe.endsWith('run-tests.sh')) return result('ok 46 - fixture\n1..46\n');
      if(exe.endsWith('shadow-run.sh')) return result('{"mutationPerformed":false}\n');
      if(args.length===1&&['--version','-version'].includes(args[0])) return result('fixture version\n');
      if(exe.endsWith('gradlew')&&args[0]==='help') return result(args.some(a=>a.endsWith('runtime.init.gradle'))?runtimeOutput:
        [':app:assembleDebug',':app:connectedDebugAndroidTest',':app:lint',':app:testDebugUnitTest'].map(t=>'OPENCODE_ANDROID_ORCHESTRATOR_TASK='+t).join('\n')+'\n');
      return {status:1,stdout:'',stderr:'Unexpected fixture command '+exe+' '+args.join(' '),error:null};
    };
    runProjectInitialization(f.root,{androidSdkDirectory:f.base,processRunner:runner});
    writeFileSync(join(f.root,'automation/automation-commit-prefix'),'撤回接口测试\n');
    command(f.root,['add','-A']);command(f.root,['commit','-qm','Install current plugin fixture']);
    assert.equal(verifyInstallationIntegrity(f.root).ok,true);
    return f;
  } catch(error) {f.cleanup();throw error;}
}

test('installed Planner tool withdraws without approval or service changes and preserves readable history', async () => {
  const f=installedFixture();
  try {
    const selected=draft(f,'TASK-TOOL',{verificationFallbackReason:'Legacy fixture isolates the draft withdrawal lifecycle without adaptive execution.'});
    const ledger=new ApprovalLedger(),ctx=context(f),tools=createQueueTools(f.root,ledger);
    const receipt=JSON.parse(await tools.android_orchestrator_intake.execute({action:'withdrawDraft',
      key:selected.key,digest:selected.digest,reason:'用户明确要求撤回'},ctx));
    assert.equal(receipt.state,'WITHDRAWN');assert.equal(receipt.authorization.revoked,true);
    assert.equal(receipt.question,undefined);assert.equal(receipt.withdrawal.reason,'用户明确要求撤回');
    assert.throws(()=>ledger.peek(ctx,'enqueue',`${selected.key}:${selected.digest}`),/fresh, matching/);
    const overview=JSON.parse(await tools.android_orchestrator_queue.execute({action:'status'},ctx));
    assert.equal(overview.drafts.length,0);assert.equal(overview.withdrawnDraftCount,1);
    assert.equal(overview.withdrawnDrafts[0].key,selected.key);
    assert.equal(overview.withdrawnDraftsTruncated,false);
    const page=JSON.parse(await tools.android_orchestrator_queue.execute({action:'readEvidence',key:selected.key,
      name:'plan',evidenceSha256:receipt.evidence.plan.sha256},ctx));
    assert.equal(page.content,selected.plan);
    await assert.rejects(()=>tools.android_orchestrator_intake.execute({action:'reviewDraft',key:selected.key,digest:selected.digest},ctx),/withdrawn/);
    assert(!existsSync(join(f.queue.storage.runtime,'locks/service.lock')));
    assert(!existsSync(join(f.queue.storage.runtime,'wake.json')));
    assert.equal(verifyInstallationIntegrity(f.root).ok,true);
  } finally {f.cleanup();}
});

test('Planner withdrawal retains installation and agent guards', async () => {
  const f=fixture();
  try {
    const selected=draft(f,'TASK-GUARD'),tool=createQueueTools(f.root).android_orchestrator_intake;
    const args={action:'withdrawDraft',key:selected.key,digest:selected.digest,reason:'Withdraw'};
    await assert.rejects(()=>tool.execute(args,context(f)),/intact installation/);
    await assert.rejects(()=>tool.execute(args,{...context(f),agent:'scheduled-coder'}),/interactive Planner/);
    assert(f.queue.storage.read().drafts.some(d=>d.key===selected.key));
  } finally {f.cleanup();}
});

test('conflicting history and failed publication never silently discard a draft', () => {
  const f=fixture();
  try {
    const selected=draft(f,'TASK-ATOMIC');
    const transaction=f.queue.storage.transaction.bind(f.queue.storage);
    f.queue.storage.transaction=action=>{const doc=f.queue.storage.read();action(doc);throw new Error('Injected publication failure');};
    const before=readFileSync(f.queue.storage.path,'utf8');
    assert.throws(()=>f.queue.withdrawDraft(selected.key,selected.digest,'reason'),/publication failure/);
    assert.equal(readFileSync(f.queue.storage.path,'utf8'),before);
    f.queue.storage.transaction=transaction;
    f.queue.withdrawDraft(selected.key,selected.digest,'reason');
    f.queue.storage.transaction(d=>{d.drafts.push(selected);});
    const conflicting=readFileSync(f.queue.storage.path,'utf8');
    assert.throws(()=>f.queue.withdrawDraft(selected.key,selected.digest,'reason'),/Conflicting draft history/);
    assert.equal(readFileSync(f.queue.storage.path,'utf8'),conflicting);
  } finally {f.cleanup();}
});
