import type { ProjectCapabilities } from "../installer/project-capabilities.js";
import type { AdapterFeatures } from "./probe.js";
import type { AdapterSelection, BuildRuntime, CapabilityStatus } from "./types.js";

export type AdapterFamily = "android-model" | "jvm-evidence" | "device-evidence";
export interface AdapterContext {
  runtime: BuildRuntime;
  model: ProjectCapabilities;
  features: AdapterFeatures;
}
export interface AdapterProbeResult {
  status: CapabilityStatus;
  reason: string;
  capabilities: string[];
}
export interface AdapterRegistration {
  id: string;
  version: 1;
  family: AdapterFamily;
  priority: number;
  requiredCapabilities: readonly string[];
  inputEvidenceFormat: string;
  outputEvidenceFormat: string;
  candidate(context: AdapterContext): boolean;
  probe(context: AdapterContext): AdapterProbeResult;
}
const familyContract: Record<AdapterFamily, {inputs: readonly string[]; outputs: readonly string[]; format: string}> = {
  "android-model": {inputs: ["actual-android-plugin", "evaluated-android-source-model"],
    outputs: ["evaluated-modules", "source-sets", "registered-tasks"], format: "project-capabilities-v1-or-v2"},
  "jvm-evidence": {inputs: ["registered-jvm-test-task", "exact-test-filter", "test-listener", "junit-xml"],
    outputs: ["exact-test-filter", "test-listener", "junit-xml"], format: "jvm-case-results-v1"},
  "device-evidence": {inputs: ["registered-device-task", "device-lease", "exact-runner-filter", "fresh-device-results"],
    outputs: ["registered-device-task", "device-lease", "exact-runner-filter", "fresh-device-results"], format: "device-case-results-v1"},
};

function androidPluginVersions({runtime}: AdapterContext): string[] {
  return runtime.plugins.filter(plugin => plugin.id.startsWith("com.android.")).map(plugin => plugin.version ?? "unknown");
}
const androidModel = (context: AdapterContext): AdapterProbeResult => {
  const versions = androidPluginVersions(context);
  const androidModules = context.model.modules.filter(module => module.type !== "jvm-library");
  if (!versions.length) return {status: "unknown", reason: "No actual Android plugin identity was reported by the configured build.", capabilities: []};
  if (!androidModules.length || !context.features.sourceModel)
    return {status: "unsupported", reason: "The evaluated Android source/task model is unavailable.", capabilities: []};
  return {status: "available", reason: `Actual Android plugin ${versions.join(", ")} and evaluated source/task model passed the feature probe; no task action ran.`,
    capabilities: ["evaluated-modules", "source-sets", "registered-tasks"]};
};
const jvmEvidence = ({model, features}: AdapterContext): AdapterProbeResult => {
  const units = model.modules.flatMap(module => module.tasks.filter(task => task.kind === "unit"));
  if (!units.length) return {status: "unsupported", reason: "No JVM Test task was discovered.", capabilities: []};
  const featuresByTask = new Map(features.tests.map(test => [test.task, test]));
  if (units.some(task => !featuresByTask.has(task.path)))
    return {status: "unknown", reason: "A JVM Test task has no matching build-qualified feature record.", capabilities: []};
  if (units.some(task => {
    const feature = featuresByTask.get(task.path)!;
    return !feature.filtering || !feature.listener || !feature.junitXml;
  })) return {status: "unsupported", reason: "A configured JVM Test task lacks an exact filter, listener or XML capability.", capabilities: []};
  if (features.version >= 2 && units.some(task => featuresByTask.get(task.path)!.framework === "unknown"))
    return {status: "unknown", reason: "A JVM Test task has an unrecognized public framework options type.", capabilities: []};
  if (features.version >= 2 && units.some(task => featuresByTask.get(task.path)!.framework === "testng"))
    return {status: "unsupported", reason: "A JVM Test task uses TestNG, which has no certified case identity collector.", capabilities: []};
  const frameworks = [...new Set(units.map(task => featuresByTask.get(task.path)!.framework ?? "unclassified-v1"))].sort();
  return {status: "available", reason: `Every configured JVM Test task exposes filters, TestListener and XML output; framework options: ${frameworks.join(", ")}. Test bodies have not executed.`,
    capabilities: ["exact-test-filter", "test-listener", "junit-xml", ...frameworks]};
};
const deviceEvidence = ({model, features}: AdapterContext): AdapterProbeResult => {
  const tasks = model.modules.flatMap(module => module.tasks.filter(task => task.kind === "device"));
  if (!tasks.length) return {status: "unsupported", reason: "No device verification task was discovered.", capabilities: []};
  if (features.version < 3 || !features.devices) return {status: "unknown",
    reason: "Device tasks are registered, but runner features were not probed by this profile version.",
    capabilities: ["registered-device-task"]};
  const byTask = new Map(features.devices.map(device => [device.task, device]));
  if (tasks.some(task => !byTask.has(task.path))) return {status: "unknown",
    reason: "A device task has no matching runner feature record.", capabilities: ["registered-device-task"]};
  if (tasks.some(task => byTask.get(task.path)!.collector !== "android-junit-runner")) return {status: "unknown",
    reason: "A device task has no confirmed AndroidJUnitRunner class-filter collector.", capabilities: ["registered-device-task"]};
  return {status: "unknown", reason: "AndroidJUnitRunner class filtering is configured; device ownership and fresh results require a task-specific execution probe.",
    capabilities: ["registered-device-task", "exact-runner-filter", "instrumentation-runner"]};
};

export const PROJECT_ADAPTER_REGISTRY: readonly AdapterRegistration[] = [
  {id: "android-dsl-legacy", version: 1, family: "android-model", priority: 100,
    requiredCapabilities: ["actual-android-plugin", "evaluated-android-source-model"],
    inputEvidenceFormat: "gradle-runtime-v1+project-capabilities-v1-or-v2+adapter-features-v1-or-v2",
    outputEvidenceFormat: "project-capabilities-v1-or-v2",
    candidate: context => androidPluginVersions(context).some(version => /^4\./.test(version)), probe: androidModel},
  {id: "android-dsl", version: 1, family: "android-model", priority: 50,
    requiredCapabilities: ["actual-android-plugin", "evaluated-android-source-model"],
    inputEvidenceFormat: "gradle-runtime-v1+project-capabilities-v1-or-v2+adapter-features-v1-or-v2",
    outputEvidenceFormat: "project-capabilities-v1-or-v2",
    candidate: context => !androidPluginVersions(context).some(version => /^4\./.test(version)), probe: androidModel},
  {id: "jvm-test-listener", version: 1, family: "jvm-evidence", priority: 100,
    requiredCapabilities: ["registered-jvm-test-task", "exact-test-filter", "test-listener", "junit-xml"],
    inputEvidenceFormat: "project-capabilities-v1-or-v2+adapter-features-v1-or-v2", outputEvidenceFormat: "jvm-case-results-v1",
    candidate: () => true, probe: jvmEvidence},
  {id: "android-instrumentation", version: 1, family: "device-evidence", priority: 100,
    requiredCapabilities: ["registered-device-task", "device-lease", "exact-runner-filter", "fresh-device-results"],
    inputEvidenceFormat: "project-capabilities-v1-or-v2+device-probe-v1", outputEvidenceFormat: "device-case-results-v1",
    candidate: () => true, probe: deviceEvidence},
];

export function selectProjectAdapters(
  runtime: BuildRuntime,
  model: ProjectCapabilities,
  features: AdapterFeatures,
  registrations: readonly AdapterRegistration[] = PROJECT_ADAPTER_REGISTRY,
): AdapterSelection[] {
  const ids = new Set<string>();
  for (const registration of registrations) {
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(registration.id) || registration.version !== 1 || ids.has(registration.id) ||
        !["android-model", "jvm-evidence", "device-evidence"].includes(registration.family) ||
        !Number.isInteger(registration.priority) || registration.priority < 0 || registration.priority > 1000 ||
        !Array.isArray(registration.requiredCapabilities) || !registration.requiredCapabilities.length ||
        !registration.requiredCapabilities.every(input => typeof input === "string" && input.length > 0) ||
        typeof registration.inputEvidenceFormat !== "string" || !registration.inputEvidenceFormat ||
        typeof registration.candidate !== "function" || typeof registration.probe !== "function" ||
        registration.outputEvidenceFormat !== familyContract[registration.family].format ||
        !familyContract[registration.family].inputs.every(input => registration.requiredCapabilities.includes(input)))
      throw new Error("Invalid or duplicate project adapter registration");
    ids.add(registration.id);
  }
  const context: AdapterContext = {runtime, model, features};
  const selections: AdapterSelection[] = [];
  for (const family of ["android-model", "jvm-evidence", "device-evidence"] as const) {
    const candidates = registrations.filter(registration => registration.family === family && registration.candidate(context));
    if (!candidates.length) {
      selections.push({id: `unresolved-${family}`, version: 1, status: "unknown", evidenceLevel: "configuration",
        reason: "No registered adapter candidate matches the actual runtime and model.", capabilities: [], testsExecuted: false});
      continue;
    }
    const evaluated = candidates.map(registration => {
      try {
        const result = registration.probe(context);
        if (!result || !["available", "environmentBlocked", "unsupported", "unknown", "stale", "probeFailed"].includes(result.status) ||
            typeof result.reason !== "string" || !result.reason || !Array.isArray(result.capabilities) ||
            !result.capabilities.every(capability => typeof capability === "string" && capability.length > 0))
          throw new Error("Invalid adapter probe result");
        if (result.status === "available" && !familyContract[family].outputs.every(output => result.capabilities.includes(output)))
          return {registration, result: {status: "unsupported" as const,
            reason: "Adapter did not preserve the family's required evidence obligations.", capabilities: []}};
        return {registration, result};
      }
      catch { return {registration, result: {status: "probeFailed" as const,
        reason: "The adapter feature probe failed.", capabilities: []}}; }
    }).sort((a,b) => b.registration.priority - a.registration.priority || a.registration.id.localeCompare(b.registration.id));
    const available = evaluated.filter(entry => entry.result.status === "available");
    const chosen = available[0] ?? evaluated[0]!;
    const ambiguous = available.length > 1 && available[0]!.registration.priority === available[1]!.registration.priority;
    selections.push({id: chosen.registration.id, version: 1,
      status: ambiguous ? "probeFailed" : chosen.result.status, evidenceLevel: "configuration",
      reason: ambiguous ? `Equal-priority adapters ${available[0]!.registration.id} and ${available[1]!.registration.id} both passed; selection is ambiguous.`
        : `${chosen.result.reason} Candidates: ${evaluated.map(entry => `${entry.registration.id}@${entry.registration.version}:${entry.result.status}`).join(", ")}.`,
      capabilities: ambiguous ? [] : chosen.result.capabilities, testsExecuted: false});
  }
  return selections;
}
