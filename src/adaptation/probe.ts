import { readFileSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CAPABILITIES_INIT_SCRIPT } from "../installer/capabilities-script.js";
import type { ProjectCapabilities } from "../installer/project-capabilities.js";

export const ADAPTER_FEATURE_MARKER = "ORCHESTRATOR_ADAPTER_FEATURES=";
export const DEPENDENCY_RESOLUTION_MARKER = "ORCHESTRATOR_PROBE_DEPENDENCY_RESOLUTIONS=";
export interface AdapterFeatures {
  version: 1 | 2 | 3;
  root: string;
  sourceModel: boolean;
  tests: Array<{ task: string; filtering: boolean; listener: boolean; junitXml: boolean;
    framework?: "junit4" | "junit-platform" | "testng" | "unknown" }>;
  devices?: Array<{ task: string; runner: string | null; collector: "android-junit-runner" | "unknown" }>;
}

const featureScript = String.raw`
gradle.projectsEvaluated {
    def methods = { owner, name -> owner.metaClass.methods.any { it.name == name } }
    def tests = []
    def devices = []
    gradle.rootProject.allprojects.each { p ->
        p.tasks.withType(org.gradle.api.tasks.testing.Test).each { t ->
            def xml = t.reports.junitXml
            def options = t.options
            def framework = options instanceof org.gradle.api.tasks.testing.junit.JUnitOptions ? 'junit4' :
                options instanceof org.gradle.api.tasks.testing.junitplatform.JUnitPlatformOptions ? 'junit-platform' :
                options instanceof org.gradle.api.tasks.testing.testng.TestNGOptions ? 'testng' : 'unknown'
            tests.add([task:t.path,
                filtering:methods(t.filter, 'setIncludePatterns'),
                listener:methods(t, 'addTestListener'),
                junitXml:xml != null && xml.hasProperty('required') != null && xml.hasProperty('outputLocation') != null,
                framework:framework])
        }
        def android = p.extensions.findByName('android')
        def runnerValue = android?.defaultConfig?.testInstrumentationRunner
        def runner = runnerValue instanceof org.gradle.api.provider.Provider ? runnerValue.orNull?.toString() : runnerValue?.toString()
        p.tasks.each { t ->
            if (t.name ==~ /^connected[A-Z][A-Za-z0-9]*AndroidTest$/) {
                devices.add([task:t.path, runner:runner,
                    collector:runner in ['androidx.test.runner.AndroidJUnitRunner', 'android.support.test.runner.AndroidJUnitRunner'] ?
                        'android-junit-runner' : 'unknown'])
            }
        }
    }
    if (gradle.rootProject.projectDir.canonicalPath == orchestratorSelectedRoot)
        println('ORCHESTRATOR_PROBE_DEPENDENCY_RESOLUTIONS=' + orchestratorResolutionCount.get())
    println('ORCHESTRATOR_ADAPTER_FEATURES=' + groovy.json.JsonOutput.toJson([
        version:3, root:gradle.rootProject.projectDir.canonicalPath,
        sourceModel:true, tests:tests.sort { it.task }, devices:devices.sort { it.task }
    ]))
}
`;
export function configurationProbeScript(buildRoot: string): string {
  const encoded = Buffer.from(buildRoot).toString("base64");
  const runtime = readFileSync(fileURLToPath(new URL("../../templates/automation/verification/runtime.init.gradle", import.meta.url)), "utf8")
    .replace("gradle.projectsEvaluated {", "gradle.projectsEvaluated {\n    if (gradle.rootProject.projectDir.canonicalPath != orchestratorSelectedRoot) return");
  const resolutionListener = String.raw`
def orchestratorResolutionCount = new java.util.concurrent.atomic.AtomicInteger()
gradle.addListener(new org.gradle.api.artifacts.DependencyResolutionListener() {
    void beforeResolve(org.gradle.api.artifacts.ResolvableDependencies dependencies) { orchestratorResolutionCount.incrementAndGet() }
    void afterResolve(org.gradle.api.artifacts.ResolvableDependencies dependencies) {}
})
`;
  return `def orchestratorSelectedRoot = new String(java.util.Base64.decoder.decode('${encoded}'), 'UTF-8')\n${resolutionListener}\n${runtime}\n${CAPABILITIES_INIT_SCRIPT}\n${featureScript}`;
}
export function parseDependencyResolutions(output: string): number | null {
  const records = output.split(/\r?\n/).filter(line => line.startsWith(DEPENDENCY_RESOLUTION_MARKER));
  if (records.length !== 1) return null;
  const count = records[0]!.slice(DEPENDENCY_RESOLUTION_MARKER.length);
  return /^(?:0|[1-9][0-9]{0,8})$/.test(count) ? Number(count) : null;
}
export function adapterImplementationDigest(): string {
  return createHash("sha256").update(CAPABILITIES_INIT_SCRIPT).update(configurationProbeScript("/"))
    .update(readFileSync(fileURLToPath(new URL("../../templates/automation/verification/runtime.init.gradle", import.meta.url))))
    .update(readFileSync(fileURLToPath(new URL("./registry.js", import.meta.url))))
    .update(readFileSync(fileURLToPath(import.meta.url))).digest("hex");
}
export function parseAdapterFeatures(output: string, buildRoot: string, model?: ProjectCapabilities, gitRoot?: string): AdapterFeatures {
  const records = output.split(/\r?\n/).filter(line => line.startsWith(ADAPTER_FEATURE_MARKER));
  if (!records.length || records.length > 128) throw new Error("Expected bounded adapter feature records");
  const values = records.map(record => JSON.parse(record.slice(ADAPTER_FEATURE_MARKER.length)) as AdapterFeatures);
  if (!model || model.version === 1) {
    if (values.length !== 1) throw new Error("Expected exactly one adapter feature record");
    return validateAdapterFeatures(values[0]!, buildRoot);
  }
  if (!gitRoot) throw new Error("Composite feature records require a Git root");
  const builds = new Map(model.builds!.map(build => [realpathSync(resolve(gitRoot, build.root)), build]));
  const seen = new Set<string>(), tests: AdapterFeatures["tests"] = [], devices: NonNullable<AdapterFeatures["devices"]> = [];
  for (const value of values) {
    if (value.version !== 3 || typeof value.root !== "string") throw new Error("Composite feature record requires V3 identity");
    const root = realpathSync(value.root), build = builds.get(root);
    if (!build || seen.has(root)) throw new Error("Unregistered or duplicate adapter feature build");
    seen.add(root); validateAdapterFeatures(value, value.root);
    if (build.kind === "plugin") continue;
    const qualify = (task: string) => build.id === ":" ? task : build.id + task;
    tests.push(...value.tests.map(test => ({...test, task:qualify(test.task)})));
    devices.push(...(value.devices ?? []).map(device => ({...device, task:qualify(device.task)})));
  }
  if (seen.size !== builds.size) throw new Error("Included build feature records are incomplete");
  return validateAdapterFeatures({version:3,root:buildRoot,sourceModel:true,
    tests:tests.sort((a,b)=>a.task.localeCompare(b.task)),devices:devices.sort((a,b)=>a.task.localeCompare(b.task))},buildRoot);
}
function validateAdapterFeatures(value: AdapterFeatures, buildRoot: string): AdapterFeatures {
  if (![1, 2, 3].includes(value?.version) || value.root !== buildRoot || value.sourceModel !== true || !Array.isArray(value.tests) ||
    (value.version === 3 && !Array.isArray(value.devices)) || (value.version < 3 && value.devices !== undefined))
    throw new Error("Invalid adapter feature identity");
  const names = new Set<string>();
  for (const t of value.tests) {
    if (!t || typeof t.task !== "string" || !/^(:[A-Za-z0-9_.-]+)+$/.test(t.task) || names.has(t.task) ||
      typeof t.filtering !== "boolean" || typeof t.listener !== "boolean" || typeof t.junitXml !== "boolean" ||
      (value.version >= 2 && !["junit4", "junit-platform", "testng", "unknown"].includes(t.framework ?? "")) ||
      (value.version === 1 && t.framework !== undefined))
      throw new Error("Invalid or duplicate adapter Test feature");
    names.add(t.task);
  }
  const deviceNames = new Set<string>();
  for (const device of value.devices ?? []) {
    if (!device || typeof device.task !== "string" || !/^(:[A-Za-z0-9_.-]+)+$/.test(device.task) ||
      deviceNames.has(device.task) || !(device.runner === null || typeof device.runner === "string" &&
        /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(device.runner)) ||
      !["android-junit-runner", "unknown"].includes(device.collector) ||
      (device.collector === "android-junit-runner" && !["androidx.test.runner.AndroidJUnitRunner",
        "android.support.test.runner.AndroidJUnitRunner"].includes(device.runner ?? "")))
      throw new Error("Invalid or duplicate device feature");
    deviceNames.add(device.task);
  }
  return value;
}

