import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { detectAndroidProject } from "../installer/android-project.js";
import { INSTALLATION_MANIFEST_RELATIVE_PATH, readInstallationManifest, verifyInstallationIntegrity } from "../installer/install-manifest.js";
import { parseProjectCapabilities } from "../installer/project-capabilities.js";
import { projectIdentity, projectInputBinding } from "./fingerprint.js";
import { discoverGradleRoots } from "./roots.js";
import { scanVersionHints } from "./version-hints.js";
import { configurationProbeScript, parseAdapterFeatures, parseDependencyResolutions } from "./probe.js";
import { selectProjectAdapters } from "./registry.js";
import { runProfileProcess } from "./process.js";
import { captureCacheSnapshot, changedCacheEntries } from "./side-effects.js";
import { validateProjectProfile } from "./schema.js";
import { readStoredProjectProfile } from "./profile-store.js";
import type { BuildRuntime, ProfileDiagnostic, ProfileGraphAnalysis, ProfileInstallation, ProfileObservation, ProjectProfile, ProjectProfileOptions } from "./types.js";

const parseBuildRuntime = (createRequire(import.meta.url)("../../templates/automation/verification/project.cjs") as {
  parseBuildRuntime(output: string): BuildRuntime;
}).parseBuildRuntime;
const analyzeBuildGraph = (createRequire(import.meta.url)("../../templates/automation/verification/build-policy.cjs") as {
  analyze(root: string, entries: string[], options: { timeoutMs: number; args: readonly string[];
    environment: Readonly<Record<string, string | undefined>>; cancelFile?: string }): ProfileGraphAnalysis;
}).analyze;
const sha = (value: string): string => createHash("sha256").update(value).digest("hex");
const diagnostic = (code: string, status: ProfileDiagnostic["status"], summary: string, nextAction: string): ProfileDiagnostic =>
  ({ code, status, summary, nextAction });

function inspectInstallation(root: string | null): ProfileInstallation {
  if (root === null) return { state: "absent", health: "notInstalled", version: null, diagnostics: ["Git root unavailable"],
    recommendations: ["Select a Git-contained Android project before installing the orchestrator."] };
  const path = join(root, INSTALLATION_MANIFEST_RELATIVE_PATH);
  if (existsSync(path)) {
    try {
      const manifest = readInstallationManifest(root);
      const integrity = verifyInstallationIntegrity(root);
      if (integrity.ok) return { state: "managed", health: "healthy", version: manifest.package.version, diagnostics: [],
        recommendations: ["Keep the managed installation and refresh project capability evidence when build inputs change."] };
      return { state: "drift", health: "unhealthy", version: manifest.package.version,
        diagnostics: ["Managed file or backup integrity differs from the manifest"],
        recommendations: ["Inspect the changed managed files and backups; repair from verified ownership evidence before upgrading."] };
    } catch {
      return { state: "drift", health: "unhealthy", version: null, diagnostics: ["Installation manifest cannot be verified"],
        recommendations: ["Inspect the manifest and installation backups; do not overwrite unverified managed files."] };
    }
  }
  const config = join(root, "automation/config.json");
  if (existsSync(config)) {
    try {
      const value = JSON.parse(readFileSync(config, "utf8")) as { schemaVersion?: unknown };
      return { state: "legacy", health: "migrationRequired", version: String(value.schemaVersion ?? "unknown"),
        diagnostics: ["Configuration exists without a managed installation manifest"],
        recommendations: ["Back up manual agents, commands, configuration, contracts and evidence; resolve ownership conflicts before migration. Do not synthesize a managed manifest."] };
    } catch {
      return { state: "legacy", health: "migrationRequired", version: null,
        diagnostics: ["Unreadable manual configuration without a managed installation manifest"],
        recommendations: ["Repair or preserve the unreadable manual configuration before attempting migration."] };
    }
  }
  return { state: "absent", health: "notInstalled", version: null, diagnostics: [],
    recommendations: ["Review the project capability profile, then use the official init command in a clean project copy."] };
}

export function inspectProjectProfile(options: ProjectProfileOptions): ProjectProfile {
  const startedAt = performance.now();
  const requestedLevel = options.level ?? "static";
  if (!["static", "configuration", "graph"].includes(requestedLevel)) throw new Error("Unsupported project probe level");
  if (options.timeoutMs !== undefined && (!Number.isInteger(options.timeoutMs) || options.timeoutMs < 1000 || options.timeoutMs > 300000))
    throw new Error("Project probe timeout must be from 1000 to 300000 ms");
  if (options.cancelFile !== undefined && !isAbsolute(options.cancelFile))
    throw new Error("Project probe cancellation file must be absolute");
  const totalBudgetMs = options.timeoutMs ?? (requestedLevel === "graph" ? 300_000 : 180_000);
  const remainingBudgetMs = (): number => Math.max(0, Math.floor(totalBudgetMs - (performance.now() - startedAt)));
  if (options.gradleArguments?.some(argument => argument !== "--offline" && argument !== "--no-daemon"))
    throw new Error("Configuration probing only accepts --offline and --no-daemon Gradle arguments");
  const detection = detectAndroidProject(options.targetDirectory);
  const root = detection.gitRoot;
  const buildRoot = detection.projectRoot;
  const environment = { ...process.env, ...options.environment };
  const diagnostics: ProfileDiagnostic[] = [];
  const buildCandidates = root && !buildRoot ? discoverGradleRoots(root) : [];
  if (!root || !buildRoot && buildCandidates.length === 0)
    diagnostics.push(diagnostic("ANDROID_PROJECT_UNAVAILABLE", "unsupported",
    "The target does not contain a confirmed Android build.", "Select a Git-contained Android Gradle build root."));
  if (root && buildRoot && requestedLevel === "static" && !detection.isAndroidProject)
    diagnostics.push(diagnostic("ANDROID_MODULE_UNCONFIRMED", "unknown",
      "Gradle settings were found, but static declarations do not confirm an Android module.",
      "Request configuration probing to check plugins applied indirectly."));
  if (root && !buildRoot) {
    if (buildCandidates.length > 1) diagnostics.push(diagnostic("BUILD_ROOT_AMBIGUOUS", "unknown",
      `Multiple Gradle settings roots were found: ${buildCandidates.map(path => path.slice(root.length + 1) || ".").join(", ").slice(0, 2000)}.`,
      "Select one explicit build directory before configuration probing."));
    else if (buildCandidates.length === 1) diagnostics.push(diagnostic("BUILD_ROOT_CANDIDATE", "unknown",
      `A nested Gradle settings root was found: ${buildCandidates[0]!.slice(root.length + 1)}.`,
      "Select that build directory explicitly before configuration probing."));
  }
  if (buildRoot && !detection.gradleWrapper?.complete) diagnostics.push(diagnostic("WRAPPER_UNAVAILABLE", "environmentBlocked",
    "The selected Gradle wrapper is incomplete.", "Restore the wrapper script and properties before configuration probing."));
  const installation = inspectInstallation(root);
  const versionHints = scanVersionHints(buildRoot);
  if (installation.state === "drift") diagnostics.push(diagnostic("INSTALLATION_DRIFT", "stale",
    "The managed installation differs from its manifest.", "Repair the original installation from verified ownership evidence."));
  let evidenceLevel: ProjectProfile["evidenceLevel"] = "static";
  let runtime: BuildRuntime | null = null;
  let capabilities: ProjectProfile["capabilities"] = null;
  let adapters: ProjectProfile["adapters"] = [];
  let graph: ProjectProfile["graph"] = null;
  let configurationAttempted = false;
  let graphCache: NonNullable<ProjectProfile["cache"]>["graph"] = requestedLevel === "graph" ? "unavailable" : "notRequested";
  let graphCacheReason = requestedLevel === "graph" ? "Configuration facts are not yet available." : "Graph analysis was not requested.";
  let graphCacheInputSha256: string | null = null;
  let probeSideEffects: NonNullable<ProjectProfile["execution"]["probeSideEffects"]> | undefined;
  if (requestedLevel !== "static" && root && buildRoot && detection.gradleWrapper?.complete) {
    configurationAttempted = true;
    const canonicalBuildRoot = realpathSync(buildRoot);
    const temporary = mkdtempSync(join(tmpdir(), "orchestrator-project-profile-"));
    try {
      const script = join(temporary, "profile.init.gradle");
      writeFileSync(script, configurationProbeScript(canonicalBuildRoot), { flag: "wx", mode: 0o600 });
      const scan = (directory: string) => captureCacheSnapshot(directory, Math.min(100, remainingBudgetMs()));
      const projectCache = join(buildRoot, ".gradle");
      const userCache = resolve(buildRoot, environment.GRADLE_USER_HOME || join(homedir(), ".gradle"), "caches");
      const projectBefore = scan(projectCache), userBefore = scan(userCache);
      const result = (options.runProcess ?? runProfileProcess)(detection.gradleWrapper.script,
        ["help", "--no-configuration-cache", ...(options.gradleArguments?.includes("--no-daemon") ? [] : ["--no-daemon"]), "--init-script", script, "--console=plain", "--quiet", ...(options.gradleArguments ?? [])],
        { cwd: buildRoot, timeoutMs: Math.max(1, Math.min(180_000, remainingBudgetMs())), environment,
          ...(options.cancelFile === undefined ? {} : { cancelFile: options.cancelFile }) });
      const projectAfter = scan(projectCache), userAfter = scan(userCache);
      probeSideEffects = { projectCacheChanges: changedCacheEntries(projectBefore, projectAfter),
        gradleUserCacheChanges: changedCacheEntries(userBefore, userAfter),
        dependencyResolutions: parseDependencyResolutions(result.stdout), cacheAttribution: "timeWindowOnly" };
      if (result.error || result.status !== 0) {
        // Gradle wrappers may print startup failures (including invalid JAVA_HOME)
        // to stdout, even though Gradle itself normally reports errors on stderr.
        const message = [result.error, result.stderr, result.stdout].filter(Boolean).join("\n");
        const timedOut = /timed? out|time budget exhausted/i.test(message);
        const cancelled = /Analysis cancel requested|Analysis supervisor interrupted/i.test(message);
        const launchPermission = /(?:^|\W)(?:EACCES|EPERM)(?:\W|$)|permission denied/i.test(result.error ?? "");
        const jdkIssue = /JAVA_HOME|java executable|Unsupported class file major version|Unsupported Java|Could not determine java version/i.test(message);
        const sdkIssue = /SDK/i.test(message);
        const category = cancelled ? "probe cancellation" : launchPermission ? "Gradle wrapper launch permission" : jdkIssue ? "JDK/bytecode compatibility" : sdkIssue ? "Android SDK" :
          /distribution|wrapper/i.test(message) ? "Gradle wrapper" : timedOut ? "probe timeout" :
          /No such file|not found/i.test(message) ? "missing local input" : "Gradle configuration";
        diagnostics.push(diagnostic("CONFIGURATION_PROBE_FAILED",
          cancelled || launchPermission || jdkIssue || sdkIssue || /distribution|No such file/i.test(message) || timedOut ? "environmentBlocked" : "probeFailed",
          `${category} probe failed with exit status ${result.status ?? "unavailable"}; raw Gradle output is not included in the profile.`,
          "Check the wrapper, JDK, SDK and dependencies, then rerun configuration probing."));
      } else {
        try {
          runtime = parseBuildRuntime(result.stdout);
          for (const android of runtime.androidEnvironment ?? []) {
            if (!android.sdkDirectory) diagnostics.push(diagnostic("ANDROID_SDK_UNRESOLVED", "environmentBlocked",
              `The evaluated Android SDK location is unresolved for ${android.project}.`,
              "Configure an Android SDK for the selected build and repeat configuration probing."));
            if (android.nativeBuildRequired === true && !android.ndkDirectory)
              diagnostics.push(diagnostic("ANDROID_NDK_UNRESOLVED", "environmentBlocked",
                `The evaluated native build requires an NDK that is unresolved for ${android.project}.`,
                "Install the selected NDK or configure its location, then repeat configuration probing."));
          }
          capabilities = parseProjectCapabilities(result.stdout, root, buildRoot) ?? null;
          if (!capabilities) throw new Error("No complete capability model was emitted");
          const features = parseAdapterFeatures(result.stdout, canonicalBuildRoot, capabilities, root);
          adapters = selectProjectAdapters(runtime, capabilities, features);
          const androidAdapter = adapters[0];
          if (androidAdapter?.status !== "available") diagnostics.push(diagnostic("ANDROID_MODEL_ADAPTER_UNAVAILABLE",
            androidAdapter?.status ?? "unknown", "The evaluated Android model has no confirmed adapter.",
            "Inspect actual plugin identity and the source/task feature records before planning a task."));
          evidenceLevel = "configuration";
        } catch (error) {
          runtime = null; capabilities = null;
          if (error instanceof Error && /^Gradle 6\.7 requires an actual build JVM/.test(error.message))
            diagnostics.push(diagnostic("BUILD_JVM_INCOMPATIBLE", "environmentBlocked",
              "The actual Gradle 6.7 build JVM is outside its supported Java 8 through 15 range.",
              "Select a compatible build JVM and repeat configuration probing."));
          else if (error instanceof Error && /unsafe repository path|symbolic-link source or module path|outside repository|outside selected build/.test(error.message))
            diagnostics.push(diagnostic("BUILD_IDENTITY_OUTSIDE_REPOSITORY", "unsupported",
              "An evaluated build, module or source root crosses the repository boundary or a symbolic link.",
              "Use regular in-repository build and source paths, then repeat configuration probing."));
          else if (error instanceof Error && /included build|unregistered build output|unresolved dependency build identity|ambiguous.*build/.test(error.message))
            diagnostics.push(diagnostic("BUILD_IDENTITY_UNRESOLVED", "unknown",
              "Included build output or a cross-build dependency cannot be assigned a unique build identity.",
              "Inspect included build aliases and dependency substitutions, then repeat configuration probing."));
          else diagnostics.push(diagnostic("CONFIGURATION_OUTPUT_INVALID", "probeFailed",
            "Gradle emitted incomplete or invalid runtime, capability or feature records.",
            "Inspect the emitted runtime and capability records, then repeat the probe."));
        }
      }
    } finally { rmSync(temporary, { recursive: true, force: true }); }
  }
  if (requestedLevel === "graph" && evidenceLevel === "configuration" && buildRoot && capabilities) {
    const entries = [...(options.entries ?? [])];
    const validEntries = entries.length > 0 && entries.length <= 32 && new Set(entries).size === entries.length &&
      entries.every(entry => /^(?::[A-Za-z0-9_.-]+)+$/.test(entry));
    if (!validEntries) diagnostics.push(diagnostic("GRAPH_ENTRIES_REQUIRED", "unknown",
      "Graph probing requires one to 32 distinct, exact Gradle task paths.", "Select the exact configured task entries."));
    else {
      const observed = new Map<string, number>();
      for (const module of capabilities.modules)
        for (const task of module.tasks) observed.set(task.path, (observed.get(task.path) ?? 0) + 1);
      if (entries.some(entry => observed.get(entry) !== 1)) diagnostics.push(diagnostic("GRAPH_ENTRY_UNCONFIRMED", "unknown",
        "A selected graph entry is absent or ambiguous in the configured build tree.",
        "Refresh configuration discovery and choose a unique build-qualified task."));
      else if (remainingBudgetMs() < 1000) diagnostics.push(diagnostic("GRAPH_BUDGET_EXHAUSTED", "environmentBlocked",
        "The project probe time budget was exhausted before graph analysis.",
        "Increase the bounded probe budget or resolve slow configuration inputs before retrying."));
      else {
        const currentInputs = projectInputBinding({ gitRoot: root, buildRoot, environment, runtime,
          ...(options.fingerprintKey === undefined ? {} : { fingerprintKey: options.fingerprintKey }),
          capabilities, staticDetection: detection, entries,
          ...(options.gradleArguments === undefined ? {} : { gradleArguments: options.gradleArguments }) });
        graphCacheInputSha256 = currentInputs.sha256;
        let cached: ProjectProfile | null = null;
        try { cached = readStoredProjectProfile(buildRoot)?.profile ?? null; }
        catch { graphCacheReason = "Stored graph profile is unreadable or invalid; run a fresh analysis."; }
        if (options.cancelFile === undefined && currentInputs.complete && cached?.inputs.complete && cached.inputsSha256 === currentInputs.sha256 &&
            cached.graph?.status === "available" && JSON.stringify(cached.graph.entries) === JSON.stringify(entries) &&
            cached.project.identity === projectIdentity(root!, buildRoot)) {
          graph = cached.graph;
          evidenceLevel = "graph";
          graphCache = "reused";
          graphCacheReason = "The complete input binding and exact graph entries match the stored profile; no task actions were run.";
        } else {
          graphCache = "fresh";
          graphCacheReason = options.cancelFile !== undefined ? "A cancellable graph request runs fresh analysis." :
            !currentInputs.complete ? "The current input binding is incomplete; the graph cannot be reused." :
            cached ? "Stored graph entries, status, or input binding differ; run a fresh analysis." :
              "No reusable stored graph matches this build and entry set.";
        try {
          const timeoutMs = Math.min(120_000, remainingBudgetMs());
          const report = (options.runGraphAnalysis ?? ((root, selected, budget, args) => analyzeBuildGraph(root, selected, {
            timeoutMs: budget, args, environment, ...(options.cancelFile === undefined ? {} : { cancelFile: options.cancelFile }) })))
            (buildRoot, entries, timeoutMs, options.gradleArguments ?? []);
          if (JSON.stringify(report.entries) !== JSON.stringify(entries) || !/^[a-f0-9]{64}$/.test(report.result.outputSha256) ||
              !Array.isArray(report.nodes) || !Array.isArray(report.unknown)) throw new Error("Invalid graph result");
          graph = { status: report.result.ok && report.unknown.length === 0 ? "available" : "unknown",
            entries, nodes: report.nodes, unknown: report.unknown, outputSha256: report.result.outputSha256, actionsExecuted: false };
          evidenceLevel = "graph";
          if (graph.status !== "available") diagnostics.push(diagnostic("GRAPH_PROBE_INCOMPLETE", "unknown",
            report.result.error ? "The selected build graph could not be confirmed; raw Gradle diagnostics are retained outside the profile." :
              `${report.unknown.length} task actions could not be classified.`,
            "Inspect the graph evidence and refresh the selected entries before approval."));
        } catch {
          diagnostics.push(diagnostic("GRAPH_PROBE_FAILED", "probeFailed",
            "The selected graph analysis failed or emitted invalid evidence.",
            "Check the selected wrapper and bounded analysis inputs, then retry graph probing."));
        }
        }
      }
    }
  }
  const inputs = projectInputBinding({ gitRoot: root, buildRoot, environment, runtime,
    ...(options.fingerprintKey === undefined ? {} : { fingerprintKey: options.fingerprintKey }),
    capabilities, staticDetection: detection, ...(options.entries === undefined ? {} : { entries: options.entries }),
    ...(options.gradleArguments === undefined ? {} : { gradleArguments: options.gradleArguments }) });
  if (graph && graphCacheInputSha256 !== null && (!inputs.complete || inputs.sha256 !== graphCacheInputSha256)) {
    graph = null;
    evidenceLevel = "configuration";
    graphCache = "unavailable";
    graphCacheReason = "Project inputs changed during graph inspection; refresh the profile.";
    diagnostics.push(diagnostic("GRAPH_INPUT_CHANGED", "stale",
      "Project inputs changed during graph inspection.", "Refresh the profile and reanalyze the graph."));
  }
  if (!inputs.complete) {
    const unsupported = inputs.unknownInputs.filter(input => /^(?:dynamic-|configuration-file-read:|applied-script-unbound:|external-applied-script:|unbound-system-property:|unbound-maven-local:|user-init-indirect-input:)/.test(input));
    const declarations = inputs.unknownInputs.filter(input => input.startsWith("undeclared-literal-file-read:"));
    const unresolved = inputs.unknownInputs.filter(input => !unsupported.includes(input) && !declarations.includes(input));
    if (unsupported.length) diagnostics.push(diagnostic("INPUT_MODEL_UNSUPPORTED", "unsupported",
      `Build reads outside the supported input model: ${unsupported.join(", ").slice(0, 1000)}`,
      "Use an adapter that binds these exact reads, or explicitly revise the build to a supported input form; a file/environment declaration alone cannot authorize dynamic inputs. See docs/INPUT-BINDING.md."));
    if (declarations.length) diagnostics.push(diagnostic("INPUT_DECLARATION_REQUIRED", "unknown",
      `Direct literal file reads need exact declarations: ${declarations.join(", ").slice(0, 1000)}`,
      "Add the repository-relative ordinary files used by direct file('...').readText()/readBytes() calls to automation/project-inputs.json files, then refresh. Restore missing files first; declarations do not authorize other reads."));
    if (unresolved.length) diagnostics.push(diagnostic("INPUT_BINDING_INCOMPLETE", "unknown",
      `Required input bindings are unavailable: ${unresolved.join(", ").slice(0, 1000)}`,
      "Restore or correct the listed files, environment keys, declaration or probe evidence, then refresh the profile. Keep unbound inputs blocked; refreshing alone does not resolve missing inputs."));
  }
  let identity = `unresolved:${sha(resolve(options.targetDirectory))}`;
  if (root && buildRoot) {
    try { identity = projectIdentity(root, buildRoot); }
    catch { diagnostics.push(diagnostic("GIT_IDENTITY_UNAVAILABLE", "unknown",
      "The Git common directory could not be verified for a portable project identity.",
      "Repair the Git repository and refresh the profile before approving verification.")); }
  }
  const status: ProjectProfile["status"] = diagnostics.some(item => item.status === "stale") ? "stale" :
    diagnostics.some(item => item.status === "environmentBlocked") ? "environmentBlocked" :
    diagnostics.some(item => item.status === "probeFailed") ? "probeFailed" :
    diagnostics.some(item => item.status === "unsupported") ? "unsupported" :
    diagnostics.length ? "unknown" : "available";
  const observations: ProfileObservation[] = [
    { id: "project", status: detection.isAndroidProject ? "available" : buildRoot ? "unknown" : "unsupported", evidenceLevel: "static",
      source: "staticDetection", reason: detection.isAndroidProject ? "Android settings and module declarations were found." : "No confirmed Android module was found." },
    { id: "wrapper", status: detection.gradleWrapper?.complete ? "available" : "environmentBlocked", evidenceLevel: "static",
      source: "staticDetection", reason: detection.gradleWrapper?.complete ? "Gradle wrapper files are present." : "Gradle wrapper is incomplete." },
    { id: "installation", status: installation.state === "drift" ? "stale" : "available", evidenceLevel: "static",
      source: "installation", reason: `Installation state: ${installation.state}.` },
  ];
  if (runtime) {
    observations.push({ id: "runtime", status: "available", evidenceLevel: "configuration", source: "runtime",
      reason: `Gradle ${runtime.gradleVersion} configured with Java ${runtime.javaVersion} at ${runtime.javaHome}.` });
    for (const test of runtime.tests) observations.push({ id: `test-jvm:${test.task}`, status: "available",
      evidenceLevel: "configuration", source: "runtime",
      reason: `Configured Test executable: ${test.executable}; language version: ${test.languageVersion ?? "unknown"}.` });
    for (const android of runtime.androidEnvironment ?? []) observations.push({ id: `android-environment:${android.project}`,
      status: android.sdkDirectory && !(android.nativeBuildRequired === true && !android.ndkDirectory) ? "available" : "environmentBlocked",
      evidenceLevel: "configuration", source: "runtime",
      reason: `SDK: ${android.sdkDirectory ?? "unresolved"}; compile SDK: ${android.compileSdk ?? "unknown"}; NDK: ${android.ndkDirectory ?? "unresolved"}; native build: ${android.nativeBuildRequired === null || android.nativeBuildRequired === undefined ? "unknown" : android.nativeBuildRequired ? "required" : "not configured"}.` });
  }
  if (capabilities) {
    for (const build of capabilities.builds ?? [{ id: ":", root: capabilities.buildRoot, kind: "main" as const, includes: [] }])
      observations.push({ id: `build:${build.id}`, status: "available", evidenceLevel: "configuration", source: "capabilityModel",
        reason: `${build.kind} build at ${build.root} was reported by Gradle.` });
    for (const module of capabilities.modules) {
      observations.push({ id: `module:${module.gradlePath}`, status: "available", evidenceLevel: "configuration", source: "capabilityModel",
        reason: `${module.type} module was evaluated by Gradle.` });
      for (const source of module.sources) observations.push({ id: `source:${module.gradlePath}:${source.name}`, status: "available",
        evidenceLevel: "configuration", source: "capabilityModel", reason: `${source.kind} source set was evaluated by Gradle.` });
      for (const task of module.tasks) observations.push({ id: `task:${task.path}`, status: "available", evidenceLevel: "configuration",
        source: "capabilityModel", reason: `${task.kind} task was registered; its actions were not run.` });
    }
  }
  if (graph) observations.push({ id: "graph", status: graph.status, evidenceLevel: "graph", source: "graph",
    reason: `The selected graph contains ${graph.nodes.length} nodes and ${graph.unknown.length} unknown actions; task actions were not run.` });
  for (const adapter of adapters) observations.push({ id: `adapter:${adapter.id}`, status: adapter.status,
    evidenceLevel: adapter.evidenceLevel, source: "featureProbe", reason: adapter.reason });
  const profile: ProjectProfile = {
    version: 1, generatedAt: new Date().toISOString(), requestedLevel, evidenceLevel, status,
    project: { gitRoot: root, buildRoot, identity },
    installation, staticDetection: detection, versionHints, runtime, capabilities, adapters, observations, diagnostics,
    inputsSha256: inputs.sha256, inputs,
    inputInvocation: { entries: [...(options.entries ?? [])], gradleArguments: [...(options.gradleArguments ?? [])] }, graph,
    cache: { facts: "fresh", graph: graphCache, graphReason: graphCacheReason,
      verificationPlan: "notCached", executionEvidence: "neverReused" },
    execution: { testsExecuted: false, taskActionsExecuted: false,
      configurationMayAccessRepositoriesAndCaches: configurationAttempted,
      ...(probeSideEffects === undefined ? {} : { probeSideEffects }) },
  };
  return validateProjectProfile(profile);
}
