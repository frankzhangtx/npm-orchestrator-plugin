import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createQueueTools } from '../dist/queue/tools.js';
import { ApprovalLedger } from '../dist/queue/approvals.js';
import { fixture, draft, command } from './queue-fixture.mjs';

const ctx = (f, sessionID = 'resumed-session') => ({worktree:f.root, directory:f.root,
  agent:'scheduled-planner', sessionID, messageID:'review', abort:new AbortController().signal});

test('a new session can review a durable draft without duplicating it or inheriting approval', async () => {
  const f = fixture();
  try {
    const sealed = draft(f, 'TASK-CONTINUE');
    const before = readFileSync(f.queue.storage.path, 'utf8');
    const ledger = new ApprovalLedger(), context = ctx(f);
    const tools = createQueueTools(f.root, ledger);
    const review = JSON.parse(await tools.android_orchestrator_intake.execute({action:'reviewDraft',
      key:sealed.key, digest:sealed.digest}, context));
    assert.equal(review.key, sealed.key);
    assert.equal(review.digest, sealed.digest);
    assert.equal(review.question.questions[0].header, '合同确认');
    assert.equal(readFileSync(f.queue.storage.path, 'utf8'), before);
    assert.throws(() => ledger.peek(context, 'enqueue', `${sealed.key}:${sealed.digest}`), /fresh, matching/);
    const input = {tool:'question', sessionID:context.sessionID, callID:'fresh-question'};
    ledger.before(input, {args:review.question});
    ledger.after(input, {metadata:{answers:[[review.approvalText]]}});
    assert.throws(() => ledger.peek(ctx(f, 'other-session'), 'enqueue', `${sealed.key}:${sealed.digest}`), /fresh, matching/);
    const proof = ledger.consume(context, 'enqueue', `${sealed.key}:${sealed.digest}`);
    const item = f.queue.enqueue(sealed.key, sealed.digest, review.approvalText, proof);
    assert.equal(item.authorization.proof.sessionID, context.sessionID);
    assert.equal(f.queue.storage.read().drafts.length, 1);
    assert.equal(f.queue.storage.read().items.length, 1);
  } finally { f.cleanup(); }
});

test('draft review refuses changed digest, changed contract, advanced baseline and queued tasks', async () => {
  for (const drift of ['digest', 'contract', 'head', 'queued']) {
    const f = fixture();
    try {
      const sealed = draft(f, 'TASK-DRIFT');
      if (drift === 'contract') f.queue.storage.transaction(d => { d.drafts[0].contract.title += ' changed'; });
      if (drift === 'head') command(f.root, ['commit', '--allow-empty', '-qm', 'Advance planning baseline']);
      if (drift === 'queued') f.queue.enqueue(sealed.key, sealed.digest, f.queue.approvalText(sealed));
      const tool = createQueueTools(f.root).android_orchestrator_intake;
      await assert.rejects(() => tool.execute({action:'reviewDraft', key:sealed.key,
        digest:drift === 'digest' ? '0'.repeat(64) : sealed.digest}, ctx(f)),
        /changed|baseline|HEAD|already|precondition/i, drift);
      assert.equal(f.queue.storage.read().drafts.length, 1);
    } finally { f.cleanup(); }
  }
});


test('installed planner reserves its workflow for the change and documents exact continuation', () => {
  const planner = readFileSync(new URL('../templates/.opencode/agents/scheduled-planner.md', import.meta.url), 'utf8');
  assert.match(planner, /steps: 80/);
  assert.match(planner, /Never retry the same failed request with unchanged inputs/);
  assert.match(planner, /Do not acknowledge historical notifications/);
  assert.match(planner, /readPreview/);
  assert.match(planner, /reviewDraft/);
  assert.match(planner, /old selection or a summary cannot grant approval/);
});
