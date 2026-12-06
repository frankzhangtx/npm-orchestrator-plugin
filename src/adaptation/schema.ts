import { isAbsolute } from "node:path";
import { validateProjectCapabilities } from "../installer/project-capabilities.js";
import type { AdapterSelection, CapabilityStatus, ProjectProbeLevel, ProjectProfile } from "./types.js";

const levels: readonly ProjectProbeLevel[] = ["static", "configuration", "graph"];
const statuses: readonly CapabilityStatus[] = ["available", "environmentBlocked", "unsupported", "unknown", "stale", "probeFailed"];
const digest = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const fail = (message: string): never => { throw new Error(`Invalid project profile: ${message}`); };
function keys(value: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): void {
  if (required.some(key => !Object.hasOwn(value, key)) || Object.keys(value).some(key => !required.includes(key) && !optional.includes(key)))
    fail("unexpected or missing fields");
}
function stringList(value: unknown, maximum: number): value is string[] {
  return Array.isArray(value) && value.length <= maximum && value.every(item => typeof item === "string" && item.length > 0 && item.length <= 1024);
}
function validAdapter(value: unknown): value is AdapterSelection {
  if (!record(value)) return false;
  keys(value, ["id", "version", "status", "evidenceLevel", "reason", "capabilities", "testsExecuted"]);
  return typeof value.id === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(value.id) && value.version === 1 &&
    statuses.includes(value.status as CapabilityStatus) && (value.evidenceLevel === "static" || value.evidenceLevel === "configuration") &&
    typeof value.reason === "string" && value.reason.length > 0 && stringList(value.capabilities, 128) &&
    new Set(value.capabilities).size === value.capabilities.length && value.testsExecuted === false;
}

/** Structural validation does not make a profile authoritative; its input binding must also be current. */
export function validateProjectProfile(value: unknown): ProjectProfile {
  if (!record(value)) throw new Error("Invalid project profile: profile must be an object");
  keys(value, ["version", "generatedAt", "requestedLevel", "evidenceLevel", "status", "project", "installation",
    "staticDetection", "versionHints", "runtime", "capabilities", "adapters", "observations", "diagnostics", "inputsSha256", "inputs", "graph", "execution"], ["inputInvocation", "cache"]);
  if (value.cache !== undefined) {
    const cache = value.cache;
    if (!record(cache)) throw new Error("Invalid project profile: invalid cache account");
    keys(cache, ["facts", "graph", "graphReason", "verificationPlan", "executionEvidence"]);
    if (cache.facts !== "fresh" || !["fresh", "reused", "notRequested", "unavailable"].includes(cache.graph as string) ||
        typeof cache.graphReason !== "string" || cache.graphReason.length > 512 ||
        cache.verificationPlan !== "notCached" || cache.executionEvidence !== "neverReused")
      fail("invalid cache account");
  }
  if (value.version !== 1 || typeof value.generatedAt !== "string" || !Number.isFinite(Date.parse(value.generatedAt)) ||
      !levels.includes(value.requestedLevel as ProjectProbeLevel) || !levels.includes(value.evidenceLevel as ProjectProbeLevel) ||
      levels.indexOf(value.evidenceLevel as ProjectProbeLevel) > levels.indexOf(value.requestedLevel as ProjectProbeLevel) ||
      !statuses.includes(value.status as CapabilityStatus)) fail("invalid version, level or status");
  const project = value.project;
  if (!record(project)) throw new Error("Invalid project profile: project identity missing");
  keys(project, ["gitRoot", "buildRoot", "identity"]);
  if (typeof project.identity !== "string" || project.identity.length === 0 || project.identity.length > 512 ||
      !(project.gitRoot === null || typeof project.gitRoot === "string" && isAbsolute(project.gitRoot)) ||
      !(project.buildRoot === null || typeof project.buildRoot === "string" && isAbsolute(project.buildRoot))) fail("invalid project identity");
  if (project.buildRoot !== null && project.gitRoot === null) fail("build root lacks Git identity");
  const installation = value.installation;
  if (!record(installation)) throw new Error("Invalid project profile: installation missing");
  keys(installation, ["state", "health", "version", "diagnostics"], ["recommendations"]);
  const expectedHealth: Record<string, string> = { absent: "notInstalled", legacy: "migrationRequired", managed: "healthy", drift: "unhealthy" };
  if (typeof installation.state !== "string" || expectedHealth[installation.state] !== installation.health ||
      !(installation.version === null || typeof installation.version === "string" && installation.version.length <= 64) ||
      !stringList(installation.diagnostics, 128) ||
      (installation.recommendations !== undefined && !stringList(installation.recommendations, 16))) fail("invalid installation state");
  const detection = value.staticDetection;
  if (!record(detection)) throw new Error("Invalid project profile: static detection missing");
  if (detection.gitRoot !== project.gitRoot || detection.projectRoot !== project.buildRoot ||
      typeof detection.requestedDirectory !== "string" || !isAbsolute(detection.requestedDirectory) ||
      typeof detection.isGitRepository !== "boolean" || typeof detection.isAndroidProject !== "boolean" ||
      !["kotlin", "groovy", "mixed", "unknown"].includes(detection.dsl as string) ||
      !(detection.settingsFile === null || typeof detection.settingsFile === "string" && isAbsolute(detection.settingsFile)) ||
      !Array.isArray(detection.modules) || !Array.isArray(detection.errors) || !Array.isArray(detection.warnings)) fail("static detection does not match identity");
  const configuredAndroid = record(value.capabilities) && Array.isArray(value.capabilities.modules) &&
    value.capabilities.modules.some(module => record(module) && module.type !== "jvm-library");
  if (value.status === "available" && (!detection.isGitRepository || (!detection.isAndroidProject && !configuredAndroid) || detection.settingsFile === null))
    fail("available status lacks a detected Android build");
  if (!Array.isArray(value.versionHints) || value.versionHints.length > 32 || !value.versionHints.every(hint => {
    if (!record(hint)) return false;
    keys(hint, ["kind", "value", "source", "certainty"]);
    return ["gradle", "agp", "kotlin"].includes(hint.kind as string) &&
      typeof hint.value === "string" && /^[0-9][A-Za-z0-9.+_-]{0,63}$/.test(hint.value) &&
      typeof hint.source === "string" && /^[A-Za-z0-9._/-]+$/.test(hint.source) &&
      hint.certainty === "declared";
  })) fail("invalid static version hints");
  if (value.capabilities !== null) {
    if (project.gitRoot === null || value.runtime === null || value.evidenceLevel === "static") fail("capabilities lack configuration evidence");
    validateProjectCapabilities(value.capabilities, project.gitRoot as string);
  }
  if (value.runtime !== null) {
    const runtime = value.runtime;
    if (!record(runtime)) throw new Error("Invalid project profile: runtime lacks configuration evidence");
    if (value.evidenceLevel === "static") fail("runtime lacks configuration evidence");
    keys(runtime, ["version", "gradleVersion", "javaVersion", "javaHome", "javaVendor", "plugins", "tests"], ["androidEnvironment"]);
    if (runtime.version !== 1 || ![runtime.gradleVersion, runtime.javaVersion, runtime.javaHome, runtime.javaVendor].every(item => typeof item === "string" && item.length > 0) ||
        !isAbsolute(runtime.javaHome as string) || !Array.isArray(runtime.plugins) || !Array.isArray(runtime.tests)) fail("invalid runtime record");
    if (!(runtime.plugins as unknown[]).every((item: unknown) => record(item) &&
      [item.project, item.id, item.implementation].every(value => typeof value === "string" && value.length > 0) &&
      (item.version === null || typeof item.version === "string") &&
      (item.artifactSha256 === null || digest(item.artifactSha256)) &&
      (item.artifactPath === undefined || item.artifactPath === null ||
        typeof item.artifactPath === "string" && isAbsolute(item.artifactPath)))) fail("invalid plugin artifact record");
    if (runtime.androidEnvironment !== undefined && (!Array.isArray(runtime.androidEnvironment) ||
      !runtime.androidEnvironment.every(item => record(item) &&
        ["project", "sdkDirectory", "ndkVersion", "ndkDirectory", "compileSdk"].every(key => Object.hasOwn(item, key)) &&
        Object.keys(item).every(key => ["project", "sdkDirectory", "ndkVersion", "ndkDirectory", "compileSdk",
          "buildToolsVersion", "nativeBuildRequired"].includes(key)) &&
        typeof item.project === "string" && /^:(?:[A-Za-z0-9_.-]+(?::[A-Za-z0-9_.-]+)*)?$/.test(item.project) &&
        [item.sdkDirectory, item.ndkDirectory].every(path => path === null || typeof path === "string" && isAbsolute(path)) &&
        [item.ndkVersion, item.compileSdk, item.buildToolsVersion].every(version => version === undefined || version === null || typeof version === "string" && version.length <= 128) &&
        (item.nativeBuildRequired === undefined || item.nativeBuildRequired === null || typeof item.nativeBuildRequired === "boolean"))))
      fail("invalid evaluated Android SDK/NDK record");
  }
  if (!Array.isArray(value.adapters) || value.adapters.length > 32 || !value.adapters.every(validAdapter) ||
      new Set(value.adapters.map(adapter => adapter.id)).size !== value.adapters.length ||
      value.adapters.some(adapter => levels.indexOf(adapter.evidenceLevel) > levels.indexOf(value.evidenceLevel as ProjectProbeLevel))) fail("invalid adapter selections");
  if (!Array.isArray(value.observations) || value.observations.length > 10000 ||
      !value.observations.every(item => {
        if (!record(item)) return false;
        keys(item, ["id", "status", "evidenceLevel", "source", "reason"]);
        return typeof item.id === "string" && /^[A-Za-z0-9_.:-]{1,512}$/.test(item.id) &&
          statuses.includes(item.status as CapabilityStatus) && levels.includes(item.evidenceLevel as ProjectProbeLevel) &&
          levels.indexOf(item.evidenceLevel as ProjectProbeLevel) <= levels.indexOf(value.evidenceLevel as ProjectProbeLevel) &&
          ["staticDetection", "installation", "runtime", "capabilityModel", "featureProbe", "graph"].includes(item.source as string) &&
          typeof item.reason === "string" && item.reason.length > 0 && item.reason.length <= 4096;
      }) || new Set(value.observations.map(item => item.id)).size !== value.observations.length) fail("invalid capability observations");
  if (!Array.isArray(value.diagnostics) || value.diagnostics.length > 128 || !value.diagnostics.every(item => {
    if (!record(item)) return false;
    keys(item, ["code", "status", "summary", "nextAction"]);
    return typeof item.code === "string" && /^[A-Z][A-Z0-9_]{2,127}$/.test(item.code) &&
      item.status !== "available" && statuses.includes(item.status as CapabilityStatus) &&
      [item.summary, item.nextAction].every(text => typeof text === "string" && text.length > 0 && text.length <= 4096);
  })) fail("invalid diagnostics");
  const inputs = value.inputs;
  if (!record(inputs)) throw new Error("Invalid project profile: input binding missing");
  keys(inputs, ["sha256", "complete", "files", "unknownInputs", "environmentKeys", "algorithm"]);
  if (!digest(inputs.sha256) || value.inputsSha256 !== inputs.sha256 || typeof inputs.complete !== "boolean" ||
      !stringList(inputs.files, 10000) || !stringList(inputs.unknownInputs, 10000) || !stringList(inputs.environmentKeys, 1024) ||
      inputs.complete !== (inputs.unknownInputs.length === 0) || inputs.algorithm !== "hmac-sha256") fail("invalid input binding");
  if (value.inputInvocation !== undefined) {
    const invocation = value.inputInvocation;
    if (!record(invocation)) throw new Error("Invalid project profile: invalid input invocation");
    keys(invocation, ["entries", "gradleArguments"]);
    if (!Array.isArray(invocation.entries) || invocation.entries.length > 128 ||
        !invocation.entries.every(entry => typeof entry === "string" && /^(:[A-Za-z0-9_.-]+)+$/.test(entry)) ||
        new Set(invocation.entries).size !== invocation.entries.length ||
        !Array.isArray(invocation.gradleArguments) || invocation.gradleArguments.length > 2 ||
        !invocation.gradleArguments.every(argument => argument === "--offline" || argument === "--no-daemon") ||
        new Set(invocation.gradleArguments).size !== invocation.gradleArguments.length) fail("invalid input invocation");
  }
  if (value.graph !== null) {
    const graph = value.graph;
    if (!record(graph)) throw new Error("Invalid project profile: graph lacks graph-level evidence");
    if (value.evidenceLevel !== "graph") fail("graph lacks graph-level evidence");
    keys(graph, ["status", "entries", "nodes", "unknown", "outputSha256", "actionsExecuted"]);
    if (!statuses.includes(graph.status as CapabilityStatus) || !stringList(graph.entries, 128) ||
        !Array.isArray(graph.nodes) || !Array.isArray(graph.unknown) || !digest(graph.outputSha256) || graph.actionsExecuted !== false) fail("invalid graph record");
  }
  const execution = value.execution;
  if (!record(execution)) throw new Error("Invalid project profile: execution declaration missing");
  keys(execution, ["testsExecuted", "taskActionsExecuted", "configurationMayAccessRepositoriesAndCaches"], ["probeSideEffects"]);
  if (execution.testsExecuted !== false || execution.taskActionsExecuted !== false ||
      typeof execution.configurationMayAccessRepositoriesAndCaches !== "boolean") fail("doctor cannot claim task execution");
  if (execution.probeSideEffects !== undefined) {
    const effects = execution.probeSideEffects;
    if (!record(effects)) throw new Error("Invalid project profile: probe side effects missing");
    keys(effects, ["projectCacheChanges", "gradleUserCacheChanges", "dependencyResolutions", "cacheAttribution"]);
    if (![effects.projectCacheChanges, effects.gradleUserCacheChanges, effects.dependencyResolutions].every(count =>
      count === null || Number.isSafeInteger(count) && (count as number) >= 0) || effects.cacheAttribution !== "timeWindowOnly")
      fail("invalid probe side effects");
  }
  if (value.status === "available" && (project.gitRoot === null || project.buildRoot === null ||
      !inputs.complete || value.evidenceLevel !== value.requestedLevel ||
      value.evidenceLevel !== "static" && (value.runtime === null || value.capabilities === null) ||
      value.evidenceLevel === "graph" && (!record(value.graph) || value.graph.status !== "available")))
    fail("available status lacks complete requested evidence");
  return value as unknown as ProjectProfile;
}
