import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { workerEnvironmentReferences } from "../dist/queue/execution-environment.js";

function fixture(operation) {
  const root = mkdtempSync(join(tmpdir(), "worker-environment-"));
  try {
    mkdirSync(join(root, "android"));
    mkdirSync(join(root, "sdk"));
    mkdirSync(join(root, "other-sdk"));
    mkdirSync(join(root, "jdk"));
    mkdirSync(join(root, "gradle-home"));
    writeFileSync(join(root, "jdk/release"), "JAVA_VERSION=21\n");
    mkdirSync(join(root, "automation"));
    return operation(root);
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test("worker prefers original build local.properties and exposes only declared references", () => {
  fixture(root => {
    writeFileSync(join(root, "android/local.properties"), `sdk.dir=${join(root, "sdk")}\n`);
    writeFileSync(join(root, "private.properties"), "secret=unused-in-output\n");
    writeFileSync(join(root, "automation/project-inputs.json"), JSON.stringify({
      version: 1, files: ["private.properties"], environmentKeys: ["PRIVATE_REPOSITORY_TOKEN"],
    }));
    const result = workerEnvironmentReferences(root, join(root, "android"), {
      ANDROID_HOME: join(root, "other-sdk"), JAVA_HOME: join(root, "jdk"),
      GRADLE_USER_HOME: join(root, "gradle-home"), PRIVATE_REPOSITORY_TOKEN: "secret-value",
    });
    assert.equal(result.sdkDirectory, join(root, "sdk"));
    assert.equal(result.sdkSource, "local.properties sdk.dir");
    assert.equal(result.javaHome, join(root, "jdk"));
    assert.equal(result.gradleUserHome, join(root, "gradle-home"));
    assert.equal(result.localDistribution, null);
    assert.deepEqual(result.privateFiles, [{ path: "private.properties", source: join(realpathSync(root), "private.properties") }]);
    assert.deepEqual(result.environmentKeys, ["PRIVATE_REPOSITORY_TOKEN"]);
    assert.ok(!JSON.stringify(result).includes("secret-value"));
    assert.ok(!JSON.stringify(result).includes("secret=unused"));
  });
});

test("worker checks an absolute local Gradle distribution in the source build", () => {
  fixture(root => {
    mkdirSync(join(root, "android/gradle/wrapper"), { recursive: true });
    const archive = join(root, "gradle-local.zip");
    writeFileSync(archive, "local distribution fixture");
    const wrapper = join(root, "android/gradle/wrapper/gradle-wrapper.properties");
    writeFileSync(wrapper, `distributionUrl=file\\://${archive}\n`);
    assert.equal(workerEnvironmentReferences(root, join(root, "android"), {}).localDistribution, archive);
    rmSync(archive);
    assert.throws(() => workerEnvironmentReferences(root, join(root, "android"), {}),
      /Local Gradle distribution is unavailable/);
    writeFileSync(wrapper, "distributionUrl=file:relative.zip\n");
    assert.throws(() => workerEnvironmentReferences(root, join(root, "android"), {}),
      /absolute file URL/);
  });
});

test("worker checks recorded Test JVM executables without carrying their contents", () => {
  fixture(root => {
    const executable = join(root, "jdk/java");
    writeFileSync(executable, "fixture JVM");
    const selected = workerEnvironmentReferences(root, join(root, "android"), {}, [executable]);
    assert.deepEqual(selected.testJvmExecutables, [executable]);
    rmSync(executable);
    assert.throws(() => workerEnvironmentReferences(root, join(root, "android"), {}, [executable]),
      /Recorded Test JVM executable is unavailable/);
  });
});

test("worker rejects unavailable secret and symlinked private file without copying it", () => {
  fixture(root => {
    writeFileSync(join(root, "private.properties"), "private\n");
    writeFileSync(join(root, "automation/project-inputs.json"), JSON.stringify({
      version: 1, files: ["private.properties"], environmentKeys: ["PRIVATE_REPOSITORY_TOKEN"],
    }));
    assert.throws(() => workerEnvironmentReferences(root, join(root, "android"), {}), /environment key is unavailable/);
    rmSync(join(root, "private.properties"));
    symlinkSync(join(root, "automation/project-inputs.json"), join(root, "private.properties"));
    assert.throws(() => workerEnvironmentReferences(root, join(root, "android"), {
      PRIVATE_REPOSITORY_TOKEN: "value",
    }), /private file is unavailable or unsafe/);
  });
});
