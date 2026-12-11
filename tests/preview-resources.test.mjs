import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PreviewResources } from '../dist/queue/preview-resources.js';
import { draftQueueResponse, preparedQueueResponse } from '../dist/queue/presentation.js';

function collect(resources, card) {
  let cursor, content = '', firstCursor;
  do {
    const page = resources.read(card.resource.id, card.resource.sha256, cursor);
    assert(Buffer.byteLength(JSON.stringify(page)) <= 16384);
    content += page.content; cursor = page.nextCursor;
    firstCursor ??= cursor;
  } while (cursor);
  assert.equal(Buffer.byteLength(content), card.resource.bytes);
  return {value:JSON.parse(content), firstCursor};
}

test('large prepared contract, decisions and Unicode diagnostics remain fully readable and bound', () => {
  const runtime = mkdtempSync(join(tmpdir(), 'preview-resource-'));
  try {
    const resources = new PreviewResources(runtime, 'session-a');
    const contract = {title:'Large reviewed contract', details:'中文😀\\\"\n'.repeat(3000)};
    const selection = {status:'readyForReview', decisions:['decision'.repeat(5000)]};
    const review = {planningHead:'a'.repeat(40), configSha256:'b'.repeat(64), verificationPreview:{
      testCompatibility:{unresolved:['未知😀'.repeat(9000)]}, materialDifferences:{stages:[{status:'requiresRevision'}]}}};
    const raw = preparedQueueResponse(contract, selection, review,
      (value, summary) => resources.respond(value, {contract, planningHead:review.planningHead}, summary));
    assert(Buffer.byteLength(raw) <= 16384);
    const card = JSON.parse(raw);
    const restored = collect(new PreviewResources(runtime, 'session-a'), card);
    assert.deepEqual(restored.value.contract, contract);
    assert.deepEqual(restored.value.verificationPreview, review.verificationPreview);
    assert.deepEqual(restored.value.verificationSelection.decisions, selection.decisions);
    assert.equal(restored.value.planningHead, review.planningHead);
    const changed = JSON.parse(resources.respond({...review, contract:{title:'different'}, large:'x'.repeat(20000)},
      {contract:'different'}, {}));
    assert.throws(() => resources.read(changed.resource.id, changed.resource.sha256, restored.firstCursor), /cursor does not match/);
    const path = join(runtime, 'presentation', `${card.resource.id}.json`);
    const saved = JSON.parse(readFileSync(path, 'utf8')); saved.value.contract.title = 'tampered';
    writeFileSync(path, JSON.stringify(saved));
    assert.throws(() => resources.read(card.resource.id, card.resource.sha256), /changed/);
  } finally { rmSync(runtime, {recursive:true, force:true}); }
});

test('oversized draft diagnostics preserve the exact approval question and refer to durable evidence', () => {
  const question = {questions:[{header:'合同确认', question:'批准精确范围？', options:[{label:'批准😀'}, {label:'暂不批准。'}]}]};
  const preview = {testCompatibility:{unresolved:['detail'.repeat(10000)]}};
  const result = JSON.parse(draftQueueResponse({key:'TASK-DRAFT@1', digest:'d'.repeat(64),
    evidence:{'verification-preview':{sha256:'e'.repeat(64)}}}, preview, {question, approvalText:'批准😀'}));
  assert.deepEqual(result.question, question);
  assert.equal(result.approvalText, '批准😀');
  assert.equal(result.verificationPreviewOmitted, true);
  assert.equal(result.verificationPreviewResource, 'verification-preview');
});
