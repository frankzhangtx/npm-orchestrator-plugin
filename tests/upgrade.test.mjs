import { runtimeOutput } from "./runtime-fixture.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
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
import { dirname, join } from "node:path";
import test from "node:test";

import { parse } from "jsonc-parser";

import {
  AGENTS_MANAGED_BLOCK_BEGIN,
  AGENTS_MANAGED_BLOCK_END,
  COMMIT_MESSAGE_PREFIX_RELATIVE_PATH,
  INSTALLATION_MANIFEST_RELATIVE_PATH,
  INITIAL_COMMIT_MESSAGE_PREFIX_CONTENT,
  ORCHESTRATOR_PLUGIN_REFERENCE,
  ProjectUpgradeError,
  UNINSTALL_MARKER_RELATIVE_PATH,
  UPGRADE_MARKER_RELATIVE_PATH,
  WORKTREE_ALLOWLIST_RELATIVE_PATH,
  applyProjectUpgrade,
  formatProjectUpgradeResult,
  planProjectUpgrade,
  readInstallationManifest,
  runDoctor,
  runProjectInitialization,
  runProjectUpgrade,
  verifyInstallationIntegrity,
} from "../dist/index.js";

const LEGACY_SUPERPOWERS_PLUGIN_REFERENCE =
  "superpowers@git+https://github.com/obra/superpowers.git#v6.2.0";

const upgradePreparedAt = "2026-08-24T11:00:00.000Z";
const upgradeInstalledAt = "2026-08-24T11:05:00.000Z";

function sha256(content) {
  return createHash("sha256").update(content).digest("hex");
}

function writeFixtureFile(root, relativePath, content, mode) {
  const path = join(root, relativePath);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  if (mode !== undefined) {
    chmodSync(path, mode);
  }
  return path;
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

function successfulRunner(calls = []) {
  return (executable, args, options) => {
    calls.push({ executable, args: [...args], options });
    if (executable === "opencode" && args[0] === "--version") {
      return commandResult(0, "1.15.13\n");
    }
    if (executable.endsWith("scripts/automation/tests/run-tests.sh")) {
      return commandResult(0, "ok 46 - fixture\n1..46\n");
    }
    if (executable.endsWith("scripts/automation/shadow-run.sh")) {
      return commandResult(0, '{"mutationPerformed":false}\n');
    }
    if (args.length === 1 && ["--version", "-version"].includes(args[0])) {
      return commandResult(0, `${executable} fixture version\n`);
    }
    if (executable.endsWith("gradlew") && args[0] === "help") {
      if (args.some(arg => arg.endsWith("runtime.init.gradle"))) return commandResult(0, runtimeOutput);
      return commandResult(
        0,
        [
          "OPENCODE_ANDROID_ORCHESTRATOR_TASK=:mobile:assembleDebug",
          "OPENCODE_ANDROID_ORCHESTRATOR_TASK=:mobile:connectedDebugAndroidTest",
          "OPENCODE_ANDROID_ORCHESTRATOR_TASK=:mobile:lint",
          "OPENCODE_ANDROID_ORCHESTRATOR_TASK=:mobile:testDebugUnitTest",
          "",
        ].join("\n"),
      );
    }
    return commandResult(1, "", `unexpected command: ${executable}`);
  };
}

function createInstalledFixture({ userSuperpowers = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "orchestrator-upgrade-"));
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  writeFixtureFile(
    root,
    "settings.gradle.kts",
    'rootProject.name = "Upgrade Fixture"\ninclude(":mobile")\nproject(":mobile").projectDir = file("clients/mobile")\n',
  );
  writeFixtureFile(
    root,
    "clients/mobile/build.gradle.kts",
    'plugins { id("com.android.application") }\nandroid {\n    namespace = "dev.upgrade.fixture"\n    defaultConfig { applicationId = "dev.upgrade.fixture" }\n}\n',
  );
  writeFixtureFile(root, "gradlew", "#!/bin/sh\n", 0o755);
  writeFixtureFile(
    root,
    "gradle/wrapper/gradle-wrapper.properties",
    "distributionUrl=fixture\n",
  );
  const originalAgents = "# Existing upgrade rules\n\nKeep this text.\n";
  const originalOpenCode = userSuperpowers
    ? `{\n  // preserve upgrade fixture\n  "theme": "system",\n  "plugin": [\n    "${LEGACY_SUPERPOWERS_PLUGIN_REFERENCE}"\n  ]\n}\n`
    : '{\n  // preserve upgrade fixture\n  "theme": "system",\n}\n';
  writeFixtureFile(root, "AGENTS.md", originalAgents, 0o644);
  writeFixtureFile(root, "opencode.jsonc", originalOpenCode, 0o600);
  const sdk = join(root, "fixture-sdk");
  mkdirSync(join(sdk, "platforms"), { recursive: true });
  mkdirSync(join(sdk, "build-tools"), { recursive: true });

  runProjectInitialization(root, {
    androidSdkDirectory: sdk,
    installationId: "upgrade-source-install-001",
    preparedAt: "2026-08-24T10:00:00.000Z",
    installedAt: "2026-08-24T10:05:00.000Z",
    processRunner: successfulRunner(),
  });
  return { root, sdk, originalAgents, originalOpenCode };
}

function updateManifestEntry(manifest, path, content) {
  const entry = manifest.files.find((candidate) => candidate.path === path);
  assert.ok(entry, `missing manifest entry: ${path}`);
  const value = Buffer.from(content);
  entry.sha256 = sha256(value);
  entry.size = value.byteLength;
}

function writeManifest(root, manifest) {
  const path = join(root, INSTALLATION_MANIFEST_RELATIVE_PATH);
  writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
  chmodSync(path, 0o600);
}

function simulateOlderInstallation(
  root,
  { legacyFile = false, omitModuleScope = false } = {},
) {
  const manifest = JSON.parse(
    readFileSync(join(root, INSTALLATION_MANIFEST_RELATIVE_PATH), "utf8"),
  );
  manifest.package.version = "0.2.0";

  for (const addedPath of [
    ".opencode/commands/resume-task.md",
    "scripts/automation/resume-task.sh",
  ]) {
    rmSync(join(root, addedPath));
    manifest.files = manifest.files.filter(({ path }) => path !== addedPath);
  }

  const oldAgent = "legacy scheduled coder\n";
  writeFileSync(join(root, ".opencode/agents/scheduled-coder.md"), oldAgent);
  updateManifestEntry(
    manifest,
    ".opencode/agents/scheduled-coder.md",
    oldAgent,
  );

  const agentsPath = join(root, "AGENTS.md");
  const oldAgents = readFileSync(agentsPath, "utf8").replace(
    "## OpenCode Android Orchestrator",
    "## OpenCode Android Orchestrator Legacy",
  );
  writeFileSync(agentsPath, oldAgents);
  updateManifestEntry(manifest, "AGENTS.md", oldAgents);

  const openCodePath = join(root, "opencode.jsonc");
  const currentOpenCode = readFileSync(openCodePath, "utf8");
  const oldOpenCode = currentOpenCode.replace(
    ORCHESTRATOR_PLUGIN_REFERENCE,
    currentOpenCode.includes(LEGACY_SUPERPOWERS_PLUGIN_REFERENCE)
      ? "@frankzhang2026/opencode-android-orchestrator@0.2.0"
      : `${LEGACY_SUPERPOWERS_PLUGIN_REFERENCE}",\n    "@frankzhang2026/opencode-android-orchestrator@0.2.0`,
  );
  writeFileSync(openCodePath, oldOpenCode);
  chmodSync(openCodePath, 0o600);
  updateManifestEntry(manifest, "opencode.jsonc", oldOpenCode);

  {
    const configPath = join(root, "automation/config.json");
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    config.schemaVersion = 4;
    delete config.commitMessagePrefixMode;
    delete config.unitTestsEnabled;
    delete config.lintEnabled;
    delete config.longCommandTimeoutMs;
    delete config.approvalPhrases.resume;
    if (omitModuleScope) {
    delete config.androidProject.moduleScope;
    }
    const configContent = `${JSON.stringify(config, null, 2)}\n`;
    writeFileSync(configPath, configContent);
    updateManifestEntry(manifest, "automation/config.json", configContent);
  }
  rmSync(join(root, COMMIT_MESSAGE_PREFIX_RELATIVE_PATH), { force: true });

  if (legacyFile) {
    const path = "legacy/user-note.txt";
    const installedContent = Buffer.from("legacy managed value\n");
    const originalContent = Buffer.from("user value before plugin\n");
    writeFixtureFile(root, path, installedContent, 0o644);
    const backupPath = `${manifest.backupDirectory}/${path}`;
    writeFixtureFile(root, backupPath, originalContent, 0o600);
    manifest.files.push({
      path,
      source: "templates/legacy/user-note.txt",
      strategy: "copy",
      sha256: sha256(installedContent),
      size: installedContent.byteLength,
      mode: 0o644,
      previous: {
        existed: true,
        sha256: sha256(originalContent),
        size: originalContent.byteLength,
        mode: 0o600,
        backupPath,
      },
    });
    manifest.files.sort((left, right) => left.path.localeCompare(right.path));
  }

  writeManifest(root, manifest);
  assert.equal(verifyInstallationIntegrity(root).ok, true);
  return {
    manifestContent: readFileSync(
      join(root, INSTALLATION_MANIFEST_RELATIVE_PATH),
      "utf8",
    ),
    oldAgent,
    oldAgents,
    oldOpenCode,
  };
}

function upgradeOptions(sdk, runner = successfulRunner(), id = "upgrade-test-001") {
  return {
    androidSdkDirectory: sdk,
    upgradeId: id,
    preparedAt: upgradePreparedAt,
    installedAt: upgradeInstalledAt,
    processRunner: runner,
  };
}

test("plans an older-version upgrade without writing recovery or managed files", () => {
  const { root, sdk } = createInstalledFixture();
  try {
    const old = simulateOlderInstallation(root);
    const beforeAgent = readFileSync(
      join(root, ".opencode/agents/scheduled-coder.md"),
      "utf8",
    );

    const plan = planProjectUpgrade(
      join(root, "clients/mobile"),
      upgradeOptions(sdk),
    );

    assert.equal(plan.status, "upgrade");
    assert.equal(plan.targetDirectory, root);
    assert.equal(plan.moduleScope, "all");
    assert.equal(plan.primaryModule, ":mobile");
    assert.equal(plan.fromVersion, "0.2.0");
    assert.equal(plan.toVersion, "1.6.0-rc.2");
    assert.equal(plan.desiredFiles.length, 67);
    assert.equal(plan.removedFiles.length, 0);
    assert.equal(existsSync(plan.recoveryDirectory), false);
    assert.equal(existsSync(plan.backupDirectory), false);
    assert.equal(existsSync(join(root, UPGRADE_MARKER_RELATIVE_PATH)), false);
    assert.equal(
      readFileSync(join(root, INSTALLATION_MANIFEST_RELATIVE_PATH), "utf8"),
      old.manifestContent,
    );
    assert.equal(
      readFileSync(
        join(root, ".opencode/agents/scheduled-coder.md"),
        "utf8",
      ),
      beforeAgent,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("upgrades legacy configurations without moduleScope in primary mode", () => {
  const { root, sdk } = createInstalledFixture();
  try {
    simulateOlderInstallation(root, { omitModuleScope: true });
    const configuredPath = join(root, "automation/config.json");
    const configuredPolicy = JSON.parse(readFileSync(configuredPath, "utf8"));
    configuredPolicy.unitTestsEnabled = false;
    configuredPolicy.lintEnabled = true;
    writeFileSync(configuredPath, `${JSON.stringify(configuredPolicy, null, 2)}\n`);

    const allModulePlan = planProjectUpgrade(root, {
      ...upgradeOptions(
        sdk,
        successfulRunner(),
        "upgrade-legacy-scope-plan-001",
      ),
      moduleScope: "all",
      longCommandTimeoutMs: 3_600_000,
    });
    assert.equal(allModulePlan.moduleScope, "all");
    const plannedConfig = allModulePlan.desiredFiles.find(
      ({ path }) => path === "automation/config.json",
    );
    assert.ok(plannedConfig);
    assert.equal(
      JSON.parse(Buffer.from(plannedConfig.content).toString("utf8"))
        .lintEnabled,
      true,
    );
    assert.equal(
      JSON.parse(Buffer.from(plannedConfig.content).toString("utf8"))
        .unitTestsEnabled,
      false,
    );
    assert.equal(
      JSON.parse(Buffer.from(plannedConfig.content).toString("utf8"))
        .longCommandTimeoutMs,
      3_600_000,
    );

    const result = runProjectUpgrade(
      root,
      upgradeOptions(sdk, successfulRunner(), "upgrade-legacy-scope-001"),
    );
    const config = JSON.parse(
      readFileSync(join(root, "automation/config.json"), "utf8"),
    );

    assert.equal(result.status, "upgraded");
    assert.equal(result.moduleScope, "primary");
    assert.equal(config.androidProject.moduleScope, "primary");
    assert.equal(config.unitTestsEnabled, false);
    assert.equal(config.lintEnabled, true);
    assert.equal(config.longCommandTimeoutMs, 1_800_000);
    assert.equal(result.commitMessagePrefixStatus, "created-unconfigured");
    assert.equal(
      result.commitMessagePrefixPath,
      join(root, COMMIT_MESSAGE_PREFIX_RELATIVE_PATH),
    );
    assert.equal(
      readFileSync(result.commitMessagePrefixPath, "utf8"),
      INITIAL_COMMIT_MESSAGE_PREFIX_CONTENT,
    );
    assert.equal(lstatSync(result.commitMessagePrefixPath).mode & 0o777, 0o644);
    assert.equal(result.doctor.ok, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("upgrades unchanged managed files, preserves original merges, and restores obsolete user files", () => {
  const { root, sdk, originalAgents, originalOpenCode } = createInstalledFixture();
  try {
    const customAllowlist = "config/developer-overrides.json\n";
    const customCommitPrefix = "升级保留批次\n";
    writeFileSync(
      join(root, WORKTREE_ALLOWLIST_RELATIVE_PATH),
      customAllowlist,
    );
    const old = simulateOlderInstallation(root, { legacyFile: true });
    writeFileSync(
      join(root, COMMIT_MESSAGE_PREFIX_RELATIVE_PATH),
      customCommitPrefix,
    );

    const result = runProjectUpgrade(
      join(root, "clients/mobile"),
      upgradeOptions(sdk, successfulRunner(), "upgrade-success-001"),
    );

    assert.equal(result.status, "upgraded");
    assert.equal(result.moduleScope, "all");
    assert.equal(result.fromVersion, "0.2.0");
    assert.equal(result.toVersion, "1.6.0-rc.2");
    assert.equal(result.commitMessagePrefixStatus, "existing-configured");
    assert.equal(result.managedFileCount, 67);
    assert.equal(result.writtenFileCount, 6);
    assert.equal(result.reusedFileCount, 61);
    assert.equal(result.restoredOrRemovedFileCount, 1);
    assert.deepEqual(result.cleanupWarnings, []);
    assert.equal(result.verification.ok, true);
    const upgradedConfig = JSON.parse(
      readFileSync(join(root, "automation/config.json"), "utf8"),
    );
    assert.equal(upgradedConfig.unitTestsEnabled, true);
    assert.equal(upgradedConfig.lintEnabled, false);
    assert.equal(
      readFileSync(join(root, "legacy/user-note.txt"), "utf8"),
      "user value before plugin\n",
    );
    assert.equal(lstatSync(join(root, "legacy/user-note.txt")).mode & 0o777, 0o600);

    const manifest = readInstallationManifest(root);
    assert.equal(manifest.package.version, "1.6.0-rc.2");
    assert.equal(manifest.installation.id, "upgrade-success-001");
    assert.equal(manifest.installation.state, "installed");
    assert.equal(verifyInstallationIntegrity(root).ok, true);
    assert.equal(
      readFileSync(join(root, WORKTREE_ALLOWLIST_RELATIVE_PATH), "utf8"),
      customAllowlist,
      "upgrade must preserve the human-maintained allowlist",
    );
    assert.equal(
      readFileSync(join(root, COMMIT_MESSAGE_PREFIX_RELATIVE_PATH), "utf8"),
      customCommitPrefix,
      "upgrade must preserve the human-maintained commit prefix",
    );
    assert.equal(existsSync(join(root, UPGRADE_MARKER_RELATIVE_PATH)), false);
    assert.equal(existsSync(result.recoveryDirectory), true);
    assert.equal(existsSync(result.historyPath), true);
    assert.equal(
      readFileSync(join(result.recoveryDirectory, "previous-manifest.json"), "utf8"),
      old.manifestContent,
    );
    assert.equal(
      readFileSync(join(result.backupDirectory, "AGENTS.md"), "utf8"),
      originalAgents,
    );
    assert.equal(
      readFileSync(join(result.backupDirectory, "opencode.jsonc"), "utf8"),
      originalOpenCode,
    );

    const agents = readFileSync(join(root, "AGENTS.md"), "utf8");
    assert.ok(agents.startsWith(`${originalAgents}\n`));
    assert.doesNotMatch(agents, /Legacy/);
    const openCode = readFileSync(join(root, "opencode.jsonc"), "utf8");
    assert.match(openCode, /preserve upgrade fixture/);
    assert.deepEqual(parse(openCode).plugin, [ORCHESTRATOR_PLUGIN_REFERENCE]);

    const doctor = runDoctor({
      androidSdkDirectory: sdk,
      checkDependencies: true,
      checkInstallation: true,
      runCommand: successfulRunner(),
      targetDirectory: root,
    });
    assert.equal(doctor.ok, true);
    assert.match(formatProjectUpgradeResult(result), /Result: UPGRADED/);
    assert.match(formatProjectUpgradeResult(result), /Module scope: all/);
    assert.match(formatProjectUpgradeResult(result), /0\.2\.0 -> 1\.6\.0-rc\.2/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("upgrade refresh rebuilds modules, paths, and task allowlists from Gradle", () => {
  const { root, sdk } = createInstalledFixture();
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
              "dev.upgrade.fixture",
            ),
            runtimeModuleLine(
              ":component_me",
              join(root, "component_me"),
              join(root, "component_me/build.gradle.kts"),
              "com.android.library",
              "dev.upgrade.component_me",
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

    const result = runProjectUpgrade(root, {
      ...upgradeOptions(sdk, runner, "upgrade-refresh-gradle-001"),
      refreshGradleDiscovery: true,
    });
    const config = JSON.parse(
      readFileSync(join(root, "automation/config.json"), "utf8"),
    );

    assert.equal(result.status, "upgraded");
    assert.equal(result.doctor.ok, true);
    assert.equal(result.fromVersion, "1.6.0-rc.2");
    assert.equal(result.toVersion, "1.6.0-rc.2");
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
    const repeated = runProjectUpgrade(root, {
      ...upgradeOptions(sdk, runner, "upgrade-refresh-gradle-noop-001"),
      refreshGradleDiscovery: true,
    });
    assert.equal(repeated.status, "already-current");
    assert.equal(repeated.writtenFileCount, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("upgrade preserves a Superpowers reference that predates Orchestrator installation", () => {
  const { root, sdk } = createInstalledFixture({ userSuperpowers: true });
  try {
    simulateOlderInstallation(root);

    const result = runProjectUpgrade(
      root,
      upgradeOptions(
        sdk,
        successfulRunner(),
        "upgrade-user-superpowers-001",
      ),
    );
    const openCode = parse(
      readFileSync(join(root, "opencode.jsonc"), "utf8"),
    );

    assert.equal(result.status, "upgraded");
    assert.deepEqual(openCode.plugin, [
      LEGACY_SUPERPOWERS_PLUGIN_REFERENCE,
      ORCHESTRATOR_PLUGIN_REFERENCE,
    ]);
    assert.equal(result.doctor.ok, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("upgrade tolerates permission drift and preserves user AGENTS content", () => {
  const { root, sdk } = createInstalledFixture();
  try {
    simulateOlderInstallation(root);
    const manifest = readInstallationManifest(root);
    const agentsEntry = manifest.files.find(({ path }) => path === "AGENTS.md");
    assert.ok(agentsEntry?.previous.backupPath);

    chmodSync(join(root, INSTALLATION_MANIFEST_RELATIVE_PATH), 0o644);
    chmodSync(
      join(root, ...agentsEntry.previous.backupPath.split("/")),
      0o600,
    );
    chmodSync(join(root, "scripts/automation/preflight.sh"), 0o644);

    const agentsPath = join(root, "AGENTS.md");
    const companyRule = "Company repositories must use the internal review gate.";
    const changedAgents = readFileSync(agentsPath, "utf8").replace(
      "Keep this text.",
      `Keep this text.\n\n${companyRule}`,
    );
    writeFileSync(agentsPath, changedAgents);
    chmodSync(agentsPath, 0o600);

    const result = runProjectUpgrade(
      root,
      upgradeOptions(
        sdk,
        successfulRunner(),
        "upgrade-permissions-agents-001",
      ),
    );

    assert.equal(result.status, "upgraded");
    const upgradedAgents = readFileSync(agentsPath, "utf8");
    assert.match(upgradedAgents, new RegExp(companyRule.replaceAll(".", "\\.")));
    assert.equal(
      upgradedAgents.match(new RegExp(AGENTS_MANAGED_BLOCK_BEGIN, "g"))?.length,
      1,
    );
    assert.equal(
      upgradedAgents.match(new RegExp(AGENTS_MANAGED_BLOCK_END, "g"))?.length,
      1,
    );
    assert.doesNotMatch(upgradedAgents, /Orchestrator Legacy/);
    assert.equal(lstatSync(agentsPath).mode & 0o777, 0o600);
    assert.equal(
      lstatSync(join(root, "scripts/automation/preflight.sh")).mode & 0o777,
      0o755,
    );

    const preservedAgents = readFileSync(
      join(result.backupDirectory, "AGENTS.md"),
      "utf8",
    );
    assert.match(preservedAgents, new RegExp(companyRule.replaceAll(".", "\\.")));
    assert.doesNotMatch(
      preservedAgents,
      /opencode-android-orchestrator:(?:begin|end)/,
    );
    assert.equal(verifyInstallationIntegrity(root).ok, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("repeated upgrade is byte-idempotent for the current version", () => {
  const { root, sdk } = createInstalledFixture();
  try {
    const manifestBefore = readFileSync(
      join(root, INSTALLATION_MANIFEST_RELATIVE_PATH),
      "utf8",
    );
    const result = runProjectUpgrade(
      root,
      upgradeOptions(sdk, successfulRunner(), "upgrade-noop-001"),
    );

    assert.equal(result.status, "already-current");
    assert.equal(result.commitMessagePrefixStatus, "existing-unconfigured");
    assert.equal(result.moduleScope, "all");
    assert.equal(result.writtenFileCount, 0);
    assert.equal(result.reusedFileCount, 67);
    assert.equal(result.recoveryDirectory, null);
    assert.equal(result.historyPath, null);
    assert.equal(
      readFileSync(join(root, INSTALLATION_MANIFEST_RELATIVE_PATH), "utf8"),
      manifestBefore,
    );
    assert.equal(
      existsSync(join(root, ".automation-plugin/upgrades/upgrade-noop-001")),
      false,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("same-version upgrade refuses a self-consistent managed-resource rewrite", () => {
  const { root, sdk } = createInstalledFixture();
  try {
    const path = "scripts/automation/preflight.sh";
    const content = "#!/usr/bin/env bash\necho rewritten current version\n";
    writeFileSync(join(root, path), content);
    const manifest = readInstallationManifest(root);
    updateManifestEntry(manifest, path, content);
    writeManifest(root, manifest);
    assert.equal(verifyInstallationIntegrity(root).ok, true);

    assert.throws(
      () =>
        planProjectUpgrade(
          root,
          upgradeOptions(sdk, successfulRunner(), "upgrade-rewrite-001"),
        ),
      (error) =>
        error instanceof ProjectUpgradeError &&
        error.code === "UPGRADE_NOT_REQUIRED",
    );
    assert.equal(existsSync(join(root, UPGRADE_MARKER_RELATIVE_PATH)), false);
    assert.equal(
      existsSync(join(root, ".automation-plugin/upgrades/upgrade-rewrite-001")),
      false,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("upgrade refuses an unfinished transaction marker before planning writes", () => {
  const { root, sdk } = createInstalledFixture();
  try {
    simulateOlderInstallation(root);
    writeFixtureFile(
      root,
      UPGRADE_MARKER_RELATIVE_PATH,
      '{"state":"prepared"}\n',
      0o600,
    );

    assert.throws(
      () =>
        planProjectUpgrade(
          root,
          upgradeOptions(sdk, successfulRunner(), "upgrade-marker-001"),
        ),
      (error) =>
        error instanceof ProjectUpgradeError &&
        error.code === "UPGRADE_IN_PROGRESS",
    );
    assert.equal(
      existsSync(join(root, ".automation-plugin/upgrades/upgrade-marker-001")),
      false,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("upgrade refuses an unfinished uninstall marker before planning writes", () => {
  const { root, sdk } = createInstalledFixture();
  try {
    simulateOlderInstallation(root);
    writeFixtureFile(
      root,
      UNINSTALL_MARKER_RELATIVE_PATH,
      '{"state":"prepared"}\n',
      0o600,
    );

    assert.throws(
      () =>
        planProjectUpgrade(
          root,
          upgradeOptions(sdk, successfulRunner(), "upgrade-uninstall-marker-001"),
        ),
      (error) =>
        error instanceof ProjectUpgradeError &&
        error.code === "UPGRADE_IN_PROGRESS" &&
        error.details.some((detail) => detail.endsWith("uninstall.json")),
    );
    assert.equal(
      existsSync(join(root, ".automation-plugin/upgrades/upgrade-uninstall-marker-001")),
      false,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("upgrade refuses a user-modified managed file before creating recovery state", () => {
  const { root, sdk } = createInstalledFixture();
  try {
    simulateOlderInstallation(root);
    writeFileSync(
      join(root, "scripts/automation/preflight.sh"),
      "#!/bin/sh\necho user change\n",
    );

    assert.throws(
      () =>
        runProjectUpgrade(
          root,
          upgradeOptions(sdk, successfulRunner(), "upgrade-modified-001"),
        ),
      (error) =>
        error instanceof ProjectUpgradeError &&
        error.code === "INSTALLED_FILES_MODIFIED" &&
        error.details.some((detail) => detail.includes("preflight.sh")),
    );
    assert.equal(existsSync(join(root, UPGRADE_MARKER_RELATIVE_PATH)), false);
    assert.equal(
      existsSync(join(root, ".automation-plugin/upgrades/upgrade-modified-001")),
      false,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("upgrade refuses a corrupted original backup before writing", () => {
  const { root, sdk } = createInstalledFixture();
  try {
    simulateOlderInstallation(root);
    const manifest = readInstallationManifest(root);
    const agents = manifest.files.find((file) => file.path === "AGENTS.md");
    assert.ok(agents?.previous.backupPath);
    writeFileSync(
      join(root, ...agents.previous.backupPath.split("/")),
      "corrupted backup\n",
    );

    assert.throws(
      () =>
        runProjectUpgrade(
          root,
          upgradeOptions(sdk, successfulRunner(), "upgrade-backup-bad-001"),
        ),
      (error) =>
        error instanceof ProjectUpgradeError &&
        error.code === "INSTALLED_FILES_MODIFIED" &&
        error.details.some((detail) => detail.includes("AGENTS.md")),
    );
    assert.equal(existsSync(join(root, UPGRADE_MARKER_RELATIVE_PATH)), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("post-upgrade verification failure restores the complete older installation", () => {
  const { root, sdk } = createInstalledFixture();
  try {
    const old = simulateOlderInstallation(root, { legacyFile: true });
    const before = new Map(
      [
        ".opencode/agents/scheduled-coder.md",
        "AGENTS.md",
        "opencode.jsonc",
        "legacy/user-note.txt",
      ].map((path) => [path, readFileSync(join(root, path))]),
    );
    const baseRunner = successfulRunner();
    const failingRunner = (executable, args, options) =>
      executable.endsWith("scripts/automation/tests/run-tests.sh")
        ? commandResult(1, "not ok 1 - upgrade fixture\n", "verification failed\n")
        : baseRunner(executable, args, options);

    assert.throws(
      () =>
        runProjectUpgrade(
          root,
          upgradeOptions(sdk, failingRunner, "upgrade-rollback-001"),
        ),
      (error) =>
        error instanceof ProjectUpgradeError &&
        error.code === "POST_UPGRADE_VERIFICATION_FAILED",
    );

    assert.equal(
      readFileSync(join(root, INSTALLATION_MANIFEST_RELATIVE_PATH), "utf8"),
      old.manifestContent,
    );
    for (const [path, content] of before) {
      assert.deepEqual(readFileSync(join(root, path)), content, path);
    }
    assert.equal(verifyInstallationIntegrity(root).ok, true);
    assert.equal(existsSync(join(root, UPGRADE_MARKER_RELATIVE_PATH)), false);
    assert.equal(
      existsSync(join(root, COMMIT_MESSAGE_PREFIX_RELATIVE_PATH)),
      false,
    );
    assert.equal(
      existsSync(join(root, ".automation-plugin/backups/upgrade-rollback-001")),
      false,
    );
    const recovery = join(
      root,
      ".automation-plugin/upgrades/upgrade-rollback-001",
    );
    assert.equal(existsSync(recovery), true);
    assert.equal(
      JSON.parse(readFileSync(join(recovery, "transaction.json"), "utf8")).state,
      "rolledBack",
    );
    assert.equal(
      existsSync(
        join(root, ".automation-plugin/history/upgrade-rollback-001.upgraded.json"),
      ),
      false,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("failed upgrade restores permission drift and changed AGENTS content exactly", () => {
  const { root, sdk } = createInstalledFixture();
  try {
    simulateOlderInstallation(root);
    const manifestPath = join(root, INSTALLATION_MANIFEST_RELATIVE_PATH);
    const agentsPath = join(root, "AGENTS.md");
    const preflightPath = join(root, "scripts/automation/preflight.sh");
    chmodSync(manifestPath, 0o644);
    chmodSync(preflightPath, 0o644);
    const changedAgents = readFileSync(agentsPath, "utf8").replace(
      "Keep this text.",
      "Keep this text.\n\nKeep the company-specific rule.",
    );
    writeFileSync(agentsPath, changedAgents);
    chmodSync(agentsPath, 0o600);

    const before = new Map(
      [manifestPath, agentsPath, preflightPath].map((path) => [
        path,
        {
          content: readFileSync(path),
          mode: lstatSync(path).mode & 0o777,
        },
      ]),
    );
    const baseRunner = successfulRunner();
    const failingRunner = (executable, args, options) =>
      executable.endsWith("scripts/automation/tests/run-tests.sh")
        ? commandResult(1, "not ok 1 - upgrade fixture\n", "verification failed\n")
        : baseRunner(executable, args, options);

    assert.throws(
      () =>
        runProjectUpgrade(
          root,
          upgradeOptions(
            sdk,
            failingRunner,
            "upgrade-permission-rollback-001",
          ),
        ),
      (error) =>
        error instanceof ProjectUpgradeError &&
        error.code === "POST_UPGRADE_VERIFICATION_FAILED",
    );

    for (const [path, snapshot] of before) {
      assert.deepEqual(readFileSync(path), snapshot.content, path);
      assert.equal(lstatSync(path).mode & 0o777, snapshot.mode, path);
    }
    assert.equal(existsSync(join(root, UPGRADE_MARKER_RELATIVE_PATH)), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("apply refuses a tampered upgrade plan before creating control state", () => {
  const { root, sdk } = createInstalledFixture();
  try {
    simulateOlderInstallation(root);
    const plan = planProjectUpgrade(
      root,
      upgradeOptions(sdk, successfulRunner(), "upgrade-plan-tamper-001"),
    );
    plan.desiredFiles[0].content[0] ^= 0xff;

    assert.throws(
      () => applyProjectUpgrade(plan),
      (error) =>
        error instanceof ProjectUpgradeError && error.code === "PLAN_STALE",
    );
    assert.equal(existsSync(join(root, UPGRADE_MARKER_RELATIVE_PATH)), false);
    assert.equal(
      existsSync(join(root, ".automation-plugin/upgrades/upgrade-plan-tamper-001")),
      false,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("upgrade refuses to downgrade a newer installed package", () => {
  const { root, sdk } = createInstalledFixture();
  try {
    const manifest = JSON.parse(
      readFileSync(join(root, INSTALLATION_MANIFEST_RELATIVE_PATH), "utf8"),
    );
    manifest.package.version = "99.0.0";
    writeManifest(root, manifest);

    assert.throws(
      () =>
        planProjectUpgrade(
          root,
          upgradeOptions(sdk, successfulRunner(), "upgrade-downgrade-001"),
        ),
      (error) =>
        error instanceof ProjectUpgradeError &&
        error.code === "VERSION_DOWNGRADE_REFUSED",
    );
    assert.equal(existsSync(join(root, UPGRADE_MARKER_RELATIVE_PATH)), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test("custom queue policies stay editable after repeated upgrade without accepting managed drift", () => {
  const { root, sdk } = createInstalledFixture();
  try {
    const path = join(root, "automation/config.json");
    const config = JSON.parse(readFileSync(path, "utf8"));
    config.workspaceStrategy = "isolatedWorktree";
    config.worktreeBase = join(root, "../queue-candidates");
    config.queue = { scanIntervalMs: 1500, maxWorkspaces: 4, maxWorkspaceBytes: 1024 ** 3 };
    writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`);
    const markPriorRelease = () => {
      const manifestPath = join(root, INSTALLATION_MANIFEST_RELATIVE_PATH);
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      manifest.package.version = "0.99.0";
      writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    };
    markPriorRelease();
    const first = runProjectUpgrade(root, upgradeOptions(sdk, successfulRunner(), "queue-policy-first"));
    assert.equal(first.status, "upgraded");
    const revised = JSON.parse(readFileSync(path, "utf8"));
    revised.queue.maxWorkspaces = 7;
    revised.worktreeBase = join(root, "../other-candidates");
    writeFileSync(path, `${JSON.stringify(revised, null, 2)}\n`);
    assert.equal(verifyInstallationIntegrity(root).ok, true);
    markPriorRelease();
    const second = runProjectUpgrade(root, upgradeOptions(sdk, successfulRunner(), "queue-policy-second"));
    assert.equal(second.status, "upgraded");
    assert.equal(JSON.parse(readFileSync(path, "utf8")).queue.maxWorkspaces, 7);
    const drifted = JSON.parse(readFileSync(path, "utf8"));
    drifted.protectedPaths = [];
    writeFileSync(path, `${JSON.stringify(drifted, null, 2)}\n`);
    assert.equal(verifyInstallationIntegrity(root).ok, false);
    assert.throws(() => planProjectUpgrade(root, upgradeOptions(sdk, successfulRunner(), "queue-policy-drift")), /no longer matches the installed manifest/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('build allowlist choice and user-owned policy survive installation upgrades', () => {
 const {root,sdk}=createInstalledFixture();
 try {
  const configPath=join(root,'automation/config.json');
  const policyPath=join(root,'automation/build-task-policy.json');
  const policy='{"version":1,"rules":[]}\n';writeFileSync(policyPath,policy);
  for(const enabled of [true,false]) {
   const config=JSON.parse(readFileSync(configPath,'utf8'));
   config.buildTaskAllowlistEnabled=enabled;writeFileSync(configPath,JSON.stringify(config,null,2)+'\n');
   assert.equal(verifyInstallationIntegrity(root).ok,true);
   const manifestPath=join(root,INSTALLATION_MANIFEST_RELATIVE_PATH);
   const manifest=JSON.parse(readFileSync(manifestPath,'utf8'));manifest.package.version='0.99.0';writeFileSync(manifestPath,JSON.stringify(manifest,null,2)+'\n');
   runProjectUpgrade(root,upgradeOptions(sdk,successfulRunner(),`build-policy-${enabled}`));
   assert.equal(JSON.parse(readFileSync(configPath,'utf8')).buildTaskAllowlistEnabled,enabled);
   assert.equal(readFileSync(policyPath,'utf8'),policy);
   assert.equal(verifyInstallationIntegrity(root).ok,true);
  }
 }finally{rmSync(root,{recursive:true,force:true});}
});
