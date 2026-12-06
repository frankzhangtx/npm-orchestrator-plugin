import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { lstatSync, readFileSync } from "node:fs";
import { detectionWithCapabilities } from "../installer/project-capabilities.js";
import { join, resolve } from "node:path";
import process from "node:process";

import {
  checkOpenCodeVersion,
  type OpenCodeVersionCheck,
} from "../compatibility/versions.js";
import {
  detectAndroidProject,
  type AndroidProjectDetection,
} from "../installer/android-project.js";
import { installationDoctorChecks } from "./installation.js";
import { androidSdkCandidate } from "../config/android-sdk.js";
import { runProfileProcess } from "../adaptation/process.js";
import { inspectProjectProfile } from "../adaptation/index.js";
import type { ProjectProfile } from "../adaptation/types.js";

export {
  EXPECTED_MANAGED_FILE_COUNT,
  installationDoctorChecks,
} from "./installation.js";

export type DoctorCheckStatus = "pass" | "warn" | "fail";

export interface DoctorCheck {
  id: string;
  label: string;
  status: DoctorCheckStatus;
  summary: string;
  details: readonly string[];
}

export interface DoctorReport {
  ok: boolean;
  checks: readonly DoctorCheck[];
  projectProfile?: ProjectProfile;
}

export interface CommandResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error: string | null;
}

export type CommandRunner = (
  executable: string,
  args: readonly string[],
  environment?: Readonly<Record<string, string | undefined>>,
) => CommandResult;

export interface DoctorOptions {
  androidProjectDetection?: AndroidProjectDetection;
  androidSdkDirectory?: string;
  checkDependencies?: boolean;
  checkInstallation?: boolean;
  environment?: Readonly<Record<string, string | undefined>>;
  opencodeExecutable?: string;
  runCommand?: CommandRunner;
  targetDirectory?: string;
  buildEntries?: string[];
  analyzeBuild?: boolean;
  buildAnalysisTimeoutMs?: number;
  profileLevel?: "static" | "configuration" | "graph";
}

export const runCommand: CommandRunner = (executable, args, environment) => {
  const result = spawnSync(executable, [...args], {
    encoding: "utf8",
    shell: false,
    timeout: 10_000,
    ...(environment === undefined ? {} : { env: { ...process.env, ...environment } }),
  });

  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error?.message ?? null,
  };
};

function versionStatus(check: OpenCodeVersionCheck): DoctorCheckStatus {
  if (check.support === "certified") {
    return "pass";
  }
  if (check.support === "supported-uncertified") {
    return "warn";
  }
  return "fail";
}

function commandDetails(result: CommandResult): readonly string[] {
  return [result.error, result.stderr.trim(), result.stdout.trim()]
    .filter((value): value is string => value !== null && value.length > 0)
    .map((value) =>
      value.length <= 4_000
        ? value
        : `[truncated]\n${value.slice(-4_000)}`,
    )
    .slice(0, 3);
}

export function inspectRequiredCommands(
  options: DoctorOptions = {},
): readonly DoctorCheck[] {
  const runner = options.runCommand ?? runCommand;
  const prerequisites: readonly [
    id: string,
    label: string,
    executable: string,
    args: readonly string[],
  ][] = [
    ["git-command", "Git command", "git", ["--version"]],
    ["jq-command", "jq command", "jq", ["--version"]],
    ["rg-command", "ripgrep command", "rg", ["--version"]],
    ["shasum-command", "shasum command", "shasum", ["--version"]],
    ["java-command", "Java command", "java", ["-version"]],
  ];

  return prerequisites.map<DoctorCheck>(([id, label, executable, args]) => {
    const result = runner(executable, args, options.environment);
    const passed = result.error === null && result.status === 0;
    const versionLine = `${result.stdout}\n${result.stderr}`
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0);
    return {
      id,
      label,
      status: passed ? "pass" : "fail",
      summary: passed
        ? `${executable} is available.`
        : `${executable} could not be executed successfully.`,
      details: passed
        ? versionLine === undefined
          ? []
          : [versionLine]
        : commandDetails(result),
    };
  });
}

function isSafeDirectory(path: string): boolean {
  try {
    const stats = lstatSync(path);
    return !stats.isSymbolicLink() && stats.isDirectory();
  } catch {
    return false;
  }
}

export function inspectAndroidSdk(
  targetDirectory: string,
  options: DoctorOptions = {},
): DoctorCheck {
  const candidate = androidSdkCandidate(targetDirectory, options);
  if (candidate === null) {
    return {
      id: "android-sdk",
      label: "Android SDK",
      status: "fail",
      summary:
        "No Android SDK was configured by option, environment, or local.properties.",
      details: [],
    };
  }
  if (!isSafeDirectory(candidate.directory)) {
    return {
      id: "android-sdk",
      label: "Android SDK",
      status: "fail",
      summary: `Android SDK directory is unavailable or unsafe: ${candidate.directory}`,
      details: [`Source: ${candidate.source}`],
    };
  }

  const missingComponents = ["platforms", "build-tools"].filter(
    (component) => !isSafeDirectory(join(candidate.directory, component)),
  );
  return {
    id: "android-sdk",
    label: "Android SDK",
    status: missingComponents.length === 0 ? "pass" : "warn",
    summary:
      missingComponents.length === 0
        ? `Found Android SDK at ${candidate.directory}.`
        : `Found the SDK root, but ${missingComponents.join(" and ")} could not be confirmed.`,
    details: [
      `Source: ${candidate.source}`,
      ...(missingComponents.length === 0
        ? []
        : [`SDK root: ${candidate.directory}`]),
    ],
  };
}

export function inspectOpenCode(
  options: DoctorOptions = {},
): DoctorCheck {
  const executable = options.opencodeExecutable ?? "opencode";
  const runner = options.runCommand ?? runCommand;
  const result = runner(executable, ["--version"], options.environment);

  if (result.error !== null) {
    return {
      id: "opencode-version",
      label: "OpenCode version",
      status: "fail",
      summary: `Unable to execute ${executable}.`,
      details: [result.error],
    };
  }

  if (result.status !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim();
    return {
      id: "opencode-version",
      label: "OpenCode version",
      status: "fail",
      summary: `${executable} --version exited with status ${String(result.status)}.`,
      details: detail.length === 0 ? [] : [detail],
    };
  }

  const output = `${result.stdout}\n${result.stderr}`.trim();
  const versionCheck = checkOpenCodeVersion(output);

  return {
    id: "opencode-version",
    label: "OpenCode version",
    status: versionStatus(versionCheck),
    summary: versionCheck.message,
    details:
      versionCheck.installedVersion === null
        ? []
        : [`Detected executable: ${executable}`],
  };
}

export function runDoctor(options: DoctorOptions = {}): DoctorReport {
  const checks = [inspectOpenCode(options)];
  let resolvedTarget =
    options.targetDirectory === undefined
      ? resolve(process.cwd())
      : resolve(options.targetDirectory);

  const budgetMs = options.buildAnalysisTimeoutMs ?? (options.profileLevel === "graph" ? 300_000 : 180_000);
  if (!Number.isInteger(budgetMs) || budgetMs < 1000 || budgetMs > 300_000)
    throw new Error("Doctor analysis timeout must be from 1000 to 300000 ms");
  const deadline = performance.now() + budgetMs;
  const remaining = () => {
    const milliseconds = Math.floor(deadline - performance.now());
    if (milliseconds <= 0) throw new Error("Doctor Gradle analysis budget exhausted");
    return milliseconds;
  };
  const projectProfile = options.profileLevel === undefined ? undefined : inspectProjectProfile({
    targetDirectory: options.targetDirectory ?? resolvedTarget, level: options.profileLevel,
    ...(options.buildEntries === undefined ? {} : { entries: options.buildEntries }),
    ...(options.environment === undefined ? {} : { environment: options.environment }),
    ...(options.buildAnalysisTimeoutMs === undefined ? {} : { timeoutMs: options.buildAnalysisTimeoutMs }),
  });
  let sdkTarget = resolvedTarget;
  if (options.targetDirectory !== undefined) {
    let detection =
      options.androidProjectDetection ??
      detectAndroidProject(options.targetDirectory);
    if (!options.androidProjectDetection && detection.gitRoot) {
      try {
        const config = JSON.parse(readFileSync(join(detection.gitRoot, "automation/config.json"), "utf8"));
        if (config.androidProject?.capabilities) detection = detectionWithCapabilities(detection, config.androidProject.capabilities);
      } catch { /* Installed integrity checks below report invalid/missing configuration. */ }
    }
    if (projectProfile?.capabilities?.modules.some(module => module.type !== "jvm-library"))
      detection = detectionWithCapabilities(detection, projectProfile.capabilities);
    checks.push(...androidProjectChecks(detection));
    resolvedTarget = detection.gitRoot ?? resolvedTarget;
    sdkTarget = detection.projectRoot ?? resolvedTarget;
  }
  if (options.checkDependencies === true) {
    checks.push(
      ...inspectRequiredCommands(options),
      inspectAndroidSdk(sdkTarget, options),
    );
    if (options.targetDirectory !== undefined && options.profileLevel !== "static") {
      try {
        const shared = createRequire(import.meta.url)("../../templates/automation/verification/project.cjs") as {
          inspectBuildRuntime(root: string, runner?: CommandRunner): { gradleVersion: string; javaVersion: string; javaHome: string };
        };
        const runtimeRunner: CommandRunner = (executable, args) => options.runCommand
          ? options.runCommand(executable, args, options.environment)
          : runProfileProcess(executable, args, { cwd: sdkTarget, timeoutMs: remaining(),
              environment: { ...process.env, ...options.environment } });
        const runtime = projectProfile ? projectProfile.runtime : shared.inspectBuildRuntime(sdkTarget, runtimeRunner);
        if (!runtime) throw new Error("Configuration profile has no verified build JVM");
        checks.push({ id: "gradle-runtime", label: "Actual Gradle build JVM", status: "pass",
          summary: `Gradle ${runtime.gradleVersion} configures with Java ${runtime.javaVersion}.`, details: [runtime.javaHome] });
      } catch (error) {
        checks.push({ id: "gradle-runtime", label: "Actual Gradle build JVM", status: "fail",
          summary: "The selected wrapper's actual build environment could not be verified.", details: [String(error)] });
      }
    }
  }
  if (options.checkInstallation === true) {
    checks.push(...installationDoctorChecks(resolvedTarget));
  }

  if (options.buildEntries?.length) {
    try {
      const graph = createRequire(import.meta.url)("../../templates/automation/verification/build-policy.cjs");
      const cached = options.analyzeBuild
        ? graph.saveAnalysis(sdkTarget, options.buildEntries, { timeoutMs: Math.min(120_000, remaining()) })
        : graph.cachedAnalysis(sdkTarget, options.buildEntries);
      const report = cached.report;
      const valid = options.analyzeBuild ? report.result.ok : cached.status === "current";
      checks.push({id: "build-analysis", label: "Selected Gradle build graph", status: valid ? "pass" : "warn",
        summary: valid ? `${report.nodes.length} tasks; ${report.unknown.length} unknown actions. Analysis does not grant permission.` : `Build analysis ${cached.status ?? "failed"}; auxiliary compatibility mode is not blocked.`,
        details: [cached.evidence ?? cached.file, ...(report?.unknown ?? []).slice(0, 16).map((item: {task: string; reason: string}) => `${item.task}: ${item.reason}`)]});
    } catch (error) {
      checks.push({id: "build-analysis", label: "Selected Gradle build graph", status: "warn", summary: "Build analysis unavailable; no permission granted.", details: [String(error)]});
    }
  }

  return {
    ok: checks.every((check) => check.status !== "fail"),
    checks,
    ...(projectProfile === undefined ? {} : { projectProfile }),
  };
}

function androidProjectChecks(
  detection: AndroidProjectDetection,
): readonly DoctorCheck[] {
  const gitCheck: DoctorCheck = detection.isGitRepository
    ? {
        id: "git-root",
        label: "Git root",
        status: "pass",
        summary: `Found ${detection.gitRoot ?? ""}.`,
        details: [],
      }
    : {
        id: "git-root",
        label: "Git root",
        status: "fail",
        summary: "No Git root was found.",
        details: detection.errors.filter((error) =>
          error.includes("Git root"),
        ),
      };

  const androidDetected =
    detection.settingsFile !== null && detection.modules.length > 0;
  const androidCheck: DoctorCheck = androidDetected
    ? {
        id: "android-project",
        label: "Android/Gradle project",
        status: "pass",
        summary: `Detected ${detection.modules.length} Android module(s) using ${detection.dsl} DSL.`,
        details: [
          `Settings: ${detection.settingsFile ?? ""}`,
          ...detection.modules.map(
            (module) => `${module.gradlePath}: ${module.type} (${module.buildFile})`,
          ),
          ...detection.warnings,
        ],
      }
    : {
        id: "android-project",
        label: "Android/Gradle project",
        status: "fail",
        summary: "A supported Android Gradle project was not detected.",
        details: [...detection.errors, ...detection.warnings],
      };

  const wrapper = detection.gradleWrapper;
  const wrapperCheck: DoctorCheck =
    wrapper !== null && wrapper.complete && wrapper.executable
      ? {
          id: "gradle-wrapper",
          label: "Gradle Wrapper",
          status: "pass",
          summary: "gradlew and gradle-wrapper.properties are present.",
          details: [wrapper.script],
        }
      : {
          id: "gradle-wrapper",
          label: "Gradle Wrapper",
          status: "fail",
          summary:
            wrapper === null
              ? "Gradle project root is unavailable."
              : !wrapper.complete
                ? "Gradle Wrapper is incomplete."
                : "gradlew is not executable.",
          details:
            wrapper === null
              ? []
              : [wrapper.script, wrapper.properties],
        };

  return [gitCheck, androidCheck, wrapperCheck];
}

export function formatDoctorReport(report: DoctorReport): string {
  const lines = ["OpenCode Android Orchestrator doctor", ""];

  for (const check of report.checks) {
    lines.push(
      `[${check.status.toUpperCase()}] ${check.label}: ${check.summary}`,
    );
    for (const detail of check.details) {
      lines.push(`  ${detail}`);
    }
  }

  if (report.projectProfile) {
    const profile = report.projectProfile;
    lines.push(`[PROFILE] Project readiness: ${profile.status}; evidence: ${profile.evidenceLevel}; installation: ${profile.installation.health}.`);
    for (const finding of profile.diagnostics) lines.push(`  ${finding.code}: ${finding.summary}`);
  }

  lines.push("", `Result: ${report.ok ? "OK" : "FAILED"}`);
  return `${lines.join("\n")}\n`;
}
