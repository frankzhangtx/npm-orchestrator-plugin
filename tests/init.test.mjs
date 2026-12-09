import { runtimeOutput } from "./runtime-fixture.mjs";
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import test from "node:test";

import { parse } from "jsonc-parser";

import {
  COMMIT_MESSAGE_PREFIX_RELATIVE_PATH,
  INSTALLATION_CONTROL_DIRECTORY,
  INSTALLATION_MANIFEST_RELATIVE_PATH,
  INITIAL_COMMIT_MESSAGE_PREFIX_CONTENT,
  INITIAL_WORKTREE_ALLOWLIST_CONTENT,
  ORCHESTRATOR_PLUGIN_REFERENCE,
  WORKTREE_ALLOWLIST_RELATIVE_PATH,
  InstallationManifestError,
  ProjectInitializationError,
  detectAndroidProject,
  planProjectInitialization,
  previewProjectInitializationConflicts,
  readInstallationManifest,
  runProjectInitialization,
  runProjectUninstall,
  verifyInstallationIntegrity,
} from "../dist/index.js";

const preparedAt = "2026-08-24T09:00:00.000Z";
const installedAt = "2026-08-24T09:05:00.000Z";

function writeFixtureFile(root, relativePath, content, mode) {
  const path = join(root, relativePath);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  if (mode !== undefined) {
    chmodSync(path, mode);
  }
  return path;
}

function addWrapper(root) {
  writeFixtureFile(root, "gradlew", "#!/bin/sh\n", 0o755);
  writeFixtureFile(
    root,
    "gradle/wrapper/gradle-wrapper.properties",
    "distributionUrl=fixture\n",
  );
}

function createKotlinFixture() {
  const root = mkdtempSync(join(tmpdir(), "orchestrator-init-kotlin-"));
  mkdirSync(join(root, ".git"));
  writeFixtureFile(
    root,
    "settings.gradle.kts",
    'rootProject.name = "Init Kotlin"\ninclude(":mobile")\nproject(":mobile").projectDir = file("clients/mobile")\n',
  );
  writeFixtureFile(
    root,
    "clients/mobile/build.gradle.kts",
    'plugins { id("com.android.application") }\nandroid {\n    namespace = "dev.init.kotlin"\n    defaultConfig { applicationId = "dev.init.kotlin" }\n}\n',
  );
  addWrapper(root);
  return root;
}

function createGroovyFixture() {
  const root = mkdtempSync(join(tmpdir(), "orchestrator-init-groovy-"));
  mkdirSync(join(root, ".git"));
  writeFixtureFile(
    root,
    "settings.gradle",
    "rootProject.name = 'Init Groovy'\ninclude ':app'\nproject(':app').projectDir = file('android-app')\n",
  );
  writeFixtureFile(
    root,
    "android-app/build.gradle",
    "apply plugin: 'com.android.application'\nandroid {\n    namespace 'dev.init.groovy'\n    defaultConfig { applicationId 'dev.init.groovy' }\n}\n",
  );
  addWrapper(root);
  return root;
}

function createMultiApplicationFixture() {
  const root = mkdtempSync(join(tmpdir(), "orchestrator-init-multi-"));
  mkdirSync(join(root, ".git"));
  writeFixtureFile(
    root,
    "settings.gradle.kts",
    'rootProject.name = "Init Multi"\ninclude(":phone", ":tablet")\n',
  );
  writeFixtureFile(
    root,
    "phone/build.gradle.kts",
    'plugins { id("com.android.application") }\nandroid { namespace = "dev.init.phone" }\n',
  );
  writeFixtureFile(
    root,
    "tablet/build.gradle.kts",
    'plugins { id("com.android.application") }\nandroid { namespace = "dev.init.tablet" }\n',
  );
  addWrapper(root);
  return root;
}

function commandResult(status, stdout = "", stderr = "", error = null) {
  return { status, stdout, stderr, error };
}

function runtimeModuleLine(
  gradlePath,
  directory,
  buildFile,
  pluginId,
  namespace,
) {
  const fields = [
    gradlePath,
    directory,
    buildFile,
    pluginId,
    namespace,
    "",
  ].map((value) => Buffer.from(value, "utf8").toString("base64"));
  return `OPENCODE_ANDROID_ORCHESTRATOR_MODULE=${fields.join(",")}`;
}

function gradleDiscoveryOutput() {
  return ["mobile", "app", "phone", "tablet"]
    .flatMap((module) => [
      `OPENCODE_ANDROID_ORCHESTRATOR_TASK=:${module}:assembleDebug`,
      `OPENCODE_ANDROID_ORCHESTRATOR_TASK=:${module}:connectedDebugAndroidTest`,
      `OPENCODE_ANDROID_ORCHESTRATOR_TASK=:${module}:lint`,
      `OPENCODE_ANDROID_ORCHESTRATOR_TASK=:${module}:testDebugUnitTest`,
    ])
    .join("\n");
}

function successfulRunner(calls = []) {
  return (executable, args, options) => {
    calls.push({ executable, args: [...args], options });
    if (executable === "opencode" && args.length === 1 && args[0] === "--version") {
      return commandResult(0, "1.14.22\n");
    }
    if (args.length === 1 && ["--version", "-version"].includes(args[0])) {
      return commandResult(0, `${executable} fixture version\n`);
    }
    if (executable.endsWith("gradlew") && args[0] === "help") {
      if (args.some(arg => arg.endsWith("runtime.init.gradle"))) return commandResult(0, runtimeOutput);
      return commandResult(0, `${gradleDiscoveryOutput()}\n`);
    }
    if (executable.endsWith("scripts/automation/tests/run-tests.sh")) {
      return commandResult(0, "ok 46 - fixture\n1..46\n");
    }
    if (executable.endsWith("scripts/automation/shadow-run.sh")) {
      return commandResult(
        0,
        `${JSON.stringify({ mutationPerformed: false })}\n`,
      );
    }
    return commandResult(1, "", `unexpected command: ${executable}`);
  };
}

function initOptions(runner, installationId) {
  return {
    processRunner: runner,
    androidSdkDirectory: tmpdir(),
    installationId,
    preparedAt,
    installedAt,
  };
}

test("plans and installs all managed resources in a Kotlin DSL project", () => {
  const root = createKotlinFixture();
  try {
    const originalAgents = "# Existing project rules\n\nKeep this section.\n";
    const originalOpenCode = '{\n  // keep this setting\n  "theme": "system",\n}\n';
    writeFixtureFile(root, "AGENTS.md", originalAgents, 0o644);
    writeFixtureFile(root, "opencode.jsonc", originalOpenCode, 0o600);
    const calls = [];
    const runner = successfulRunner(calls);

    const plan = planProjectInitialization(
      join(root, "clients/mobile"),
      initOptions(runner, "init-kotlin-plan-001"),
    );
    assert.equal(plan.targetDirectory, root);
    assert.equal(plan.installation.files.length, 72);
    assert.equal(
      existsSync(join(root, WORKTREE_ALLOWLIST_RELATIVE_PATH)),
      false,
      "planning must not create the worktree allowlist",
    );
    assert.equal(
      existsSync(join(root, COMMIT_MESSAGE_PREFIX_RELATIVE_PATH)),
      false,
      "planning must not create the commit-message prefix file",
    );
    assert.equal(
      existsSync(join(root, INSTALLATION_CONTROL_DIRECTORY)),
      false,
      "planning must be read-only",
    );

    const result = runProjectInitialization(
      join(root, "clients/mobile"),
      initOptions(runner, "init-kotlin-001"),
    );

    assert.equal(result.status, "installed");
    assert.equal(result.targetDirectory, root);
    assert.equal(result.moduleScope, "all");
    assert.equal(result.primaryModule, ":mobile");
    assert.equal(result.managedFileCount, 72);
    assert.equal(result.writtenFileCount, 72);
    assert.equal(result.reusedFileCount, 0);
    assert.equal(result.worktreeAllowlistStatus, "created");
    assert.equal(result.commitMessagePrefixStatus, "created-unconfigured");
    assert.equal(
      result.commitMessagePrefixPath,
      join(root, COMMIT_MESSAGE_PREFIX_RELATIVE_PATH),
    );
    assert.equal(
      readFileSync(join(root, COMMIT_MESSAGE_PREFIX_RELATIVE_PATH), "utf8"),
      INITIAL_COMMIT_MESSAGE_PREFIX_CONTENT,
    );
    assert.equal(
      result.worktreeAllowlistPath,
      join(root, WORKTREE_ALLOWLIST_RELATIVE_PATH),
    );
    assert.equal(
      readFileSync(join(root, WORKTREE_ALLOWLIST_RELATIVE_PATH), "utf8"),
      INITIAL_WORKTREE_ALLOWLIST_CONTENT,
    );
    assert.equal(
      result.manifest.files.some(
        ({ path }) => path === WORKTREE_ALLOWLIST_RELATIVE_PATH,
      ),
      false,
      "the human-maintained allowlist must remain outside managed-file hashes",
    );
    assert.equal(
      result.manifest.files.some(
        ({ path }) => path === COMMIT_MESSAGE_PREFIX_RELATIVE_PATH,
      ),
      false,
      "the human-maintained commit prefix must remain outside managed-file hashes",
    );
    assert.equal(result.doctor.ok, true);
    assert.equal(result.verification.ok, true);
    assert.deepEqual(
      result.verification.checks.map(({ id, status }) => ({ id, status })),
      [
        { id: "automation-tests", status: "pass" },
        { id: "shadow-run", status: "pass" },
      ],
    );

    const automationConfig = JSON.parse(
      readFileSync(join(root, "automation/config.json"), "utf8"),
    );
    assert.equal(automationConfig.androidProject.name, "Init Kotlin");
    assert.equal(automationConfig.schemaVersion, 6);
    assert.equal(automationConfig.workspaceStrategy, "isolatedWorktree");
    assert.equal(automationConfig.commitMessagePrefixMode, "required");
    assert.equal(automationConfig.androidProject.moduleScope, "all");
    assert.equal(automationConfig.androidProject.primaryModule, ":mobile");
    assert.equal(automationConfig.lintEnabled, false);
    assert.equal(automationConfig.unitTestsEnabled, true);
    assert.equal(automationConfig.longCommandTimeoutMs, 1_800_000);
    assert.deepEqual(automationConfig.androidProject.productionPaths, [
      "clients/mobile/src/main/**",
    ]);
    assert.deepEqual(automationConfig.gradleVerification, {
      fullUnitTestTasks: ["testDebugUnitTest"],
      focusedTestTasks: [":mobile:testDebugUnitTest"],
      assembleTasks: ["assembleDebug"],
      lintTasks: ["lint"],
      deviceTestTasks: ["connectedDebugAndroidTest"],
    });
    const taskExample = JSON.parse(
      readFileSync(
        join(root, "automation/tasks/TASK-TEMPLATE.json.example"),
        "utf8",
      ),
    );
    assert.deepEqual(taskExample.targetTests, [
      {
        gradleTask: ":mobile:testDebugUnitTest",
        filter: "dev.init.kotlin.ReplaceWithFocusedTest",
      },
    ]);

    const agents = readFileSync(join(root, "AGENTS.md"), "utf8");
    assert.ok(agents.startsWith(originalAgents + "\n"));
    assert.match(agents, /opencode-android-orchestrator:begin/);
    const openCode = readFileSync(join(root, "opencode.jsonc"), "utf8");
    assert.match(openCode, /\/\/ keep this setting/);
    assert.deepEqual(parse(openCode).plugin, [ORCHESTRATOR_PLUGIN_REFERENCE]);
    assert.equal(
      lstatSync(join(root, "scripts/automation/preflight.sh")).mode & 0o777,
      0o755,
    );
    assert.equal(
      lstatSync(join(root, "scripts/automation/tests/run-tests.sh")).mode & 0o777,
      0o755,
    );
    assert.equal(readInstallationManifest(root).installation.state, "installed");
    assert.equal(verifyInstallationIntegrity(root).ok, true);
    assert.equal(calls.length, 10);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("manual V3 conflicts require exact preview and preserve originals through uninstall", () => {
  const root = createKotlinFixture();
  try {
    const manualCommand = "manual command\n";
    const manualConfig = '{"schemaVersion":3,"tasksDirectory":"automation/tasks"}\n';
    const historicalTask = '{"id":"TASK-OLD","status":"completed"}\n';
    writeFixtureFile(root, ".opencode/commands/change.md", manualCommand);
    writeFixtureFile(root, "automation/config.json", manualConfig);
    writeFixtureFile(root, "automation/tasks/TASK-OLD.json", historicalTask);
    execFileSync("git", ["init", "-q"], { cwd: root });
    execFileSync("git", ["add", "."], { cwd: root });
    execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Manual V3 baseline"], { cwd: root });
    const options = initOptions(successfulRunner(), "init-migration-001");
    const preview = previewProjectInitializationConflicts(root, options);
    assert.deepEqual(preview.conflicts.map((conflict) => conflict.path), [
      ".opencode/commands/change.md", "automation/config.json",
    ]);
    assert.throws(
      () => runProjectInitialization(root, options),
      (error) => error instanceof InstallationManifestError && error.code === "FILE_CONFLICT",
    );
    const installed = runProjectInitialization(root, {
      ...options,
      acceptedConflicts: preview.conflicts,
    });
    assert.equal(installed.status, "installed");
    assert.equal(readFileSync(join(root, "automation/tasks/TASK-OLD.json"), "utf8"), historicalTask);
    assert.equal(readFileSync(join(installed.backupDirectory, ".opencode/commands/change.md"), "utf8"), manualCommand);
    assert.equal(readFileSync(join(installed.backupDirectory, "automation/config.json"), "utf8"), manualConfig);
    const uninstalled = runProjectUninstall(root);
    assert.equal(uninstalled.status, "uninstalled");
    assert.equal(readFileSync(join(root, ".opencode/commands/change.md"), "utf8"), manualCommand);
    assert.equal(readFileSync(join(root, "automation/config.json"), "utf8"), manualConfig);
    assert.equal(readFileSync(join(root, "automation/tasks/TASK-OLD.json"), "utf8"), historicalTask);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("initialization honors an explicitly disabled commit-prefix policy", () => {
  const root = createKotlinFixture();
  try {
    const options = {
      ...initOptions(successfulRunner(), "init-prefix-disabled-001"),
      commitMessagePrefixMode: "disabled",
    };
    const result = runProjectInitialization(root, options);
    const repeated = runProjectInitialization(root, options);
    const config = JSON.parse(
      readFileSync(join(root, "automation/config.json"), "utf8"),
    );

    assert.equal(result.status, "installed");
    assert.equal(result.commitMessagePrefixStatus, "disabled");
    assert.equal(repeated.status, "already-installed");
    assert.equal(repeated.commitMessagePrefixStatus, "disabled");
    assert.equal(config.commitMessagePrefixMode, "disabled");
    assert.equal(
      existsSync(join(root, COMMIT_MESSAGE_PREFIX_RELATIVE_PATH)),
      false,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("installs a multi-application project in all-module mode without primary selection", () => {
  const root = createMultiApplicationFixture();
  try {
    const result = runProjectInitialization(
      root,
      initOptions(successfulRunner(), "init-multi-001"),
    );
    const taskExample = JSON.parse(
      readFileSync(
        join(root, "automation/tasks/TASK-TEMPLATE.json.example"),
        "utf8",
      ),
    );

    assert.equal(result.status, "installed");
    assert.equal(result.moduleScope, "all");
    assert.equal(result.primaryModule, ":phone");
    assert.ok(taskExample.allowedPaths.includes("phone/src/main/**"));
    assert.ok(taskExample.allowedPaths.includes("tablet/src/main/**"));
    assert.ok(taskExample.allowedPaths.includes("phone/src/test/**"));
    assert.ok(taskExample.allowedPaths.includes("tablet/src/androidTest/**"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("init renders runtime-discovered dynamic modules and their focused tasks", () => {
  const root = createKotlinFixture();
  try {
    writeFileSync(
      join(root, "clients/mobile/build.gradle.kts"),
      'plugins { id("company.android.application") }\n',
    );
    writeFixtureFile(
      root,
      "component_me/build.gradle.kts",
      'plugins { id("company.android.library") }\n',
    );
    writeFileSync(
      join(root, "settings.gradle.kts"),
      [
        readFileSync(join(root, "settings.gradle.kts"), "utf8").trimEnd(),
        'val dynamicModule = ":component_me"',
        "include(dynamicModule)",
        "",
      ].join("\n"),
    );
    assert.equal(detectAndroidProject(root).modules.length, 0);
    const baseRunner = successfulRunner();
    const runner = (executable, args, options) => {
      if (executable.endsWith("gradlew") && args[0] === "help") {
      if (args.some(arg => arg.endsWith("runtime.init.gradle"))) return commandResult(0, runtimeOutput);
        return commandResult(
          0,
          [
            runtimeModuleLine(
              ":mobile",
              join(root, "clients/mobile"),
              join(root, "clients/mobile/build.gradle.kts"),
              "com.android.application",
              "dev.init.kotlin",
            ),
            runtimeModuleLine(
              ":component_me",
              join(root, "component_me"),
              join(root, "component_me/build.gradle.kts"),
              "com.android.library",
              "dev.init.component_me",
            ),
            ...[":mobile", ":component_me"].flatMap((module) => [
              `OPENCODE_ANDROID_ORCHESTRATOR_TASK=${module}:assembleDebug`,
              `OPENCODE_ANDROID_ORCHESTRATOR_TASK=${module}:connectedDebugAndroidTest`,
              `OPENCODE_ANDROID_ORCHESTRATOR_TASK=${module}:lint`,
              `OPENCODE_ANDROID_ORCHESTRATOR_TASK=${module}:testDebugUnitTest`,
            ]),
            "",
          ].join("\n"),
        );
      }
      return baseRunner(executable, args, options);
    };

    const result = runProjectInitialization(
      root,
      initOptions(runner, "init-runtime-modules-001"),
    );
    const config = JSON.parse(
      readFileSync(join(root, "automation/config.json"), "utf8"),
    );

    assert.equal(result.status, "installed");
    assert.equal(result.doctor.ok, true);
    assert.deepEqual(
      config.androidProject.modules.map(({ gradlePath }) => gradlePath),
      [":component_me", ":mobile"],
    );
    assert.ok(
      config.androidProject.productionPaths.includes(
        "component_me/src/main/**",
      ),
    );
    assert.ok(
      config.gradleVerification.focusedTestTasks.includes(
        ":component_me:testDebugUnitTest",
      ),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("repeated init is byte-idempotent for an unchanged installation", () => {
  const root = createKotlinFixture();
  try {
    const calls = [];
    const runner = successfulRunner(calls);
    const options = initOptions(runner, "init-idempotent-001");
    const first = runProjectInitialization(root, options);
    const manifestBefore = readFileSync(
      join(root, INSTALLATION_MANIFEST_RELATIVE_PATH),
      "utf8",
    );
    const configBefore = readFileSync(join(root, "automation/config.json"));
    const customAllowlist = "local/operator-note.txt\n";
    const customCommitPrefix = "本周迭代\n";
    writeFileSync(
      join(root, WORKTREE_ALLOWLIST_RELATIVE_PATH),
      customAllowlist,
    );
    writeFileSync(
      join(root, COMMIT_MESSAGE_PREFIX_RELATIVE_PATH),
      customCommitPrefix,
    );

    const repeated = runProjectInitialization(root, options);

    assert.equal(first.status, "installed");
    assert.equal(repeated.status, "already-installed");
    assert.equal(repeated.writtenFileCount, 0);
    assert.equal(repeated.reusedFileCount, 72);
    assert.equal(repeated.worktreeAllowlistStatus, "existing");
    assert.equal(repeated.commitMessagePrefixStatus, "existing-configured");
    assert.equal(
      readFileSync(join(root, WORKTREE_ALLOWLIST_RELATIVE_PATH), "utf8"),
      customAllowlist,
      "repeated init must preserve human-maintained entries",
    );
    assert.equal(
      readFileSync(join(root, COMMIT_MESSAGE_PREFIX_RELATIVE_PATH), "utf8"),
      customCommitPrefix,
      "repeated init must preserve the human-maintained commit prefix",
    );
    assert.equal(
      readFileSync(join(root, INSTALLATION_MANIFEST_RELATIVE_PATH), "utf8"),
      manifestBefore,
    );
    assert.deepEqual(
      readFileSync(join(root, "automation/config.json")),
      configBefore,
    );
    assert.equal(calls.length, 20, "prerequisites, discovery, and verifiers run each time");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("init preserves a pre-existing regular worktree allowlist", () => {
  const root = createKotlinFixture();
  try {
    const existingContent = "config/developer-overrides.json\n";
    writeFixtureFile(
      root,
      WORKTREE_ALLOWLIST_RELATIVE_PATH,
      existingContent,
      0o600,
    );

    const result = runProjectInitialization(
      root,
      initOptions(successfulRunner(), "init-existing-allowlist-001"),
    );

    assert.equal(result.status, "installed");
    assert.equal(result.worktreeAllowlistStatus, "existing");
    assert.equal(
      readFileSync(join(root, WORKTREE_ALLOWLIST_RELATIVE_PATH), "utf8"),
      existingContent,
    );
    assert.equal(
      lstatSync(join(root, WORKTREE_ALLOWLIST_RELATIVE_PATH)).mode & 0o777,
      0o600,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("init rejects a non-regular worktree allowlist before installation writes", () => {
  const root = createKotlinFixture();
  try {
    mkdirSync(join(root, WORKTREE_ALLOWLIST_RELATIVE_PATH));

    assert.throws(
      () =>
        runProjectInitialization(
          root,
          initOptions(successfulRunner(), "init-invalid-allowlist-001"),
        ),
      (error) =>
        error instanceof ProjectInitializationError &&
        error.code === "WORKTREE_ALLOWLIST_INVALID",
    );
    assert.equal(existsSync(join(root, INSTALLATION_CONTROL_DIRECTORY)), false);
    assert.equal(existsSync(join(root, ".opencode")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("installs dynamic resources in a Groovy DSL project", () => {
  const root = createGroovyFixture();
  try {
    const result = runProjectInitialization(
      root,
      initOptions(successfulRunner(), "init-groovy-001"),
    );
    const config = JSON.parse(
      readFileSync(join(root, "automation/config.json"), "utf8"),
    );

    assert.equal(result.status, "installed");
    assert.equal(result.moduleScope, "all");
    assert.equal(result.primaryModule, ":app");
    assert.equal(config.androidProject.gradleDsl, "groovy");
    assert.equal(config.androidProject.modules[0].directory, "android-app");
    assert.deepEqual(config.androidProject.testPaths, [
      "android-app/src/test/**",
      "android-app/src/androidTest/**",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("init fails dependency checks before creating installation state", () => {
  const root = createKotlinFixture();
  try {
    const baseRunner = successfulRunner();
    const runner = (executable, args, options) =>
      executable === "java"
        ? commandResult(null, "", "", "java fixture is missing")
        : baseRunner(executable, args, options);

    assert.throws(
      () =>
        runProjectInitialization(
          root,
          initOptions(runner, "init-dependency-failure-001"),
        ),
      (error) =>
        error instanceof ProjectInitializationError &&
        error.code === "DOCTOR_FAILED" &&
        error.details.some((detail) => detail.includes("Java command")),
    );
    assert.equal(existsSync(join(root, INSTALLATION_CONTROL_DIRECTORY)), false);
    assert.equal(existsSync(join(root, ".opencode")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("init stops on a template conflict before creating control state", () => {
  const root = createKotlinFixture();
  try {
    const userContent = "user-owned agent\n";
    writeFixtureFile(
      root,
      ".opencode/agents/scheduled-coder.md",
      userContent,
      0o644,
    );
    const calls = [];

    assert.throws(
      () =>
        runProjectInitialization(
          root,
          initOptions(successfulRunner(calls), "init-conflict-001"),
        ),
      (error) =>
        error instanceof InstallationManifestError &&
        error.code === "FILE_CONFLICT",
    );
    assert.equal(
      readFileSync(
        join(root, ".opencode/agents/scheduled-coder.md"),
        "utf8",
      ),
      userContent,
    );
    assert.equal(existsSync(join(root, ".opencode/commands")), false);
    assert.equal(existsSync(join(root, INSTALLATION_CONTROL_DIRECTORY)), false);
    assert.equal(calls.length, 8, "only prerequisites and task discovery run");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("init restores original files when post-install verification fails", () => {
  const root = createKotlinFixture();
  try {
    const originalAgents = "# User rules\n";
    const originalOpenCode = '{ "theme": "system" }\n';
    writeFixtureFile(root, "AGENTS.md", originalAgents, 0o644);
    writeFixtureFile(root, "opencode.json", originalOpenCode, 0o600);
    const runner = (executable, args, options) => {
      if (executable === "opencode" && args.length === 1 && args[0] === "--version") {
        return commandResult(0, "1.15.13\n");
      }
      if (args.length === 1 && ["--version", "-version"].includes(args[0])) {
        return commandResult(0, `${executable} fixture version\n`);
      }
      if (executable.endsWith("gradlew") && args[0] === "help") {
      if (args.some(arg => arg.endsWith("runtime.init.gradle"))) return commandResult(0, runtimeOutput);
        return commandResult(0, `${gradleDiscoveryOutput()}\n`);
      }
      if (executable.endsWith("scripts/automation/tests/run-tests.sh")) {
        return commandResult(1, "not ok 1 - fixture\n", "fixture failure\n");
      }
      if (executable.endsWith("scripts/automation/shadow-run.sh")) {
        return commandResult(
          0,
          `${JSON.stringify({ mutationPerformed: false })}\n`,
        );
      }
      return commandResult(1, "", `unexpected command in ${options.cwd}`);
    };

    assert.throws(
      () =>
        runProjectInitialization(
          root,
          initOptions(runner, "init-verification-failure-001"),
        ),
      (error) =>
        error instanceof ProjectInitializationError &&
        error.code === "POST_INSTALL_VERIFICATION_FAILED",
    );

    assert.equal(readFileSync(join(root, "AGENTS.md"), "utf8"), originalAgents);
    assert.equal(
      readFileSync(join(root, "opencode.json"), "utf8"),
      originalOpenCode,
    );
    assert.equal(existsSync(join(root, ".opencode")), false);
    assert.equal(existsSync(join(root, "automation")), false);
    assert.equal(
      existsSync(join(root, COMMIT_MESSAGE_PREFIX_RELATIVE_PATH)),
      false,
      "the init-created commit prefix must roll back with a failed installation",
    );
    assert.equal(existsSync(join(root, "scripts")), false);
    assert.equal(existsSync(join(root, "docs")), false);
    assert.equal(
      existsSync(join(root, WORKTREE_ALLOWLIST_RELATIVE_PATH)),
      false,
      "the init-created allowlist must roll back with a failed installation",
    );
    assert.equal(
      existsSync(join(root, INSTALLATION_MANIFEST_RELATIVE_PATH)),
      false,
    );
    assert.equal(
      existsSync(
        join(
          root,
          ".automation-plugin/history/init-verification-failure-001.rolled-back.json",
        ),
      ),
      true,
    );
    assert.equal(
      existsSync(
        join(
          root,
          ".automation-plugin/backups/init-verification-failure-001/AGENTS.md",
        ),
      ),
      true,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
