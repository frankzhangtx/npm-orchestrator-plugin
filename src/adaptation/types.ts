import type { AndroidProjectDetection } from "../installer/android-project.js";
import type { ProjectCapabilities } from "../installer/project-capabilities.js";

export type ProjectProbeLevel = "static" | "configuration" | "graph";
export type CapabilityStatus = "available" | "environmentBlocked" | "unsupported" | "unknown" | "stale" | "probeFailed";
export interface ProfileDiagnostic {
  code: string;
  status: Exclude<CapabilityStatus, "available">;
  summary: string;
  nextAction: string;
}
export interface ProfileProcessResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error: string | null;
}
export interface ProfileProcessOptions {
  cwd: string;
  timeoutMs: number;
  environment: Readonly<Record<string, string | undefined>>;
  cancelFile?: string;
}
export type ProfileProcessRunner = (executable: string, args: readonly string[], options: ProfileProcessOptions) => ProfileProcessResult;
export interface BuildRuntime {
  version: 1;
  gradleVersion: string;
  javaVersion: string;
  javaHome: string;
  javaVendor: string;
  plugins: Array<{ project: string; id: string; implementation: string; version: string | null; artifactSha256: string | null;
    artifactPath?: string | null }>;
  tests: Array<{ task: string; executable: string; languageVersion: string | null; vendor: string | null }>;
  androidEnvironment?: Array<{ project: string; sdkDirectory: string | null; ndkVersion: string | null;
    ndkDirectory: string | null; compileSdk: string | null; buildToolsVersion?: string | null;
    nativeBuildRequired?: boolean | null }>;
}
export interface AdapterSelection {
  id: string;
  version: 1;
  status: CapabilityStatus;
  evidenceLevel: "static" | "configuration";
  reason: string;
  capabilities: string[];
  testsExecuted: false;
}
export interface ProfileObservation {
  id: string;
  status: CapabilityStatus;
  evidenceLevel: ProjectProbeLevel;
  source: "staticDetection" | "installation" | "runtime" | "capabilityModel" | "featureProbe" | "graph";
  reason: string;
}
export interface ProfileInstallation {
  state: "absent" | "legacy" | "managed" | "drift";
  health: "notInstalled" | "migrationRequired" | "healthy" | "unhealthy";
  version: string | null;
  diagnostics: string[];
  recommendations?: string[];
}
export interface VersionHint {
  kind: "gradle" | "agp" | "kotlin";
  value: string;
  source: string;
  certainty: "declared";
}
export interface ProjectInputBinding {
  sha256: string;
  complete: boolean;
  files: string[];
  unknownInputs: string[];
  environmentKeys: string[];
  algorithm: "hmac-sha256";
}
export interface ProjectGraphSummary {
  status: CapabilityStatus;
  entries: string[];
  nodes: unknown[];
  unknown: Array<{ task: string; reason: string }>;
  outputSha256: string;
  actionsExecuted: false;
}
export interface ProfileGraphAnalysis {
  result: { ok: boolean; error: string | null; outputSha256: string };
  entries: string[];
  nodes: unknown[];
  unknown: Array<{ task: string; reason: string }>;
}
export interface ProjectProfile {
  version: 1;
  generatedAt: string;
  requestedLevel: ProjectProbeLevel;
  evidenceLevel: ProjectProbeLevel;
  status: CapabilityStatus;
  project: { gitRoot: string | null; buildRoot: string | null; identity: string };
  installation: ProfileInstallation;
  staticDetection: AndroidProjectDetection;
  versionHints: VersionHint[];
  runtime: BuildRuntime | null;
  capabilities: ProjectCapabilities | null;
  adapters: AdapterSelection[];
  observations: ProfileObservation[];
  diagnostics: ProfileDiagnostic[];
  inputsSha256: string;
  inputs: ProjectInputBinding;
  inputInvocation?: { entries: string[]; gradleArguments: string[] };
  graph: ProjectGraphSummary | null;
  cache?: { facts: "fresh"; graph: "fresh" | "reused" | "notRequested" | "unavailable";
    graphReason: string; verificationPlan: "notCached"; executionEvidence: "neverReused" };
  execution: { testsExecuted: false; taskActionsExecuted: false; configurationMayAccessRepositoriesAndCaches: boolean;
    probeSideEffects?: { projectCacheChanges: number | null; gradleUserCacheChanges: number | null;
      dependencyResolutions: number | null; cacheAttribution: "timeWindowOnly" } };
}
export interface ProjectProfileOptions {
  targetDirectory: string;
  level?: ProjectProbeLevel;
  entries?: readonly string[];
  gradleArguments?: readonly string[];
  environment?: Readonly<Record<string, string | undefined>>;
  timeoutMs?: number;
  cancelFile?: string;
  runProcess?: ProfileProcessRunner;
  runGraphAnalysis?: (root: string, entries: string[], timeoutMs: number, args: readonly string[]) => ProfileGraphAnalysis;
  fingerprintKey?: string;
}
