import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
const source = process.argv[2];
const { PreviewResources } = await import(pathToFileURL(`${source}/dist/queue/preview-resources.js`));
const { queueResponse, compactVerificationPreview } = await import(pathToFileURL(`${source}/dist/queue/presentation.js`));
const queuePath = '/Users/zhanglong/files/program/wordpresslocal/WordPress/.git/automation-runtime/inbox/queue.json';
const before = readFileSync(queuePath);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const draft = JSON.parse(before).drafts.find(d => d.key === 'TASK-DOMAINTRIM-001@1');
assert(draft);
const payload = {planningHead:draft.planningHead, configSha256:draft.verificationConfigSha256,
  verificationPreview:draft.verificationPreview};
assert.throws(() => queueResponse(payload), /16 KiB/);
const runtime = '/private/tmp/orchestrator-planner-evidence-20261211/replay-runtime';
mkdirSync(runtime, {recursive:true});
const resources = new PreviewResources(runtime, 'sealed-wordpress-replay');
const raw = resources.respond(payload, {contract:draft.contract, planningHead:draft.planningHead},
  {...payload, verificationPreview:compactVerificationPreview(payload.verificationPreview)});
const card = JSON.parse(raw);
let cursor, content = '', pages = 0, maxPageBytes = 0;
do {
  const page = resources.read(card.resource.id, card.resource.sha256, cursor);
  maxPageBytes = Math.max(maxPageBytes, Buffer.byteLength(JSON.stringify(page)));
  content += page.content; cursor = page.nextCursor; pages++;
} while (cursor);
assert.deepEqual(JSON.parse(content), payload);
assert.deepEqual(readFileSync(queuePath), before);
const result = {kind:'sealed-evidence-replay-not-native-trial', taskKey:draft.key, planningHead:draft.planningHead,
  previewBytes:Buffer.byteLength(JSON.stringify(draft.verificationPreview)),
  fullResponseBytes:Buffer.byteLength(JSON.stringify(payload)), oldResponseRejected:true,
  newResponseBytes:Buffer.byteLength(raw), pages, maxPageBytes,
  exactContentRestored:true, queueUnchanged:true, queueSha256:hash(before)};
writeFileSync('/private/tmp/orchestrator-planner-evidence-20261211/wordpress-replay.json', JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify(result,null,2));
