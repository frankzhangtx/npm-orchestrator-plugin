import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { previewProjectProfileRefresh, readStoredProjectProfile, refreshProjectProfile,
  rollbackProjectProfile } from "../dist/index.js";
import { recheckProjectProfileInputs } from "../dist/adaptation/fingerprint.js";
import { profileFactsSha256 } from "../dist/adaptation/policy.js";
import { TaskQueue } from "../dist/queue/queue.js";
import { QueueExecutor } from "../dist/queue/executor.js";
import { queueCli } from "../dist/queue/cli.js";
import { processIdentity, recoverLock } from "../dist/queue/storage.js";

function fixture(operation) {
  const root = mkdtempSync(join(tmpdir(), "orchestrator-profile-store-"));
  try {
    assert.equal(spawnSync("git", ["init", "-q", root]).status, 0);
    mkdirSync(join(root, "app"));
    writeFileSync(join(root, "settings.gradle"), "include ':app'\n");
    writeFileSync(join(root, "app/build.gradle"), "plugins { id 'com.android.application' }\n");
    writeFileSync(join(root, "gradlew"), "#!/bin/sh\n");
    assert.equal(spawnSync("git", ["-C", root, "add", "."]).status, 0);
    assert.equal(spawnSync("git", ["-C", root, "-c", "user.name=Fixture", "-c",
      "user.email=fixture@example.invalid", "commit", "-qm", "Baseline"]).status, 0);
    const result = operation(root, { targetDirectory: root, level: "static", fingerprintKey: "k".repeat(64) });
    if (result && typeof result.then === "function") return result.finally(() => rmSync(root, { recursive: true, force: true }));
    rmSync(root, { recursive: true, force: true });
    return result;
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

test("profile refresh previews differences, is idempotent and restores archived evidence", () => {
  fixture((root, options) => {
    const preview = previewProjectProfileRefresh(options);
    assert.equal(preview.authority, "none");
    assert.equal(preview.status, "new");
    assert.ok(preview.profile.inputs.files.includes("app/build.gradle"));
    const anotherCall = previewProjectProfileRefresh({ ...options,
      environment: { CODEX_TOOL_CALL_ID: "different-call" } });
    assert.equal(anotherCall.profile.inputsSha256, preview.profile.inputsSha256);
    assert.equal(readStoredProjectProfile(root), null);
    assert.equal(refreshProjectProfile(options).status, "new");
    const first = readStoredProjectProfile(root);
    assert.ok(first);
    assert.equal(refreshProjectProfile(options).status, "unchanged");
    assert.equal(readStoredProjectProfile(root).sha256, first.sha256);

    writeFileSync(join(root, "app/build.gradle"), "plugins { id 'com.android.library' }\n");
    const changed = previewProjectProfileRefresh(options);
    assert.equal(changed.status, "changed");
    assert.ok(changed.differences.some(item => item.code === "INPUTS"),
      JSON.stringify({ differences: changed.differences, files: changed.profile.inputs.files }));
    assert.equal(refreshProjectProfile(options).status, "changed");
    const second = readStoredProjectProfile(root);
    assert.notEqual(second.sha256, first.sha256);
    assert.equal(rollbackProjectProfile(root, first.sha256, second.sha256).status, "rolledBack");
    assert.equal(readStoredProjectProfile(root).sha256, first.sha256);
    assert.throws(() => rollbackProjectProfile(root, null, second.sha256), /changed/);
    assert.equal(rollbackProjectProfile(root, null, first.sha256).status, "rolledBack");
    assert.equal(readStoredProjectProfile(root), null);
  });
});

test("Worker rechecks declared private bytes and environment values after profile capture", () => {
  fixture((root, options) => {
    mkdirSync(join(root, "automation"), { recursive: true });
    writeFileSync(join(root, "automation/project-inputs.json"), JSON.stringify({
      version: 1, files: ["private.properties"], environmentKeys: ["PRIVATE_REPOSITORY_TOKEN"],
    }));
    writeFileSync(join(root, "private.properties"), "repository.user=one\n");
    const environment = { ...process.env, PRIVATE_REPOSITORY_TOKEN: "one" };
    const profile = previewProjectProfileRefresh({ targetDirectory: root, level: "static", environment }).profile;
    assert.equal(profile.inputs.complete, true, JSON.stringify(profile.inputs.unknownInputs));
    assert.equal(recheckProjectProfileInputs(profile, environment).sha256, profile.inputsSha256);
    writeFileSync(join(root, "private.properties"), "repository.user=two\n");
    assert.throws(() => recheckProjectProfileInputs(profile, environment), /Project inputs changed/);
    writeFileSync(join(root, "private.properties"), "repository.user=one\n");
    assert.throws(() => recheckProjectProfileInputs(profile, { ...environment, PRIVATE_REPOSITORY_TOKEN: "two" }),
      /Project inputs changed/);
  });
});

function workerFixture(operation) {
  return fixture((root, options) => {
    mkdirSync(join(root, "automation"), { recursive: true });
    copyFileSync(new URL("../templates/automation/config.json", import.meta.url), join(root, "automation/config.json"));
    return operation(root, options);
  });
}

test("Worker rejects changed project inputs before launching a later stage", async () => {
  await workerFixture(async (root) => {
    refreshProjectProfile({ targetDirectory: root, level: "static", environment: process.env });
    const stored = readStoredProjectProfile(root);
    assert.ok(stored?.profile.inputs.complete, JSON.stringify(stored?.profile.inputs.unknownInputs));
    const item = { taskId: "TASK-STAGE", sourceRoot: root, contract: { schemaVersion: 10,
      adaptation: { profileSha256: profileFactsSha256(stored.profile), inputFingerprint: stored.profile.inputsSha256 } } };
    const executor = new QueueExecutor(Object.assign(new TaskQueue(root), { item: () => item }),
      { key: "stage", id: "RUN-STAGE" });
    writeFileSync(join(root, "app/build.gradle"), "plugins { id 'com.android.library' }\n");
    await assert.rejects(executor.runStageScript(root, "claim-task.sh", [item.taskId]),
      /Project inputs changed after profile approval/);
  });
});

test("V10 Worker refuses execution when its approved project profile is missing", async () => {
  await workerFixture(async (root) => {
    const item = { taskId: "TASK-NO-PROFILE", sourceRoot: root, contract: { schemaVersion: 10,
      adaptation: { profileSha256: "a".repeat(64), inputFingerprint: "b".repeat(64) } } };
    const executor = new QueueExecutor(Object.assign(new TaskQueue(root), { item: () => item }),
      { key: "missing", id: "RUN-NO-PROFILE" });
    await assert.rejects(executor.runStageScript(root, "claim-task.sh", [item.taskId]),
      /Approved project profile is missing/);
  });
});

test("V10 Worker refuses a stored profile with incomplete inputs before any stage", async () => {
  await workerFixture(async (root, options) => {
    writeFileSync(join(root, "app/build.gradle"),
      "plugins { id 'com.android.library' }\ndef value = System.getenv(keyFromPlugin)\n");
    const diagnosis = previewProjectProfileRefresh(options);
    assert.equal(diagnosis.profile.inputs.complete, false);
    assert(diagnosis.profile.diagnostics.some(item => item.code === "INPUT_MODEL_UNSUPPORTED"));
    refreshProjectProfile(options);
    const stored = readStoredProjectProfile(root);
    assert.ok(stored);
    assert.equal(stored.profile.inputs.complete, false);
    const item = { taskId: "TASK-INCOMPLETE", sourceRoot: root, contract: { schemaVersion: 10,
      adaptation: { profileSha256: profileFactsSha256(stored.profile), inputFingerprint: stored.profile.inputsSha256 } } };
    const executor = new QueueExecutor(Object.assign(new TaskQueue(root), { item: () => item }),
      { key: "incomplete", id: "RUN-INCOMPLETE" });
    await assert.rejects(executor.runStageScript(root, "claim-task.sh", [item.taskId]),
      /Project inputs changed after profile approval/);
  });
});

test("supervised stage bridge rechecks inputs after worker environment normalization", async () => {
  await workerFixture(async (root) => {
    refreshProjectProfile({ targetDirectory: root, level: "static", environment: process.env });
    const profile = readStoredProjectProfile(root).profile;
    const runtime = join(root, ".git/automation-runtime");
    mkdirSync(join(runtime, "inbox"), {recursive: true});
    writeFileSync(join(runtime, "inbox/queue.json"), JSON.stringify({schemaVersion: 1,
      active: {id: "RUN-PROFILE", key: "profile", worker: processIdentity(process.pid),
        supervision: {state: "RUNNING", token: "TOKEN-PROFILE"}},
      items: [{key: "profile", sourceRoot: root, contract: {schemaVersion: 10,
        adaptation: {profileSha256: profileFactsSha256(profile), inputFingerprint: profile.inputsSha256}}}],
    }));
    const saved = Object.fromEntries(["AUTOMATION_QUEUE_RUN_ID", "AUTOMATION_WORKER_TOKEN",
      "AUTOMATION_APPROVED_PROFILE_ENV_JSON", "GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0"]
      .map(key => [key, process.env[key]]));
    try {
      process.env.AUTOMATION_QUEUE_RUN_ID = "RUN-PROFILE";
      process.env.AUTOMATION_WORKER_TOKEN = "TOKEN-PROFILE";
      process.env.AUTOMATION_APPROVED_PROFILE_ENV_JSON = JSON.stringify(Object.fromEntries(
        ["ANDROID_HOME", "ANDROID_SDK_ROOT", "GRADLE_OPTS", "GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0"]
          .map(key => [key, process.env[key] ?? null])));
      assert.equal((await queueCli(["_profile-recheck", root])).status, "current");
      process.env.GIT_CONFIG_COUNT = "1";
      process.env.GIT_CONFIG_KEY_0 = "core.hooksPath";
      process.env.GIT_CONFIG_VALUE_0 = "/dev/null";
      assert.equal((await queueCli(["_profile-recheck", root])).status, "current");
      writeFileSync(join(root, "app/build.gradle"), "plugins { id 'com.android.library' }\n");
      await assert.rejects(queueCli(["_profile-recheck", root]), /Project inputs changed/);
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  });
});

test("supervised stage bridge rejects a V10 task without its stored profile", async () => {
  await workerFixture(async (root) => {
    const runtime = join(root, ".git/automation-runtime");
    mkdirSync(join(runtime, "inbox"), {recursive: true});
    writeFileSync(join(runtime, "inbox/queue.json"), JSON.stringify({schemaVersion: 1,
      active: {id: "RUN-MISSING", key: "missing", worker: processIdentity(process.pid),
        supervision: {state: "RUNNING", token: "TOKEN-MISSING"}},
      items: [{key: "missing", sourceRoot: root, contract: {schemaVersion: 10,
        adaptation: {profileSha256: "a".repeat(64), inputFingerprint: "b".repeat(64)}}}],
    }));
    const previousRun = process.env.AUTOMATION_QUEUE_RUN_ID;
    const previousToken = process.env.AUTOMATION_WORKER_TOKEN;
    try {
      process.env.AUTOMATION_QUEUE_RUN_ID = "RUN-MISSING";
      process.env.AUTOMATION_WORKER_TOKEN = "TOKEN-MISSING";
      await assert.rejects(queueCli(["_profile-recheck", root]), /Approved project profile is missing/);
    } finally {
      if (previousRun === undefined) delete process.env.AUTOMATION_QUEUE_RUN_ID;
      else process.env.AUTOMATION_QUEUE_RUN_ID = previousRun;
      if (previousToken === undefined) delete process.env.AUTOMATION_WORKER_TOKEN;
      else process.env.AUTOMATION_WORKER_TOKEN = previousToken;
    }
  });
});

test("profile refresh refuses active queue and preserves its current snapshot", () => {
  fixture((root, options) => {
    refreshProjectProfile(options);
    const first = readStoredProjectProfile(root);
    const queue = join(root, ".git/automation-runtime/inbox/queue.json");
    mkdirSync(join(root, ".git/automation-runtime/inbox"), { recursive: true });
    writeFileSync(queue, JSON.stringify({ active: "TASK-A", items: [{ state: "RUNNING" }] }));
    writeFileSync(join(root, "app/build.gradle"), "plugins { id 'com.android.library' }\n");
    assert.throws(() => refreshProjectProfile(options), /cannot change while queue work/);
    assert.equal(readStoredProjectProfile(root).sha256, first.sha256);
  });
});

test("project-profile CLI exposes machine-readable preview, refresh and show", () => {
  fixture((root) => {
    const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
    const help = spawnSync(process.execPath, [cli, "project-profile", "--help"], { encoding: "utf8" });
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /preview\|refresh/);
    const invoke = (...args) => {
      const result = spawnSync(process.execPath, [cli, "project-profile", ...args], { encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(result.stdout);
    };
    assert.equal(invoke("preview", root, "static").status, "new");
    assert.equal(invoke("refresh", root, "static").status, "new");
    const stored = invoke("show", root);
    assert.equal(stored.profile.project.gitRoot, root);
    assert.equal(stored.sha256.length, 64);
  });
});

test("reopened profile ignores an interrupted temporary write", () => {
  fixture((root, options) => {
    refreshProjectProfile(options);
    const before = readStoredProjectProfile(root);
    const directory = join(root, ".git/automation-runtime/project-profiles");
    const filename = readdirSync(directory).find(name => name.endsWith(".json"));
    assert.ok(filename);
    writeFileSync(join(directory, `${filename}.interrupted.tmp`), "partial candidate");
    const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
    const reopened = spawnSync(process.execPath, [cli, "project-profile", "show", root], { encoding: "utf8" });
    assert.equal(reopened.status, 0, reopened.stderr);
    assert.equal(JSON.parse(reopened.stdout).sha256, before.sha256);
    assert.equal(refreshProjectProfile(options).status, "unchanged");
  });
});

test("force-killed profile refresh reopens one complete snapshot after dead-owner recovery", () => {
  fixture((root) => {
    const options = {targetDirectory:root,level:"static"};
    refreshProjectProfile(options);
    const before = readStoredProjectProfile(root);
    writeFileSync(join(root, "app/build.gradle"), "plugins { id 'com.android.library' }\n");
    const preload = join(root, "kill-after-profile-rename.mjs");
    writeFileSync(preload, `import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
const rename=fs.renameSync;
fs.renameSync=(from,to)=>{rename(from,to);if(/\\/project-profiles\\/[a-f0-9]{64}\\.json$/.test(String(to)))process.kill(process.pid,'SIGKILL');};
syncBuiltinESMExports();
delete process.env.NODE_OPTIONS;\n`);
    const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
    const killed = spawnSync(process.execPath, [cli, "project-profile", "refresh", root, "static"],
      { encoding: "utf8", timeout: 15000, env: { ...process.env, NODE_OPTIONS: `--import=${preload}` } });
    assert.equal(killed.signal, "SIGKILL", JSON.stringify({status:killed.status,stderr:killed.stderr}));
    const after = readStoredProjectProfile(root);
    assert.notEqual(after.sha256, before.sha256);
    const lock = join(root, ".git/automation-runtime/locks/queue.transaction.lock");
    assert.equal(existsSync(lock), true);
    assert.equal(recoverLock(lock), true);
    const reopened = spawnSync(process.execPath, [cli, "project-profile", "show", root],
      { encoding: "utf8", timeout: 15000 });
    assert.equal(reopened.status, 0, reopened.stderr);
    assert.equal(JSON.parse(reopened.stdout).sha256, after.sha256);
    assert.equal(refreshProjectProfile(options).status, "unchanged");
  });
});
