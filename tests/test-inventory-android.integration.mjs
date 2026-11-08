import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { discoverGradleProjectConfiguration, runInitProcess } from "../dist/index.js";
import { lazyTestOutputFixture } from "./lazy-test-output-fixture.mjs";

const require = createRequire(import.meta.url);
const { runPhase } = require("../templates/automation/verification/inventory.cjs");
const templates = fileURLToPath(new URL("../templates/", import.meta.url));
function files(root) {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(join(root, entry.name)) : [join(root, entry.name)]);
}
function write(root, name, text, mode) {
  const file = join(root, name); mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, mode === undefined ? undefined : { mode });
}
function git(root, ...args) {
  const r = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr); return r.stdout.trim();
}

test("real Android mapped test outputs support discovery and baseline/RED/GREEN collection", () => {
  const gradle = process.env.ORCHESTRATOR_TEST_GRADLE ?? files(join(homedir(), ".gradle/wrapper/dists/gradle-9.4.1-all")).find(file => file.endsWith("/bin/gradle"));
  const sdk = process.env.ANDROID_HOME ?? join(homedir(), "Library/Android/sdk");
  assert(gradle && existsSync(sdk), "Configure ORCHESTRATOR_TEST_GRADLE and ANDROID_HOME");
  const root = mkdtempSync(join(process.env.ORCHESTRATOR_INVENTORY_ARTIFACTS ?? tmpdir(), "inventory-android-"));
  console.log(`Android inventory artifacts: ${root}`);
  const jar = (group, artifact) => files(join(homedir(), ".gradle/caches/modules-2/files-2.1", group, artifact))
    .find(file => file.endsWith(".jar") && !/-sources|-javadoc/.test(file));
  const junit = process.env.ORCHESTRATOR_TEST_JUNIT ?? jar("junit", "junit");
  const hamcrest = process.env.ORCHESTRATOR_TEST_HAMCREST ?? jar("org.hamcrest", "hamcrest-core");
  const jupiter = process.env.ORCHESTRATOR_TEST_FRAMEWORK === 'jupiter';
  const parameterized = jupiter && process.env.ORCHESTRATOR_TEST_PARAMETERIZED === '1';
  const newParameterized = jupiter && process.env.ORCHESTRATOR_TEST_NEW_PARAMETERIZED === '1';
  const newDynamic = jupiter && process.env.ORCHESTRATOR_TEST_NEW_DYNAMIC === '1';
  const dynamic = jupiter && process.env.ORCHESTRATOR_TEST_DYNAMIC === '1';
  const inherited = !jupiter && process.env.ORCHESTRATOR_TEST_INHERITED === '1';
  const robolectric = !jupiter && process.env.ORCHESTRATOR_TEST_ROBOLECTRIC === '1';
  if (!jupiter) assert(junit && hamcrest, "JUnit4 and Hamcrest are required");
  const agp = process.env.ORCHESTRATOR_TEST_AGP ?? "9.2.1";
  const needsKotlinPlugin = /^8\./.test(agp);
  write(root, ".gitignore", ".gradle/\n**/build/\nlocal.properties\n");
  write(root, "settings.gradle", `pluginManagement { repositories { google(); mavenCentral(); gradlePluginPortal() } }
dependencyResolutionManagement { repositories { ${jupiter ? "maven { url 'https://maven.aliyun.com/repository/central' }; " : ""}google(); mavenCentral() } }
rootProject.name='inventory-android'
include ':library'
`);
  write(root, "build.gradle", `plugins { id 'com.android.library' version '${agp}' apply false${needsKotlinPlugin ? "; id 'org.jetbrains.kotlin.android' version '2.0.21' apply false" : ""} }\n`);
  write(root, "gradle/wrapper/gradle-wrapper.properties", "distributionUrl=local-verified-fixture\n");
  write(root, "gradle.properties", `org.gradle.workers.max=2\n${process.env.ORCHESTRATOR_TEST_CONFIGURATION_CACHE === '1' ? 'org.gradle.configuration-cache=true\n' : ''}`);
  write(root, "local.properties", `sdk.dir=${sdk}\n`);
  write(root, "gradlew", `#!/usr/bin/env node\nconst offline=process.env.ORCHESTRATOR_TEST_OFFLINE==='1'?['--offline']:[];\nconst r=require('node:child_process').spawnSync(${JSON.stringify(gradle)},[...offline,...process.argv.slice(2)],{stdio:'inherit'});process.exit(r.status ?? 1);\n`, 0o755);
  write(root, "library/build.gradle", `plugins { id 'com.android.library'${needsKotlinPlugin ? "; id 'org.jetbrains.kotlin.android'" : ""} }
    android { namespace='example.inventory'; compileSdk=36
      defaultConfig { minSdk=23 }
      ${needsKotlinPlugin ? "compileOptions { sourceCompatibility JavaVersion.VERSION_11; targetCompatibility JavaVersion.VERSION_11 }" : ""}
      ${needsKotlinPlugin ? "kotlinOptions { jvmTarget='11' }" : ""}
      ${robolectric ? 'testOptions { unitTests.includeAndroidResources = true }' : ''}
      sourceSets { test {
        java.setSrcDirs(['checks/java']); kotlin.setSrcDirs(['checks/kotlin']); resources.setSrcDirs(['checks/resources'])
        assets.setSrcDirs(['checks/assets']); res.setSrcDirs(['checks/res'])
      } }
    }
    dependencies { ${jupiter ? `testImplementation 'org.junit.jupiter:junit-jupiter:5.11.4'; testRuntimeOnly 'org.junit.platform:junit-platform-launcher'${parameterized || newParameterized ? "; testImplementation 'org.junit.jupiter:junit-jupiter-params:5.11.4'" : ""}` : `testImplementation files(${JSON.stringify(junit)}, ${JSON.stringify(hamcrest)})${robolectric ? "; testImplementation 'org.robolectric:robolectric:4.16.1'" : ''}`} }
    ${jupiter ? 'tasks.withType(org.gradle.api.tasks.testing.Test).configureEach { useJUnitPlatform() }' : ''}
    ${lazyTestOutputFixture}\n`);
  write(root, "library/src/main/AndroidManifest.xml", "<manifest />\n");
  if (robolectric) write(root, "library/src/main/res/values/strings.xml",
    '<resources><string name="probe_value">from resources</string></resources>\n');
  const feature = value => `package example; public class Feature { public static int answer() { return ${value}; } }\n`;
  write(root, "library/src/main/java/example/Feature.java", feature(1));
  write(root, "library/checks/resources/sample.txt", "stable resource\n");
  write(root, "library/checks/assets/sample.json", "{\"baseline\":true}\n");
  write(root, "library/checks/res/values/test_strings.xml", "<resources><string name=\"test_value\">baseline</string></resources>\n");
  write(root, "library/checks/kotlin/example/KotlinTest.kt", jupiter
    ? "package example\nclass KotlinTest { @org.junit.jupiter.api.Test fun legacyKotlin() { org.junit.jupiter.api.Assertions.assertEquals(2, 1 + 1) } }\n"
    : "package example\nclass KotlinTest { @org.junit.Test fun legacyKotlin() { org.junit.Assert.assertEquals(2, 1 + 1) } }\n");
  write(root, "library/checks/java/example/ExistingTest.java", jupiter
    ? "package example; import org.junit.jupiter.api.*; public class ExistingTest { @Test public void resource() { Assertions.assertNotNull(getClass().getResource(\"/sample.txt\")); } }\n"
    : "package example; import org.junit.*; public class ExistingTest { @Test public void resource() { Assert.assertNotNull(getClass().getResource(\"/sample.txt\")); } }\n");
  if (parameterized) write(root, "library/checks/java/example/ParameterizedCases.java",
    "package example; import org.junit.jupiter.params.ParameterizedTest; import org.junit.jupiter.params.provider.ValueSource; import org.junit.jupiter.api.Assertions; public class ParameterizedCases { @ParameterizedTest(name=\"value {0}\") @ValueSource(ints={1,2}) public void value(int n) { Assertions.assertTrue(n > 0); } }\n");
  if (dynamic) write(root, "library/checks/java/example/DynamicCases.java",
    "package example; import java.util.stream.Stream; import org.junit.jupiter.api.*; public class DynamicCases { @TestFactory public Stream<DynamicTest> generated() { return Stream.of(DynamicTest.dynamicTest(\"generated A\", () -> Assertions.assertTrue(true))); } }\n");
  if (inherited) {
    write(root, "library/checks/java/example/BaseInheritedTest.java",
      "package example; public abstract class BaseInheritedTest { @org.junit.Test public void inheritedPass() { org.junit.Assert.assertEquals(42, 40 + 2); } }\n");
    write(root, "library/checks/java/example/InheritedTest.java",
      "package example; public class InheritedTest extends BaseInheritedTest {}\n");
  }
  if (robolectric) write(root, "library/checks/java/example/RobolectricResourceTest.java",
    "package example; import org.junit.*; import org.junit.runner.RunWith; import org.robolectric.RobolectricTestRunner; import org.robolectric.annotation.Config; import org.robolectric.RuntimeEnvironment; @RunWith(RobolectricTestRunner.class) @Config(sdk=28) public class RobolectricResourceTest { @Test public void readsAndroidResource() { Assert.assertEquals(\"from resources\", RuntimeEnvironment.getApplication().getString(example.inventory.R.string.probe_value)); } }\n");
  const config = { protectedPaths: ["automation/**", "gradlew", "gradle.properties", "settings.gradle", "build.gradle", "library/build.gradle"],
    androidProject: { productionPaths: ["library/src/main/**"], testPaths: ["library/src/test/**"] },
    gradleVerification: { focusedTestTasks: [":library:testDebugUnitTest"] } };
  const contract = JSON.parse(readFileSync(join(templates, "automation/tasks/TASK-TEMPLATE.json.example"), "utf8"));
  Object.assign(contract, { id: "TASK-ANDROID-INVENTORY", title: "Return the approved answer", planPath: "docs/plans/TASK-ANDROID-INVENTORY.md",
    allowedPaths: ["library/src/main/java/**", "library/checks/**"], forbiddenPaths: config.protectedPaths,
    targetTests: [{ gradleTask: ":library:testDebugUnitTest", filter: "example.*" }],
    acceptanceCriteria: ["Return answer 42 and preserve existing tests"], nonGoals: ["No unrelated API changes"] });
  const newNames = newParameterized ? ["approved(int)[1]", "approved(int)[2]"]
    : [newDynamic ? "approved()[1]" : jupiter ? "approved()" : "approved"];
  contract.verification.cases = newNames.map((name, index) => ({ id: `ANSWER-FIX-${index + 1}`, criterion: 1,
    intent: "change", before: "fail", after: "pass", source: "userRequirement",
    test: { target: 0, className: "example.AddedTest", name },
    expectedFailure: { type: jupiter ? "org.opentest4j.AssertionFailedError" : "java.lang.AssertionError", messageIncludes: "approved answer", origin: "AddedTest approved assertion" } }));
  write(root, "automation/config.json", JSON.stringify(config));
  write(root, `automation/tasks/${contract.id}.json`, JSON.stringify(contract));
  write(root, contract.planPath, "Approved answer behavior and regression preservation\n");
  git(root, "init", "-q", "-b", "main"); git(root, "config", "user.name", "Inventory Test"); git(root, "config", "user.email", "inventory@example.invalid");
  git(root, "add", "."); git(root, "commit", "-qm", "Android inventory baseline");
  const evidence = join(root, ".git/automation-runtime/evidence", contract.id);
  write(root, `.git/automation-runtime/evidence/${contract.id}/baseline.json`, JSON.stringify({ head: git(root, "rev-parse", "HEAD") }));
  function phase(name) {
    try { return runPhase(name, join(root, `automation/tasks/${contract.id}.json`), join(root, "automation/config.json"), root, evidence); }
    catch (error) {
      console.error(name, error.code, error.message);
      for (const file of files(evidence).filter(file => file.endsWith("gradle.log")).slice(-2)) console.error(readFileSync(file, "utf8").slice(-6000));
      throw error;
    }
  }
  const discovery = discoverGradleProjectConfiguration(root, runInitProcess);
  assert(discovery.gradleVerification.focusedTestTasks.includes(":library:testDebugUnitTest"));
  assert(discovery.detection.capabilities.modules[0].sources.some(source => source.kind === "test" && source.paths.includes("library/checks/java/**")));
  const baseline = phase("baseline");
  assert.equal(baseline.summary.existing, 2 + (parameterized ? 2 : 0) + (dynamic ? 1 : 0) + (inherited ? 1 : 0) + (robolectric ? 1 : 0));
  const events = name => readFileSync(join(evidence, baseline.attemptPath, name, "events.jsonl"), "utf8")
    .trim().split("\n").map(line => JSON.parse(line));
  const discoveredTask = events("discovery").find(event => event.kind === "task");
  const collectedTask = events("collection").find(event => event.kind === "task");
  if (parameterized) {
    const instances = events("collection").filter(event => event.kind === "case" && event.className === "example.ParameterizedCases");
    assert.equal(instances.length, 2);
    assert.equal(new Set(instances.map(instance => instance.name)).size, 2);
  }
  if (dynamic) assert.equal(events("collection").filter(event => event.kind === "case" &&
    event.className === "example.DynamicCases").length, 1);
  if (inherited) assert(events("collection").some(event => event.kind === "case" &&
    event.className === "example.InheritedTest" && event.name === "inheritedPass"));
  if (robolectric) assert(events("collection").some(event => event.kind === "case" &&
    event.className === "example.RobolectricResourceTest" && event.name === "readsAndroidResource"));
  assert.deepEqual(discoveredTask.testClassesDirs, []);
  assert(collectedTask.testClassesDirs.some(directory => directory.includes("/mapped-test-classes/testDebugUnitTest")));
  assert.deepEqual(discoveredTask.sourceRoots, collectedTask.sourceRoots);
  assert(baseline.testPatterns.includes("library/checks/java/**"));
  assert(baseline.testPatterns.includes("library/checks/resources/**"));
  for (const folder of ["kotlin", "assets", "res"]) assert(baseline.testPatterns.includes(`library/checks/${folder}/**`));
  if (process.env.ORCHESTRATOR_TEST_COMPILE_FAILURE === '1') {
    write(root, "library/checks/java/example/AddedTest.java", jupiter
      ? "package example; import org.junit.jupiter.api.*; public class AddedTest { @Test public void approved() { MissingSymbol.invoke(); } }\n"
      : "package example; import org.junit.*; public class AddedTest { @Test public void approved() { MissingSymbol.invoke(); } }\n");
    assert.throws(() => phase("red"), error => error.failure?.category === "testPreparation" &&
      error.failure?.reasonCode === "COMPILATION_FAILURE");
    assert(!existsSync(join(evidence, "red.json")), "Compilation failure must not seal valid RED");
    return;
  }
  if (process.env.ORCHESTRATOR_TEST_RUNNER_FAILURE === '1') {
    write(root, "library/checks/java/example/AddedTest.java", jupiter
      ? "package example; import org.junit.jupiter.api.*; public class AddedTest { static { if (System.currentTimeMillis() > 0) throw new IllegalStateException(\"runner setup failed\"); } @Test public void approved() { Assertions.assertEquals(42, Feature.answer(), \"approved answer\"); } }\n"
      : "package example; import org.junit.*; public class AddedTest { static { if (System.currentTimeMillis() > 0) throw new IllegalStateException(\"runner setup failed\"); } @Test public void approved() { Assert.assertEquals(\"approved answer\", 42, Feature.answer()); } }\n");
    assert.throws(() => phase("red"), error => error.code === "CASE_EXPECTATION_MISMATCH" &&
      error.issues?.some(issue => issue.actualFailureTypes?.includes("java.lang.ExceptionInInitializerError")));
    assert(!existsSync(join(evidence, "red.json")), "Runner initialization failure must not seal valid RED");
    return;
  }
  write(root, "library/checks/java/example/AddedTest.java", newParameterized
    ? "package example; import org.junit.jupiter.params.ParameterizedTest; import org.junit.jupiter.params.provider.ValueSource; import org.junit.jupiter.api.Assertions; public class AddedTest { @ParameterizedTest @ValueSource(ints={1,2}) public void approved(int n) { Assertions.assertEquals(42, Feature.answer(), \"approved answer\"); } }\n"
    : newDynamic
    ? "package example; import java.util.stream.Stream; import org.junit.jupiter.api.*; public class AddedTest { @TestFactory public Stream<DynamicTest> approved() { return Stream.of(DynamicTest.dynamicTest(\"answer\", () -> Assertions.assertEquals(42, Feature.answer(), \"approved answer\"))); } }\n"
    : jupiter
    ? "package example; import org.junit.jupiter.api.*; public class AddedTest { @Test public void approved() { Assertions.assertEquals(42, Feature.answer(), \"approved answer\"); } }\n"
    : "package example; import org.junit.*; public class AddedTest { @Test public void approved() { Assert.assertEquals(\"approved answer\", 42, Feature.answer()); } }\n");
  assert.equal(phase("red").summary.expectedRed, newNames.length);
  write(root, "library/src/main/java/example/Feature.java", feature(42));
  assert.equal(phase("green").summary.total, 2 + newNames.length + (parameterized ? 2 : 0) + (dynamic ? 1 : 0) + (inherited ? 1 : 0) + (robolectric ? 1 : 0));
  assert.equal(phase("check").valid, true);
});
