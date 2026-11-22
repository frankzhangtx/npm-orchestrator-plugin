import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { isAlive, processIdentity, processGroupAlive, fileLock, recoverLock } from "../dist/queue/storage.js";
import { serviceStatus, wakeService } from "../dist/queue/service.js";
import { fixture, draft, enqueue } from "./queue-fixture.mjs";
import { refreshProjectProfile } from "../dist/adaptation/profile-store.js";
import { applyProjectPolicy, previewProjectPolicy } from "../dist/adaptation/policy-transaction.js";
import { projectIdentity } from "../dist/adaptation/fingerprint.js";

const cli = fileURLToPath(new URL('../dist/queue/cli.js', import.meta.url));
async function until(predicate, description, timeout = 60000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(done => setTimeout(done, 100));
  }
  throw new Error(`Timed out: ${description}`);
}
function launch(f) {
  const child = spawn(process.execPath, [cli, '_serve', f.root], { env: f.env, detached: true, stdio: 'ignore' });
  const ended = new Promise(done => child.once('exit', done));
  return { child, ended };
}

test("concurrent daemons and repeated wakeups share one executor; restarting scheduler keeps its live worker", { timeout: 120000 }, async () => {
  const f = fixture();
  const services = [];
  try {
    enqueue(f, "TASK-A");
    services.push(launch(f), launch(f));
    await until(() => Boolean(f.queue.storage.read().active?.worker), 'worker start');
    const first = f.queue.storage.read().active;
    assert.ok(first.worker);
    assert.throws(() => refreshProjectProfile({ targetDirectory: f.root, level: "static", environment: f.env }),
      /cannot change while queue work or sealed tasks remain active/);
    const policy = { version: 1, projectIdentity: projectIdentity(f.root, f.root), buildMode: "compatible",
      allowedTaskPaths: [":app:testDebugUnitTest"], allowedEnvironmentKeys: [], enabledKinds: ["unit"] };
    const proposal = previewProjectPolicy(f.root, policy);
    assert.throws(() => applyProjectPolicy(f.root, policy, null, proposal.candidateSha256),
      /queue work or sealed tasks remain active/);
    assert.equal(existsSync(join(f.root, "automation/project-verification-policy.json")), false);
    assert.equal(f.queue.storage.read().active.id, first.id);
    enqueue(f, "TASK-B");
    for (let count = 0; count < 8; count++) wakeService(f.queue);
    assert.equal(f.queue.storage.read().active.id, first.id);
    assert.throws(() => f.queue.recoverExecution(), /still alive/);
    const scheduler = serviceStatus(f.queue);
    process.kill(scheduler.owner.pid, 'SIGTERM');
    await until(() => !serviceStatus(f.queue).running, 'scheduler stop');
    assert.equal(isAlive(first.worker), true, 'detached execution survives scheduler termination');
    services.push(launch(f));
    await until(() => f.queue.item('TASK-A').state === 'AWAITING_HUMAN' && !f.queue.storage.read().active, 'durable human waiting state');
    assert.equal(f.queue.item('TASK-B').state, 'QUEUED');
    assert.equal(f.queue.storage.read().runs.length, 1);
    const calls = readFileSync(join(f.base, 'agent-calls.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.deepEqual(calls.map(call => call.role), ['scheduled-coder', 'scheduled-reviewer']);
    assert.ok(f.queue.storage.read().notifications.some(notification => notification.state === 'AWAITING_HUMAN'));
  } finally {
    for (const { child, ended } of services) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      await ended;
    }
    const active = f.queue.storage.read().active;
    if (active?.worker && processGroupAlive(active.worker.pid)) {
      process.kill(-active.worker.pid, 'SIGKILL');
      await until(() => !processGroupAlive(active.worker.pid), 'fixture process cleanup');
    }
    f.cleanup();
  }
});

test("CLI enqueue starts a paused service and wakes it for subsequent new tasks", { timeout: 30000 }, async () => {
  const f = fixture({ queue: { scanIntervalMs: 60000, maxWorkspaces: 3, maxWorkspaceBytes: 21474836480 } });
  try {
    assert.equal(serviceStatus(f.queue).running, false);
    let owner = null;
    let previousWake = null;
    for (const id of ["TASK-A", "TASK-B"]) {
      f.queue.control("pause");
      const sealed = draft(f, id, { notBefore: new Date(Date.now() + 3600000).toISOString() });
      const result = spawnSync(process.execPath, [cli, "enqueue", f.root, sealed.key, sealed.digest, f.queue.approvalText(sealed)],
        { env: f.env, encoding: "utf8", timeout: 10000 });
      assert.equal(result.status, 0, result.stderr || result.stdout);
      assert.equal(JSON.parse(result.stdout).serviceError, null);
      await until(() => serviceStatus(f.queue).running, "enqueue starts service", 10000);
      assert.equal(f.queue.storage.read().paused, false);
      const currentOwner = serviceStatus(f.queue).owner;
      if (owner) assert.deepEqual(currentOwner, owner, "enqueue reuses the live service");
      owner = currentOwner;
      const wake = readFileSync(join(f.queue.storage.runtime, "wake.json"), "utf8");
      assert.notEqual(wake, previousWake);
      previousWake = wake;
      await until(() => f.queue.item(sealed.key).waitingReason?.startsWith("Scheduled for"), "service scans the new contract before its periodic interval", 10000);
      assert.equal(f.queue.item(sealed.key).state, "QUEUED", "resuming still respects notBefore");
      assert.equal(f.queue.storage.read().active, null);
    }
  } finally {
    const status = serviceStatus(f.queue);
    if (status.running) {
      process.kill(status.owner.pid, "SIGTERM");
      await until(() => !serviceStatus(f.queue).running, "fixture service cleanup", 10000);
    }
    f.cleanup();
  }
});

test("dead transaction owners need explicit recovery and live owners are never stolen", async () => {
  const f = fixture();
  try {
    const lock = join(f.queue.storage.runtime, 'locks/crash.lock');
    const release = fileLock(lock);
    assert.throws(() => recoverLock(lock), /still alive/);
    release();
    const storage = fileURLToPath(new URL('../dist/queue/storage.js', import.meta.url));
    const child = spawn(process.execPath, ['--input-type=module', '-e', `import {fileLock} from ${JSON.stringify(storage)}; fileLock(${JSON.stringify(lock)});`]);
    await new Promise((done, reject) => { child.once('error', reject); child.once('close', code => code === 0 ? done() : reject(new Error('lock fixture failed'))); });
    assert.equal(existsSync(lock), true);
    assert.equal(recoverLock(lock), true);
    const releaseNew = fileLock(lock);
    releaseNew();
  } finally { f.cleanup(); }
});
