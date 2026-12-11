// Exercise the shipped CLI from the frozen tarball, without touching a user's
// repository. Diagnostic dependencies are reused; no model/build/test job runs.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixture, draft, command } from './queue-fixture.mjs';

const artifact=resolve(process.argv[2]??'');
assert(process.argv[2]&&existsSync(artifact),'Provide the frozen tarball path');
const source=dirname(dirname(fileURLToPath(import.meta.url)));
const expectedVersion=JSON.parse(readFileSync(join(source,'package.json'),'utf8')).version;
const f=fixture();
try {
  const extracted=join(f.base,'artifact');mkdirSync(extracted);
  const listing=spawnSync('tar',['-tzf',artifact],{encoding:'utf8'});
  assert.equal(listing.status,0,listing.stderr);
  assert(listing.stdout.trim().split('\n').every(path=>path.startsWith('package/')&&!path.split('/').includes('..')));
  const unpack=spawnSync('tar',['-xzf',artifact,'-C',extracted],{encoding:'utf8'});
  assert.equal(unpack.status,0,unpack.stderr);
  const packageRoot=join(extracted,'package');
  const metadata=JSON.parse(readFileSync(join(packageRoot,'package.json'),'utf8'));
  assert.equal(metadata.version,expectedVersion);
  symlinkSync(realpathSync(join(source,'node_modules')),join(packageRoot,'node_modules'),'dir');
  const cli=join(packageRoot,'dist/cli.js');
  const selected=draft(f,'TASK-PACK-WITHDRAW',{plan:'# Frozen plan\n'+'中文 😀 保留原始计划与证据\n'.repeat(800)});
  const head=command(f.root,['rev-parse','HEAD']);
  const call=args=>spawnSync(process.execPath,[cli,'queue',...args],{encoding:'utf8',maxBuffer:2*1024*1024});
  const withdrawn=call(['withdraw-draft',f.root,selected.key,selected.digest,'撤回隔离验证草稿']);
  assert.equal(withdrawn.status,0,withdrawn.stderr);assert(Buffer.byteLength(withdrawn.stdout)<16384);
  const receipt=JSON.parse(withdrawn.stdout);assert.equal(receipt.state,'WITHDRAWN');
  const repeated=call(['withdraw-draft',f.root,selected.key,selected.digest,'重复调用']);
  assert.equal(repeated.status,0,repeated.stderr);assert.equal(repeated.stdout,withdrawn.stdout);
  const status=call(['status',f.root,selected.key]);assert.equal(status.status,0,status.stderr);
  const details=JSON.parse(status.stdout);assert.equal(details.plan,selected.plan);assert.deepEqual(details.contract,selected.contract);
  const rejected=call(['enqueue',f.root,selected.key,selected.digest,f.queue.approvalText(selected)]);
  assert.notEqual(rejected.status,0);assert.match(rejected.stderr,/withdrawn/);
  assert.equal(f.queue.storage.read().items.length,0);
  assert.equal(command(f.root,['rev-parse','HEAD']),head);assert.equal(command(f.root,['status','--porcelain']),'');
  assert(!existsSync(join(f.queue.storage.runtime,'wake.json')));
  assert(!existsSync(join(f.queue.storage.runtime,'locks/service.lock')));
  console.log(JSON.stringify({kind:'isolated-packaged-cli',version:metadata.version,
    sha256:createHash('sha256').update(readFileSync(artifact)).digest('hex'),state:receipt.state,
    planBytes:Buffer.byteLength(selected.plan),receiptBytes:Buffer.byteLength(withdrawn.stdout),
    idempotent:true,exactEvidencePreserved:true,oldEnqueueRejected:true,serviceUnchanged:true,checkoutUnchanged:true},null,2));
} finally {f.cleanup();}
