import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const templatesRoot = fileURLToPath(new URL("../templates/", import.meta.url));

const expectedBaselineHashes = new Map([
  ["automation/verification/build-analysis-process.cjs", "8c42989da0204f0811eed9cc555dd2a6f89cf9f56f16cbcf29d9fda02bdddd16"],
  ["automation/verification/build-graph.init.gradle", "b0ee12c3518c9d4e8b9471b28392958ebb88ff5b1c4ef55da45cb26a07313f56"],
  ["automation/verification/build-policy.cjs", "b148af11754dca15b9610f20fb2d29a646d132575acaf5b80027cfaa9a67eb20"],
  ["automation/verification/contract-protocol.cjs", "847e371cb00a2800b839a20188db72b513ced89e311e864e8e4fa598894718f5"],
  ["automation/verification/framework-preflight.cjs", "188e4090c174360b23bf81eb2b76f6d2e7c3680ff96a005e6ba444f1d1d5282f"],
  ["automation/verification/baseline-snapshot.cjs", "c0b28af3aedef1356b632207cdd36dd851d41a86e874abf9f6a1b2922dedb80d"],
  ["automation/verification/bounded-scope.cjs", "1e6dd3b94add42b8670ff5f8bcebfd2c0631e1e0149f92ecf7dcfa77dd3f4252"],
  ["automation/verification/bounded-execution.cjs", "87ff9bc60dc86f13381bc9c0122bf4f845924d32b9771c6ca867fcb1274ff14c"],
  ["automation/verification/bounded.init.gradle", "eafe1ed122e8c7437858d5245e20b205b1f9d4fb069637d5688a627257c6c799"],
  ["automation/verification/verification-reuse.cjs", "07d3bfd24b80ac69c942930d827f3068a1711bfa11a78d4d0860272c433efe4b"],
  ["automation/verification/selected-tests.cjs", "0ba7be4ce331394b0f6e467049f117d1a4333e02bc41b109553b038597225af6"],
  ["automation/verification/test-selection.cjs", "a44d49770d4f4d9249b39a6ac19aa3b00857e0bd3361549803eee85ab082b305"],
  ["automation/verification/status.cjs", "3eb1ea2a4bbc50be4e6fa5dad1ef8d94ed73a952e04bae4f52b7133d41007ec1"],
  ["automation/verification/worktree.cjs", "2ad71c57580ca2fd97f0abdcc87e80f3081fefbd293f3379fabc699587b3ed8c"],
  ["automation/verification/runtime.init.gradle", "93de356fa773e602bf13c4195fb6a2b6683a0ea6a9ee41b65b8bdd4bdd514218"],
  ["automation/verification/project.cjs", "53dbd8f189fb51be2a848451489015048ddea75186459e636317286d3ef0cf2c"],
  ["automation/verification/recovery.cjs", "f2633fadf3176be6badb56b818f790e5816d4dd5be57081592b08711eccf781e"],
  ["automation/verification/contract.cjs", "0c943c5ba1c8d539d1cb0f9b66bbeafb238471c2377f2cbcfe051b77bcecda1d"],
  ["automation/verification/criteria-evidence.cjs", "4a262ca1c4c729d41d169c3e82414bc0abec907c4febf135a03741fd39d4aacb"],
  ["automation/verification/adaptation-contract.cjs", "2d046be5d4349b0fce8901500f7a55fc853b40b70e7c2e12d961a682356ac010"],
  ["automation/verification/device-instrumentation.cjs", "3a24e62ba78fcc1c83e77b0adc878750e151b1ceb0e1c291287a833941f992d8"],
  ["automation/verification/device-lease.cjs", "2301b236c284f6a63f58029b2e2e281a1a8fe62d64deb8fc78e9b4e60713c937"],
  ["automation/verification/device-execution.cjs", "06779d4925362b75bee1457b464b9116a108032093928c796f15d59fd8d8b8c0"],
  ["automation/verification/inventory.cjs", "0df38ebbe0a1f89981a329e176394ed79bec7cf6427c66cc4278dc8ab0a5136e"],
  ["automation/verification/collect.init.gradle", "8abe0f15139a480b79ddad245854194f3d24185fdaaa568136dd10e282486f98"],
  [
    "automation/config.json",
    "35f3c4ab3d9e9cc4f37d20d4eed07c4761e8b073b5afad5962fccbf12801aaed",
  ],
  [
    "automation/config.schema.json",
    "bf4b6e7c51669c5f831ca8b6f1e88370dbf181b51e1355987cdf679edda2c9c3",
  ],
  [
    "automation/task-contract.schema.json",
    "29efff5337c3f55c902c657b718c631d8252c2ca6dadb9d5e1096afaadf05f86",
  ],
  [
    "automation/tasks/TASK-TEMPLATE.json.example",
    "5b562b9194319619ec17e356434da7268b3e2f1f52adde17f918dd02b639a9eb",
  ],
  [
    "docs/plans/README.md",
    "12620e9cc841353b17880d5cbde6362f8c0522175a430153d7004465833730e1",
  ],
]);

const agentsFragmentPath = "AGENTS.md.fragment";
const expectedAgentsFragmentHash =
  "0f450d14d028f5f641394f8d54e97700da08abdfed07a314c03cd6555566ee14";

function listFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = join(directory, entry.name);
    return entry.isDirectory() ? listFiles(entryPath) : [entryPath];
  });
}

function templatePath(absolutePath) {
  return relative(templatesRoot, absolutePath).split(sep).join("/");
}

function sha256(relativePath) {
  return createHash("sha256")
    .update(readFileSync(join(templatesRoot, relativePath)))
    .digest("hex");
}

function parseJson(relativePath) {
  return JSON.parse(readFileSync(join(templatesRoot, relativePath), "utf8"));
}

test("ships the complete non-historical infrastructure template inventory", () => {
  const actualPaths = [
    ...listFiles(join(templatesRoot, "automation")),
    ...listFiles(join(templatesRoot, "docs")),
    join(templatesRoot, agentsFragmentPath),
  ]
    .map(templatePath)
    .sort();
  const expectedPaths = [
    ...expectedBaselineHashes.keys(),
    agentsFragmentPath,
  ].sort();

  assert.deepEqual(actualPaths, expectedPaths);
});

test("locks the portable infrastructure resources and file modes", () => {
  for (const [relativePath, expectedHash] of expectedBaselineHashes) {
    const absolutePath = join(templatesRoot, relativePath);
    assert.equal(sha256(relativePath), expectedHash, relativePath);
    assert.equal(statSync(absolutePath).mode & 0o111, 0, relativePath);
  }
});

test("keeps configuration, schemas, and contract example structurally aligned", () => {
  const config = parseJson("automation/config.json");
  const configSchema = parseJson("automation/config.schema.json");
  const contractSchema = parseJson("automation/task-contract.schema.json");
  const contractExample = parseJson(
    "automation/tasks/TASK-TEMPLATE.json.example",
  );

  assert.equal(
    config.schemaVersion,
    configSchema.properties.schemaVersion.const,
  );
  assert.ok(contractSchema.properties.schemaVersion.enum.includes(contractExample.schemaVersion));
  assert.equal(contractExample.schemaVersion, 4);
  assert.equal(contractExample.verification.version, 2);
  for (const requiredProperty of contractSchema.required) {
    assert.ok(
      Object.hasOwn(contractExample, requiredProperty),
      requiredProperty,
    );
  }
  assert.equal(
    contractExample.planPath,
    "docs/plans/TASK-EXAMPLE-001.md",
  );
  assert.ok(contractExample.forbiddenPaths.includes("AGENTS.md"));
  assert.ok(
    config.protectedPaths.includes(".automation-worktree-allowlist"),
  );
  assert.ok(
    contractExample.forbiddenPaths.includes(
      ".automation-worktree-allowlist",
    ),
  );
  assert.ok(configSchema.required.includes("gradleVerification"));
  assert.ok(configSchema.required.includes("unitTestsEnabled"));
  assert.equal(config.unitTestsEnabled, true);
  assert.deepEqual(configSchema.properties.unitTestsEnabled, {
    type: "boolean",
    default: true,
  });
  assert.ok(configSchema.required.includes("lintEnabled"));
  assert.equal(config.lintEnabled, false);
  assert.deepEqual(configSchema.properties.lintEnabled, {
    type: "boolean",
    default: false,
  });
  assert.ok(configSchema.required.includes("commitMessagePrefixMode"));
  assert.equal(config.commitMessagePrefixMode, "required");
  assert.deepEqual(configSchema.properties.commitMessagePrefixMode, {
    enum: ["required", "disabled"],
    default: "required",
  });
  assert.ok(configSchema.required.includes("longCommandTimeoutMs"));
  assert.equal(config.longCommandTimeoutMs, 1_800_000);
  assert.deepEqual(configSchema.properties.longCommandTimeoutMs, {
    type: "integer",
    minimum: 120_000,
    maximum: 7_200_000,
  });
  assert.equal(
    config.protectedPaths.includes("automation/config.json"),
    false,
    "the automation directory prefix already protects generated configuration",
  );
  assert.equal(
    config.approvalPhrases.resume,
    "恢复任务，重新捕获基线并继续自动执行。",
  );
  assert.ok(configSchema.required.includes("androidProject"));
  assert.equal(Object.hasOwn(config, "androidProject"), false);
  assert.deepEqual(
    configSchema.properties.androidProject.properties.moduleScope.enum,
    ["all", "primary"],
  );
  assert.equal(
    configSchema.properties.androidProject.required.includes("moduleScope"),
    false,
    "moduleScope stays optional so pre-feature V3 configurations remain valid",
  );
  assert.deepEqual(config.gradleVerification, {
    fullUnitTestTasks: ["testDebugUnitTest"],
    focusedTestTasks: ["testDebugUnitTest"],
    assembleTasks: ["assembleDebug"],
    lintTasks: ["lint"],
    deviceTestTasks: ["connectedDebugAndroidTest"],
  });
  assert.equal(Object.hasOwn(configSchema.properties, "plugins"), false);
});

test("keeps the render sources project-independent and Scheduler-free", () => {
  const config = parseJson("automation/config.json");
  const configSchema = parseJson("automation/config.schema.json");
  const contractSchema = parseJson("automation/task-contract.schema.json");
  const contractExample = parseJson(
    "automation/tasks/TASK-TEMPLATE.json.example",
  );
  const combinedResources = [
    ...expectedBaselineHashes.keys(),
  ]
    .map((relativePath) =>
      readFileSync(join(templatesRoot, relativePath), "utf8"),
    )
    .join("\n");

  assert.equal(Object.hasOwn(config, "plugins"), false);
  assert.equal(
    configSchema.$id,
    "urn:frankzhang2026:opencode-android-orchestrator:automation-config:v6",
  );
  assert.equal(
    contractSchema.$id,
    "urn:frankzhang2026:opencode-android-orchestrator:task-contract:v10",
  );
  assert.deepEqual(contractExample.allowedPaths, [
    "**/src/main/**",
    "**/src/test/**",
    "**/src/androidTest/**",
  ]);
  assert.deepEqual(contractExample.targetTests, [
    {
      gradleTask: ":app:testDebugUnitTest",
      filter: "*ReplaceWithFocusedTest",
    },
  ]);
  assert.doesNotMatch(
    combinedResources,
    /\/Users\/|zhanglong|cctest|opencode-scheduler/i,
  );
});

test("provides one portable and bounded AGENTS managed block", () => {
  const absolutePath = join(templatesRoot, agentsFragmentPath);
  const fragment = readFileSync(absolutePath, "utf8");
  const beginMarker = "<!-- opencode-android-orchestrator:begin -->";
  const endMarker = "<!-- opencode-android-orchestrator:end -->";

  assert.equal(fragment.match(new RegExp(beginMarker, "g"))?.length, 1);
  assert.equal(fragment.match(new RegExp(endMarker, "g"))?.length, 1);
  assert.ok(fragment.startsWith(beginMarker + "\n"));
  assert.ok(fragment.endsWith(endMarker + "\n"));
  assert.match(fragment, /gradleVerification\.fullUnitTestTasks/);
  assert.doesNotMatch(fragment, /\.\/gradlew testDebugUnitTest/);
  assert.match(fragment, /single-choice `question` selection/);
  assert.match(fragment, /matching delegation for the[\s\S]*native `\/change` session/);
  assert.match(fragment, /With no verified grant, use ordinary approval/);
  assert.match(fragment, /must not push Git changes/);
  assert.match(fragment, /\.automation-worktree-allowlist/);
  assert.doesNotMatch(
    fragment,
    /# Repository Guidelines|\/Users\/|cctest|\.git\/automation-runtime/,
  );
  assert.equal(sha256(agentsFragmentPath), expectedAgentsFragmentHash);
  assert.equal(statSync(absolutePath).mode & 0o111, 0);
});
