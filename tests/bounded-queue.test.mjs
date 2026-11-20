import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, taskContract, command, run } from './queue-fixture.mjs';
import { refreshProjectProfile } from '../dist/adaptation/profile-store.js';

const id = 'TASK-BOUNDED-QUEUE';
const testClass = 'BoundedQueueTest';
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const rows = file => readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
const evidence = f => join(f.queue.storage.runtime, 'evidence', id);
function setup({ retry = false, compatibilityFailure = false, supplemental = false } = {}) {
  const f = fixture({ inventoryMode: true, workspaceStrategy: 'isolatedWorktree', commitPolicy: 'autoCommit',
    ...(supplemental ? {reviewChanges:1,maxReviewCycles:0} : {}),
    lintEnabled: retry, stageFaults: compatibilityFailure ? [{phase:'red',part:'inventory',failures:1,message:'BUILD_POLICY_MISMATCH: :app:removeMaps'}] : retry ? [{ phase: 'integration', part: 'lint', failures: 1,
      message: "Could not GET 'https://repo.example.org/lint.jar'\nRemote host terminated the handshake" }] : [] });
  const modules = ['app', 'other'].map(name => ({ gradlePath: `:${name}`, directory: name, buildFile: `${name}/build.gradle.kts`,
    type: 'application', namespace: `example.${name}`, applicationId: `example.${name}`, dependencies: [],
    sources: ['main', 'test', 'androidTest'].map(source => ({ name: source, kind: source === 'main' ? 'production' : 'test', paths: [`${name}/src/${source}/**`] })),
    tasks: ['Debug', 'Release'].flatMap(variant => ['unit', 'assemble', 'lint', 'device'].map(kind => ({ kind, variant,
      path: `:${name}:${kind === 'unit' ? `test${variant}UnitTest` : kind === 'device' ? `connected${variant}AndroidTest` : kind + variant}` }))) }));
  f.config.androidProject.capabilities = { version: 1, buildRoot: '.', modules };
  f.config.androidProject.modules = modules.map(m => ({ gradlePath: m.gradlePath, directory: m.directory, buildFile: m.buildFile,
    dsl: 'kotlin', type: m.type, namespace: m.namespace, applicationId: m.applicationId }));
  for (const [key, kind] of [['productionPaths', 'production'], ['testPaths', 'test']])
    f.config.androidProject[key] = modules.flatMap(m => m.sources.filter(s => s.kind === kind).flatMap(s => s.paths));
  for (const [group, kind] of Object.entries({ fullUnitTestTasks: 'unit', focusedTestTasks: 'unit', assembleTasks: 'assemble', lintTasks: 'lint', deviceTestTasks: 'device' }))
    f.config.gradleVerification[group] = modules.flatMap(m => m.tasks.filter(t => t.kind === kind).map(t => t.path));
  writeFileSync(join(f.root, 'automation/config.json'), JSON.stringify(f.config, null, 2) + '\n');
  const oldTests = 'import org.junit.Test\nclass BoundedQueueTest { @Test fun legacy() {} }\n';
  const newTests = oldTests.replace(' }\n', ' @Test fun `approved behavior`() {} }\n');
  const testFile = `app/src/test/java/${id}Test.kt`;
  writeFileSync(join(f.root, testFile), oldTests);
  const agent = join(f.bin, 'opencode');
  writeFileSync(agent, readFileSync(agent, 'utf8').replace("'class RegressionTest {}\\n'", JSON.stringify(newTests)));
  let gradle = readFileSync(join(f.root, 'gradlew'), 'utf8');
  gradle = gradle.replace('JSON.stringify({cwd:process.cwd(),args,at:Date.now()})',
    "JSON.stringify({cwd:process.cwd(),args,at:Date.now(),head:require('node:child_process').execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),stage:process.env.AUTOMATION_STAGE_RECOVERY_PHASE??null,inventoryPhase:args.some(a=>a.startsWith('-Dorchestrator.inventoryRequest='))?JSON.parse(fs.readFileSync(args.find(a=>a.startsWith('-Dorchestrator.inventoryRequest=')).split('=').slice(1).join('='))).phase:null})");
  gradle = gradle.replace("const part=inventoryArg?'inventory':", "const part=args.includes(':app:lintDebug')?'lint':inventoryArg?'inventory':");
  // The shared fixture now chooses its production path through trialV10.
  // Keep the bounded task's fixed source path aligned in both collectors.
  gradle = gradle.replaceAll("fs.existsSync('app/src/main/java/'+(false?'TASK-TRIAL':id)+'.kt')", `fs.existsSync('app/src/main/java/${id}.kt')`);
  writeFileSync(join(f.root, 'gradlew'), gradle);
  command(f.root, ['add', 'automation/config.json', 'gradlew', testFile]); command(f.root, ['commit', '-qm', 'Prepare exact verification fixture']);
  return f;
}
function approve(f, v9 = false) {
  const retry = { version: 1, maxEnvironmentRetries: 0, maxElapsedMs: 600000,
    initialDelayMs: 1000, maxDelayMs: 1000, maxSameFailureRetries: 0 };
  const contract = { ...taskContract(f, id), schemaVersion: 8, stageRecovery: retry,
    recovery: { ...retry, scope: 'baseline', maxManualRetries: 1 },
    execution: { version: 1, maxRunMs: 300000, maxStageMs: 180000, terminationGraceMs: 1000 },
    continuity: { version: 1, isolatedAutoIntegration: true, planningRefresh: 'reject',
      planningInputs: ['app/src/main/java/Baseline.kt', `app/src/main/java/${id}.kt`, `app/src/test/java/${id}Test.kt`] } };
  contract.targetTests[0].filter = testClass;
  contract.verification.cases[0].test.className = testClass;
  contract.verification.scope = { version: 3, mode: 'bounded', maxManualRetries: 1,
    // Repeated exact targets must reuse the sealed focused evidence during
    // acceptance, while a new HEAD must still execute that focused test once.
    regressionTests: [...contract.targetTests], tasks: { assembleTasks: [':app:assembleDebug'],
      lintTasks: f.config.lintEnabled ? [':app:lintDebug'] : [], deviceTestTasks: [] } };
  if(v9) { contract.schemaVersion=9; contract.buildPolicy={version:1,buildTaskAllowlistEnabled:false,policySha256:null,rules:[]}; contract.verification.compatibility={version:1,maxAttempts:2,runtimeDiscovery:"none"}; }
  if(v9) contract.revisionPolicy={version:1,maxCompatibilityRevisions:2,maxSupplementalRevisions:1,autoWithinScope:true};
  const draft = f.queue.draft({ contract, plan: '# Implement the scoped behavior; keep exact targets and one final package build.\n', ...f.queue.snapshot() });
  return f.queue.enqueue(draft.key, draft.digest, f.queue.approvalText(draft));
}
function assertBoundedCalls(f, completedCommit, expectedLintCalls = 0) {
  const calls = rows(join(f.base, 'gradle-calls.jsonl'));
  assert.equal(calls.some(call => call.args.includes('help')), false, 'no diagnostic Gradle help processes');
  assert.equal(calls.some(call => call.args.includes('--dry-run')), false, 'no baseline discovery Gradle process');
  assert.equal(calls.some(call => call.inventoryPhase === 'baseline'), false, 'default baseline does not execute tests');
  assert.equal(calls.some(call => call.args.some(arg => arg.startsWith(':') && (arg.includes('Release') || arg.startsWith(':other:')) ||
    arg === 'clean' || arg.endsWith(':clean') || arg === '--rerun-tasks')), false, 'only explicit Debug verification tasks are requested');
  const collections = calls.filter(call => call.inventoryPhase);
  assert.deepEqual(collections.map(call => [call.stage, call.inventoryPhase]), [['red', 'red'], ['green', 'green'], ['integration', 'green']]);
  assert.equal(calls.filter(call => call.args.includes(':app:assembleDebug')).length, 1);
  assert.equal(calls.filter(call => call.args.includes(':app:lintDebug')).length, expectedLintCalls);
  assert(calls.every(call => call.args.includes('--build-cache') && !call.args.includes('--no-build-cache')));
  assert(calls.filter(call => call.stage === 'integration').every(call => call.head === completedCommit));
  assert(collections.filter(call => call.stage !== 'integration').every(call => call.head !== completedCommit));
  assert.equal(calls.filter(call => call.stage === 'review').length, 0);
  return calls;
}

test('bounded queue skips baseline runs, reuses GREEN for Review and verifies one final build at the integrated HEAD', { timeout: 360000 }, async () => {
  const f = setup(); try {
    const baselineHead = command(f.root, ['rev-parse', 'HEAD']);
    approve(f);
    const result = await run(f, { timeoutMs: 330000 });
    assert.equal(result.item.state, 'COMPLETED', result.output + result.item.waitingReason);
    const directory = evidence(f), baseline = read(join(directory, 'baseline.json'));
    assert.equal(baseline.testsExecuted, false); assert.equal(baseline.state, 'CAPTURED');
    assert.equal(baseline.outcome, null);
    const snapshot = read(join(directory, 'baseline-inventory.json'));
    assert.equal(snapshot.execution, 'NOT_RUN');
    assert.equal(existsSync(join(directory, 'baseline-discovery.json')), false);
    const green = read(join(directory, 'stage-recovery/verification-green.json'));
    const review = read(join(directory, 'stage-recovery/verification-review.json'));
    const integration = read(join(directory, 'stage-recovery/verification-integration.json'));
    assert.equal(review.reusedFrom.phase, 'green'); assert.equal(review.attempts.length, 0);
    assert.deepEqual(green.attempts.map(attempt => attempt.part), ['focused', 'inventory-check']);
    assert.equal(integration.attempts.filter(attempt => attempt.part === 'assemble').length, 1);
    assert.equal(integration.attempts.filter(attempt => attempt.part === 'focused').length, 1);
    assert.equal(integration.reusedFrom, undefined, 'commit-sensitive verification must not reuse the earlier HEAD');
    assert.equal(integration.binding.head, result.item.completedCommit);
    assert.equal(command(f.root, ['rev-parse', 'HEAD']), result.item.completedCommit);
    assert.equal(command(f.root, ['rev-parse', `${result.item.completedCommit}^`]), baselineHead);
    assertBoundedCalls(f, result.item.completedCommit);
    assert.deepEqual(rows(join(f.base, 'agent-calls.jsonl')).map(call => call.role), ['scheduled-coder', 'scheduled-reviewer']);
    assert.equal(command(f.root, ['status', '--porcelain']), '');
  } finally { f.cleanup(); }
});

test('bounded integration recovery retries only failed lint and preserves the verified test/build checkpoints', { timeout: 420000 }, async () => {
  const f = setup({ retry: true }); try {
    approve(f);
    const failed = await run(f, { timeoutMs: 300000 });
    assert.equal(failed.item.state, 'INTEGRATION_BLOCKED', failed.output + failed.item.waitingReason);
    const directory = evidence(f), before = read(join(directory, 'stage-recovery/verification-integration.json'));
    const transaction = read(join(directory, 'commit-transaction.json'));
    assert.equal(before.state, 'EXHAUSTED'); assert(before.checkpoints.assemble); assert(before.checkpoints.focused);
    f.queue.request(id, 'recover');
    const completed = await run(f, { timeoutMs: 120000 });
    assert.equal(completed.item.state, 'COMPLETED', completed.output + completed.item.waitingReason);
    assert.equal(completed.item.completedCommit, transaction.commit);
    const after = read(join(directory, 'stage-recovery/verification-integration.json'));
    assert.equal(after.manualRetriesUsed, 1);
    assert.equal(after.attempts.filter(attempt => attempt.part === 'focused').length, 1);
    assert.equal(after.attempts.filter(attempt => attempt.part === 'assemble').length, 1);
    assert.equal(after.attempts.filter(attempt => attempt.part === 'lint').length, 2);
    assert.deepEqual(after.checkpoints.assemble, before.checkpoints.assemble);
    assertBoundedCalls(f, completed.item.completedCommit, 2);
    assert.deepEqual(rows(join(f.base, 'agent-calls.jsonl')).map(call => call.role), ['scheduled-coder', 'scheduled-reviewer']);
  } finally { f.cleanup(); }
});


test('V9 resumes before RED without replacing baseline or resetting preparation and execution budgets', {timeout:360000}, async()=>{
 const f=setup({compatibilityFailure:true});try {
  approve(f,true);
  const first=await run(f,{timeoutMs:150000});
  assert.equal(first.item.state,'BLOCKED',first.output);
  const directory=evidence(f),baseline=readFileSync(join(directory,'baseline-inventory.json'),'utf8');
  const status=read(join(directory,'inventory-status.json'));
  assert.equal(status.failure.category,'compatibility',JSON.stringify(status));
  assert.equal(existsSync(join(directory,'red.json')),false);
  const deadline=first.item.executionDeadline;
  const counters=structuredClone({baselineRecovery:first.item.baselineRecovery,
    stageRecovery:first.item.stageRecovery,preRedResumptions:first.item.preRedResumptions});
  const attemptsBefore=readFileSync(join(directory,'inventory-status.json'));
  assert.throws(()=>refreshProjectProfile({targetDirectory:f.root,level:'static',environment:f.env}),
    /queue work or sealed tasks remain active/);
  const afterScan=f.queue.item(first.item.key);
  assert.equal(afterScan.key,first.item.key);
  assert.equal(afterScan.executionDeadline,deadline);
  assert.deepEqual({baselineRecovery:afterScan.baselineRecovery,stageRecovery:afterScan.stageRecovery,
    preRedResumptions:afterScan.preRedResumptions},counters);
  assert(readFileSync(join(directory,'inventory-status.json')).equals(attemptsBefore));
  // The next Coder revision changes its test source; unchanged deterministic inputs cannot retry.
  const agent=join(f.bin,'opencode');
  writeFileSync(agent,readFileSync(agent,'utf8').replace('import org.junit.Test', '// corrected compatibility input\\nimport org.junit.Test').replace('if(priorCalls.filter(call=>call.id===id&&call.role===role).length>1)', `if(priorCalls.filter(call=>call.id===id&&call.role===role).length>1 && fs.existsSync(${JSON.stringify(join(directory,'red.json'))}))`));
  f.queue.request(first.item.key,'resume',f.config.approvalPhrases.resume);
  const second=await run(f,{timeoutMs:180000});
  assert.equal(second.item.state,'COMPLETED',second.output+second.item.waitingReason);
  assert.equal(second.item.executionDeadline,deadline);
  assert.equal(readFileSync(join(directory,'baseline-inventory.json'),'utf8'),baseline);
  assert.equal(second.item.preRedResumptions.length,1);
  assert.equal(read(join(directory,'test-manifest.json')).attempt,2);
 }finally{f.cleanup();}
});

test('V9 compatibility revision archives its parent and carries immutable tests, attempts and deadline into fresh verification', {timeout:420000}, async()=>{
 const f=setup({compatibilityFailure:true});try {
  approve(f,true);
  const first=await run(f,{timeoutMs:150000});
  assert.equal(first.item.state,'BLOCKED',first.output+first.item.waitingReason);
  const original=first.item, directory=evidence(f);
  const baseline=readFileSync(join(directory,'baseline-inventory.json'),'utf8');
  const childId='TASK-BOUNDED-REVISION';
  const contract=structuredClone(original.contract);
  contract.id=childId;contract.planPath=`docs/plans/${childId}.md`;
  contract.revisionPolicy={version:1,maxCompatibilityRevisions:2,maxSupplementalRevisions:1,autoWithinScope:false};
  const input={contract,plan:'# Retain original assertions and retry the classified compatibility failure.\n',
    ...f.queue.snapshot(),revision:{parentKey:original.key,kind:'compatibility',reason:'Build policy mismatch diagnosed by the verification collector'}};
  const weakened=structuredClone(input);weakened.contract.verification.cases=[];
  assert.throws(()=>f.queue.draft(weakened));
  const {prepareRevision}=await import('../dist/queue/revisions.js');
  const active=structuredClone(f.queue.storage.read());active.active={id:'unrelated-active-run'};
  assert.throws(()=>prepareRevision(f.root,f.queue.storage.runtime,active,input,input.revision),/active run/);
  const expired=structuredClone(f.queue.storage.read());expired.items.find(item=>item.key===original.key).executionDeadline=Date.now()-1;
  assert.throws(()=>prepareRevision(f.root,f.queue.storage.runtime,expired,input,input.revision),/deadline exhausted/);
  const draft=f.queue.draft(input);
  assert.equal(draft.revision.preparationUsed,0);
  assert.equal(draft.revision.compatibilityFailures,1);
  assert.equal(draft.revision.executionDeadline,original.executionDeadline);
  assert.equal(draft.revision.preauthorized,false);
  const item=f.queue.enqueue(draft.key,draft.digest,f.queue.approvalText(draft));
  assert.equal(f.queue.enqueue(draft.key,draft.digest,f.queue.approvalText(draft)).key,item.key);
  assert.equal(f.queue.item(original.key).request.kind,'abort');
  assert.throws(()=>f.queue.request(original.key,'resume',f.config.approvalPhrases.resume),/supersedes/);
  const archived=await run(f,{timeoutMs:90000});
  assert.equal(archived.item.state,'ABORTED',archived.output);
  assert.equal(readFileSync(join(directory,'baseline-inventory.json'),'utf8'),baseline);
  assert.throws(()=>f.queue.request(original.key,'resume',f.config.approvalPhrases.resume));
  // The fixture implements the same product files under the new task identity.
  const agent=join(f.bin,'opencode');
  writeFileSync(agent,readFileSync(agent,'utf8')
    .replaceAll("'app/src/test/java/'+id+'Test.kt'",JSON.stringify(`app/src/test/java/${id}Test.kt`))
    .replaceAll("'app/src/main/java/'+id+'.kt'",JSON.stringify(`app/src/main/java/${id}.kt`)));
  const interruption=join(f.base,'revision-interrupt.mjs'),marker=join(f.base,'revision-interrupted');
  writeFileSync(interruption,`import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module';
const rename=fs.renameSync;fs.renameSync=(...args)=>{rename(...args);if(String(args[1]).endsWith('/contract-revision.json')&&!fs.existsSync(${JSON.stringify(marker)})){const record=JSON.parse(fs.readFileSync(args[1]));if(record.state==='PREPARED'){fs.writeFileSync(${JSON.stringify(marker)},record.snapshotSha256);process.kill(process.pid,'SIGKILL');}}};syncBuiltinESMExports();`);
  f.env.NODE_OPTIONS=`--import=${interruption}`;
  const stopped=await run(f,{allowCrash:true,timeoutMs:120000});
  assert.equal(existsSync(marker),true,stopped.output);assert.equal(stopped.item.state,'BLOCKED',stopped.output);
  delete f.env.NODE_OPTIONS;
  f.queue.request(item.key,'resume',f.config.approvalPhrases.resume);
  const completed=await run(f,{timeoutMs:180000});
  assert.equal(completed.item.state,'COMPLETED',completed.output+completed.item.waitingReason);
  assert.equal(completed.item.executionDeadline,original.executionDeadline);
  const childEvidence=join(f.queue.storage.runtime,'evidence',childId);
  assert.equal(read(join(childEvidence,'revision-budget.json')).compatibilityFailures,1);
  assert.equal(read(join(childEvidence,'contract-revision.json')).parentCandidateId,original.candidateId);
  assert.equal(read(join(childEvidence,'review.json')).decision,'APPROVED');
  assert.equal(readFileSync(join(directory,'baseline-inventory.json'),'utf8'),baseline);
 }finally{f.cleanup();}
});

test('V9 Review supplement appends a behavior test under sealed preauthorization and obtains fresh RED GREEN and Review', {timeout:420000},async()=>{
 const f=setup({supplemental:true});try {
  // The collector observes the extra test only after it is actually authored.
  const wrapper=join(f.root,'gradlew');
  writeFileSync(wrapper,readFileSync(wrapper,'utf8').replace("if(!discovery && fs.existsSync('app/src/test/java/ExtraTest.kt'))",`if(!discovery && fs.readFileSync('app/src/test/java/${id}Test.kt','utf8').includes('additional behavior')) cases.push(row('additional behavior',implemented?'SUCCESS':'FAILURE'));\nif(!discovery && fs.existsSync('app/src/test/java/ExtraTest.kt'))`));
  command(f.root,['add','gradlew']);command(f.root,['commit','-qm','Collect supplemental behavior']);
  approve(f,true);
  const first=await run(f,{timeoutMs:160000});
  assert.equal(first.item.state,'NEEDS_HUMAN',first.output+first.item.waitingReason);
  const parent=first.item,oldEvidence=evidence(f),oldRed=readFileSync(join(oldEvidence,'red.json'),'utf8');
  const contract=structuredClone(parent.contract),childId='TASK-REVIEW-SUPPLEMENT';
  contract.id=childId;contract.planPath=`docs/plans/${childId}.md`;
  const extra=structuredClone(contract.verification.cases[0]);extra.id='ADDITIONAL-BEHAVIOR';extra.test.name='additional behavior';
  contract.verification.cases.push(extra);
  const input={contract,plan:'# Add the independently requested behavior test while preserving all original assertions.\n',...f.queue.snapshot(),
    revision:{parentKey:parent.key,kind:'supplemental',reason:'Independent Review requests another boundary assertion within the approved behavior'}};
  const draft=f.queue.draft(input);assert.equal(draft.revision.preauthorized,true);
  f.queue.enqueue(draft.key,draft.digest,f.queue.approvalText(draft));
  assert.equal((await run(f,{timeoutMs:90000})).item.state,'ABORTED');
  const agent=join(f.bin,'opencode');
  writeFileSync(agent,readFileSync(agent,'utf8')
    .replaceAll("'app/src/test/java/'+id+'Test.kt'",JSON.stringify(`app/src/test/java/${id}Test.kt`))
    .replaceAll("'app/src/main/java/'+id+'.kt'",JSON.stringify(`app/src/main/java/${id}.kt`))
    .replace("if (contract.schemaVersion >= 3) run('record-red');",`if (id==='${childId}') { const p='app/src/test/java/${id}Test.kt'; fs.writeFileSync(p,fs.readFileSync(p,'utf8').replace(' }\\n',' @Test fun \x60additional behavior\x60() {} }\\n')); }\n  if (contract.schemaVersion >= 3) run('record-red');`)
    .replace("attempt<=1?'CHANGES_REQUESTED':'APPROVED'","false?'CHANGES_REQUESTED':'APPROVED'"));
  const completed=await run(f,{timeoutMs:180000});
  assert.equal(completed.item.state,'COMPLETED',completed.output+completed.item.waitingReason);
  assert.equal(completed.item.authorization.source,'preauthorizedRevision');
  assert.equal(completed.item.executionDeadline,parent.executionDeadline);
  const child=join(f.queue.storage.runtime,'evidence',childId);
  assert.equal(read(join(child,'review.json')).decision,'APPROVED');
  assert.equal(read(join(child,'test-manifest.json')).summary.total,3);
  assert.equal(readFileSync(join(oldEvidence,'red.json'),'utf8'),oldRed);
  assert.equal(completed.item.revision.supplementalUsed,1);
 }finally{f.cleanup();}
});

test('legacy two pre-RED compatibility failures are reviewed append-only and a V9 revision explicitly grants finite remaining diagnostics', {timeout:420000},async()=>{
 const f=setup({compatibilityFailure:true});try {
  const agent=join(f.bin,'opencode');
  const marker="fs.mkdirSync('app/src/test/java',{recursive:true});";
  writeFileSync(agent,readFileSync(agent,'utf8').replace(marker,marker+`\n  if(id==='${id}') { fs.writeFileSync('app/src/test/java/'+id+'Test.kt','class BoundedQueueTest : BaseUnitTest() {}'); cp.spawnSync('./scripts/automation/record-red.sh',[id],{stdio:'inherit'}); }`));
  approve(f);
  const first=await run(f,{timeoutMs:160000});assert.equal(first.item.state,'BLOCKED',first.output);
  const parent=first.item,directory=evidence(f);
  const originalDeadline=f.queue.storage.read().runs.find(run=>run.key===parent.key&&run.kind==='execute').supervision.deadline;
  const {readdirSync}=await import('node:fs');
  const attempts=readdirSync(join(directory,'inventory-attempts')).filter(name=>name.startsWith('red-'));
  assert.equal(attempts.length,2);
  const originals=attempts.map(name=>readFileSync(join(directory,'inventory-attempts',name,'evaluation.json'),'utf8'));
  const contract=structuredClone(parent.contract),childId='TASK-LEGACY-RECOVERY';
  contract.schemaVersion=9;contract.id=childId;contract.planPath=`docs/plans/${childId}.md`;
  contract.buildPolicy={version:1,buildTaskAllowlistEnabled:false,policySha256:null,rules:[]};
  contract.revisionPolicy={version:1,maxCompatibilityRevisions:2,maxSupplementalRevisions:1,autoWithinScope:false};
  contract.verification.compatibility={version:1,maxAttempts:2,runtimeDiscovery:'none'};
  const draft=f.queue.draft({contract,plan:'# Explicitly revise the legacy compatibility failures, preserving tests, history and original deadline.\n',...f.queue.snapshot(),
    revision:{parentKey:parent.key,kind:'compatibility',reason:'Review the legacy inherited-source and build-cleanup compatibility failures'}});
  assert.equal(draft.revision.preparationUsed,0);assert.equal(draft.revision.compatibilityFailures,2);
  assert.equal(draft.revision.compatibilityLimit,4);
  assert.match(f.queue.approvalText(draft),/累计诊断上限 4/);
  const snapshot=read(join(f.queue.storage.runtime,draft.revision.snapshotPath));
  assert.equal(snapshot.reclassifications.length,2);
  assert(snapshot.reclassifications.every(record=>record.effectiveCategory==='compatibility'));
  f.queue.enqueue(draft.key,draft.digest,f.queue.approvalText(draft));
  assert.equal((await run(f,{timeoutMs:90000})).item.state,'ABORTED');
  writeFileSync(agent,readFileSync(agent,'utf8')
    .replaceAll("'app/src/test/java/'+id+'Test.kt'",JSON.stringify(`app/src/test/java/${id}Test.kt`))
    .replaceAll("'app/src/main/java/'+id+'.kt'",JSON.stringify(`app/src/main/java/${id}.kt`)));
  const completed=await run(f,{timeoutMs:180000});assert.equal(completed.item.state,'COMPLETED',completed.output+completed.item.waitingReason);
  assert.equal(completed.item.executionDeadline,originalDeadline);
  const budgets=f.queue.details(completed.item.key).verificationBudgets;
  assert.deepEqual(budgets.compatibility,{used:2,limit:4,remaining:2});
  attempts.forEach((name,index)=>assert.equal(readFileSync(join(directory,'inventory-attempts',name,'evaluation.json'),'utf8'),originals[index]));
  const followup=f.queue.draft({contract:taskContract(f,'TASK-AFTER-RECOVERY'),verificationFallbackReason:'Separately reviewed legacy follow-up used to verify scheduling after the previous workspace is released',plan:'# Schedule the next isolated business task after revision workspace release.\n',...f.queue.snapshot(),commitPolicy:'humanApproval'});
  f.queue.enqueue(followup.key,followup.digest,f.queue.approvalText(followup));
  assert.equal(f.queue.reserve().key,followup.key,'next task acquires the released execution slot');
 }finally{f.cleanup();}
});
