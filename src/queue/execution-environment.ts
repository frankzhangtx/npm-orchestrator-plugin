import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { androidSdkCandidate } from "../config/android-sdk.js";
import { invariant } from "./storage.js";

export interface WorkerEnvironmentReferences {
  sdkDirectory: string | null;
  sdkSource: string | null;
  javaHome: string | null;
  gradleUserHome: string | null;
  localDistribution: string | null;
  testJvmExecutables: string[];
  privateFiles: Array<{ path: string; source: string }>;
  environmentKeys: string[];
}

/** Resolve only declared project inputs. Values remain in the worker environment. */
export function workerEnvironmentReferences(root: string, buildRoot: string,
  environment: Readonly<Record<string, string | undefined>>,
  recordedTestJvms: readonly string[] = []): WorkerEnvironmentReferences {
  const projectRoot = realpathSync(root);
  const selectedBuild = realpathSync(buildRoot);
  const local = androidSdkCandidate(selectedBuild, { environment: {} });
  const sdk = local ?? androidSdkCandidate(selectedBuild, { environment });
  if (sdk) invariant(existsSync(sdk.directory) && lstatSync(sdk.directory).isDirectory(),
    `Selected Android SDK directory is unavailable: ${sdk.source}`);
  const javaHome = environment.JAVA_HOME ? resolve(environment.JAVA_HOME) : null;
  if (javaHome) invariant(existsSync(join(javaHome, "release")) &&
    lstatSync(join(javaHome, "release")).isFile(), "Selected JAVA_HOME lacks a regular JDK release file");
  const gradleUserHome = environment.GRADLE_USER_HOME ? resolve(environment.GRADLE_USER_HOME) : null;
  if (gradleUserHome && existsSync(gradleUserHome))
    invariant(lstatSync(gradleUserHome).isDirectory(), "GRADLE_USER_HOME must be a directory");
  const testJvmExecutables = [...new Set(recordedTestJvms)].sort();
  for (const executable of testJvmExecutables) {
    invariant(isAbsolute(executable) && existsSync(executable) &&
      lstatSync(realpathSync(executable)).isFile(), "Recorded Test JVM executable is unavailable");
  }

  const wrapper = join(selectedBuild, "gradle/wrapper/gradle-wrapper.properties");
  let localDistribution: string | null = null;
  if (existsSync(wrapper)) {
    invariant(lstatSync(wrapper).isFile() && !lstatSync(wrapper).isSymbolicLink(),
      "Gradle wrapper properties must be a regular file");
    const value = readFileSync(wrapper, "utf8").split(/\r?\n/)
      .map(line => /^\s*distributionUrl\s*=\s*(.*?)\s*$/.exec(line)?.[1])
      .find((entry): entry is string => entry !== undefined);
    if (value?.startsWith("file")) {
      const uri = value.replace(/\\:/g, ":");
      invariant(uri.startsWith("file:///"), "Local Gradle distribution requires an absolute file URL");
      localDistribution = fileURLToPath(uri);
      invariant(existsSync(localDistribution) && lstatSync(localDistribution).isFile() &&
        !lstatSync(localDistribution).isSymbolicLink(), "Local Gradle distribution is unavailable or unsafe");
    }
  }

  const declaration = join(projectRoot, "automation/project-inputs.json");
  const privateFiles: WorkerEnvironmentReferences["privateFiles"] = [];
  const environmentKeys: string[] = [];
  if (existsSync(declaration)) {
    invariant(lstatSync(declaration).isFile() && !lstatSync(declaration).isSymbolicLink() &&
      realpathSync(declaration) === declaration &&
      lstatSync(declaration).size <= 64 * 1024, "Project input declaration must be a bounded regular file");
    const value: unknown = JSON.parse(readFileSync(declaration, "utf8"));
    invariant(value !== null && typeof value === "object" && !Array.isArray(value),
      "Project input declaration is invalid");
    const parsed = value as Record<string, unknown>;
    invariant(Object.keys(parsed).sort().join(",") === "environmentKeys,files,version" && parsed.version === 1 &&
      Array.isArray(parsed.files) && parsed.files.length <= 64 &&
      Array.isArray(parsed.environmentKeys) && parsed.environmentKeys.length <= 64,
    "Project input declaration is invalid");
    for (const path of parsed.files) {
      invariant(typeof path === "string" && path.length > 0 && path.length <= 512 &&
        !isAbsolute(path) && !path.includes("\\") && path.split("/").every(part => part && part !== "." && part !== ".."),
      "Declared private file path is invalid");
      const source = resolve(projectRoot, path);
      const localPath = relative(projectRoot, source);
      invariant(localPath !== ".." && !localPath.startsWith(`..${sep}`) && !isAbsolute(localPath),
        "Declared private file escapes the project");
      invariant(existsSync(source) && lstatSync(source).isFile() && !lstatSync(source).isSymbolicLink() &&
        realpathSync(source) === source, `Declared private file is unavailable or unsafe: ${path}`);
      privateFiles.push({ path, source });
    }
    for (const key of parsed.environmentKeys) {
      invariant(typeof key === "string" && /^[A-Z_][A-Z0-9_]{0,127}$/.test(key),
        "Declared environment key is invalid");
      invariant(typeof environment[key] === "string", `Declared environment key is unavailable: ${key}`);
      environmentKeys.push(key);
    }
    invariant(new Set(privateFiles.map(file => file.path)).size === privateFiles.length &&
      new Set(environmentKeys).size === environmentKeys.length, "Project input declaration contains duplicates");
  }
  return { sdkDirectory: sdk?.directory ?? null, sdkSource: sdk?.source ?? null,
    javaHome, gradleUserHome, localDistribution, testJvmExecutables,
    privateFiles, environmentKeys };
}
