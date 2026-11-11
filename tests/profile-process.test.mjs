import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runProfileProcess } from '../dist/adaptation/process.js';

test('profile supervisor uses Node when hosted by the OpenCode executable', () => {
  const original = process.execPath;
  try {
    process.execPath = '/nonexistent/opencode';
    const result = runProfileProcess('node', ['-e', 'process.stdout.write("profile-ready")'], {
      cwd: process.cwd(), timeoutMs: 5000, environment: process.env,
    });
    assert.equal(result.status, 0, JSON.stringify(result));
    assert.equal(result.stdout, 'profile-ready');
  } finally {
    process.execPath = original;
  }
});

test('profile timeout stops its owned process group without stopping an unrelated process', async () => {
  const unrelated = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10000)'], { stdio: 'ignore' });
  try {
    const started = Date.now();
    const result = runProfileProcess(process.execPath, ['-e', 'setInterval(() => {}, 10000)'], {
      cwd: process.cwd(), timeoutMs: 1000, environment: process.env,
    });
    assert.equal(result.status, null);
    assert.match(result.error, /time budget exhausted/i);
    assert(Date.now() - started < 10000, 'owned probe must exit within its bounded timeout');
    assert.equal(unrelated.exitCode, null, 'an unrelated process must remain running');
  } finally {
    unrelated.kill();
    await new Promise(resolve => unrelated.once('close', resolve));
  }
});

test('profile supervisor cancels its child when its owner has exited', () => {
  const helper = fileURLToPath(new URL('../templates/automation/verification/build-analysis-process.cjs', import.meta.url));
  const started = Date.now();
  const supervised = spawnSync(process.execPath, [helper, JSON.stringify({
    executable: process.execPath, args: ['-e', 'setInterval(() => {}, 10000)'], cwd: process.cwd(),
    timeoutMs: 10000, parentPid: 2147483647,
  })], { encoding: 'utf8', timeout: 5000 });
  assert.equal(supervised.status, 0);
  assert.match(JSON.parse(supervised.stdout).error, /owner exited/);
  assert(Date.now() - started < 5000);
});

test('caller cancellation ends only the owned probe process group', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'profile-cancel-'));
  const cancelFile = join(directory, 'cancel');
  const unrelated = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10000)'], {stdio:'ignore'});
  const requester = spawn(process.execPath, ['-e',
    "setTimeout(()=>require('node:fs').writeFileSync(process.argv[1],'cancel'),250)", cancelFile], {stdio:'ignore'});
  try {
    const started = Date.now();
    const result = runProfileProcess(process.execPath, ['-e', 'setInterval(() => {}, 10000)'], {
      cwd: process.cwd(), timeoutMs: 10000, environment: process.env, cancelFile,
    });
    assert.match(result.error, /cancel requested/i);
    assert(Date.now() - started < 5000);
    assert.equal(unrelated.exitCode, null);
  } finally {
    unrelated.kill();
    await Promise.all([new Promise(resolve => unrelated.once('close', resolve)),
      new Promise(resolve => requester.exitCode !== null ? resolve() : requester.once('close', resolve))]);
    rmSync(directory, {recursive:true, force:true});
  }
});
