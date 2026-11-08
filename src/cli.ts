#!/usr/bin/env node

import { buildPolicyCli } from "./doctor/build-policy-cli.js";
import { projectPolicyCli } from "./doctor/project-policy-cli.js";
import { projectProfileCli } from "./doctor/project-profile-cli.js";
import { runTrial, type TrialSpecification } from "./trial/driver.js";
import { captureInstallationRestorePoint, sealInstallationSwitch, restoreInstallation } from "./installer/restore.js";

import { installLocalPackage } from "./installer/local-package.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { queueCli } from "./queue/cli.js";

import {
  DEFAULT_LONG_COMMAND_TIMEOUT_MS,
  isLongCommandTimeoutMs,
} from "./config/long-command-timeout.js";
import { INSTALLER_COMMANDS } from "./commands/index.js";
import { formatDoctorReport, runDoctor } from "./doctor/index.js";
import {
  formatProjectInitializationResult,
  runProjectInitialization,
  previewProjectInitializationConflicts,
  type ProjectInitializationOptions,
} from "./installer/init.js";
import type { InstallationFileConflict } from "./installer/install-manifest.js";
import {
  isModuleScope,
  type GradleVerificationConfiguration,
  type ModuleScope,
} from "./installer/adaptive-templates.js";
import {
  formatProjectUpgradeResult,
  runProjectUpgrade,
  type ProjectUpgradeOptions,
} from "./installer/upgrade.js";
import {
  formatProjectUninstallResult,
  runProjectUninstall,
} from "./installer/uninstall.js";

function printHelp(): void {
  process.stdout.write(`OpenCode Android Orchestrator\n\n`);
  process.stdout.write(`Usage:\n`);
  process.stdout.write(`  opencode-android-orchestrator <command> [directory]\n\n`);
  process.stdout.write(`Commands:\n`);
  process.stdout.write(`  init       Install project-local orchestration resources\n`);
  process.stdout.write(`  build-policy  Preview differences, suggest, inspect or explicitly apply a build-task policy\n`);
  process.stdout.write(`  project-policy  Preview, explicitly apply or roll back a project verification policy\n`);
  process.stdout.write(`  project-profile  Preview, refresh, show or roll back diagnostic project evidence\n`);
  process.stdout.write(`  doctor     Diagnose an existing installation\n`);
  process.stdout.write(`  upgrade    Upgrade unchanged managed resources\n`);
  process.stdout.write(`  uninstall  Remove unchanged managed resources\n`);
  process.stdout.write(`  queue      Manage durable contract intake and background execution\n`);
  process.stdout.write(`  local-package  Install a tgz in an immutable candidate directory\n`);
  process.stdout.write(`  trial-recover  Restore an interrupted trial without replaying its model task\n`);
  process.stdout.write(`  trial-run  Run one bounded candidate and restore the original installation\n`);
  process.stdout.write(`  installation-snapshot / installation-seal / installation-restore  Manage restoration evidence\n`);
}

function printInitHelp(): void {
  process.stdout.write(`OpenCode Android Orchestrator init\n\n`);
  process.stdout.write(`Usage:\n`);
  process.stdout.write(
    `  opencode-android-orchestrator init [directory] [--module-scope <all|primary>] [--primary-module <gradle-path>] [--gradle-verification-config <json-path>] [--long-command-timeout-ms <milliseconds>] [--preview-conflicts] [--accept-conflicts-file <json-path>] [--json]\n`,
  );
  process.stdout.write(`\nDefault module scope: all\n`);
  process.stdout.write(
    `Default Gradle verification: auto-discovered; the JSON option is an explicit override.\n`,
  );
  process.stdout.write(
    `Verification policy: edit lintEnabled and unitTestsEnabled in automation/config.json after installation.\n`,
  );
  process.stdout.write(
    `Worktree allowlist: created automatically when missing; an existing regular file is preserved.\n`,
  );
  process.stdout.write(
    `Default managed long-command timeout: ${DEFAULT_LONG_COMMAND_TIMEOUT_MS} ms (30 minutes).\n`,
  );
}

function printDoctorHelp(): void {
  process.stdout.write(`OpenCode Android Orchestrator doctor\n\n`);
  process.stdout.write(`Usage:\n`);
  process.stdout.write(
    `  opencode-android-orchestrator doctor [directory] [--json] [--profile=static|configuration|graph] [--entry=:module:task] [--analyze-build] [--analysis-timeout-ms=120000]\n`,
  );
}

function printUpgradeHelp(): void {
  process.stdout.write(`OpenCode Android Orchestrator upgrade\n\n`);
  process.stdout.write(`Usage:\n`);
  process.stdout.write(
    `  opencode-android-orchestrator upgrade [directory] [--module-scope <all|primary>] [--primary-module <gradle-path>] [--refresh-gradle-discovery] [--gradle-verification-config <json-path>] [--long-command-timeout-ms <milliseconds>] [--json]\n`,
  );
  process.stdout.write(
    `\nPreserves the installed module scope; legacy installations default to primary.\n`,
  );
  process.stdout.write(
    `Preserves verification policy from automation/config.json; legacy defaults are unit tests enabled and lint disabled.\n`,
  );
  process.stdout.write(
    `Use --refresh-gradle-discovery to rebuild Android modules, source paths, and task allowlists from Gradle's runtime model.\n`,
  );
  process.stdout.write(
    `Preserves the installed long-command timeout; legacy installations default to ${DEFAULT_LONG_COMMAND_TIMEOUT_MS} ms.\n`,
  );
}

function parseLongCommandTimeoutMs(value: string): number | undefined {
  if (!/^\d+$/.test(value)) {
    return undefined;
  }
  const parsed = Number(value);
  return isLongCommandTimeoutMs(parsed) ? parsed : undefined;
}

function printUninstallHelp(): void {
  process.stdout.write(`OpenCode Android Orchestrator uninstall\n\n`);
  process.stdout.write(`Usage:\n`);
  process.stdout.write(
    `  opencode-android-orchestrator uninstall [directory] [--json]\n`,
  );
}

function errorDetails(error: unknown): readonly string[] {
  if (
    typeof error === "object" &&
    error !== null &&
    "details" in error &&
    Array.isArray(error.details) &&
    error.details.every((detail) => typeof detail === "string")
  ) {
    return error.details as readonly string[];
  }
  return [];
}

function printCommandError(error: unknown): void {
  const code =
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
      ? ` [${error.code}]`
      : "";
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`Error${code}: ${message}\n`);
  for (const detail of errorDetails(error)) {
    process.stderr.write(`  ${detail}\n`);
  }
}

function readGradleVerificationConfiguration(
  path: string,
): GradleVerificationConfiguration {
  const absolutePath = resolve(path);
  try {
    return JSON.parse(
      readFileSync(absolutePath, "utf8"),
    ) as GradleVerificationConfiguration;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Unable to read Gradle verification configuration ${absolutePath}: ${detail}`,
    );
  }
}

const [command, ...commandArguments] = process.argv.slice(2);

if (command === "build-policy") {
  try { process.stdout.write(JSON.stringify(buildPolicyCli(commandArguments), null, 2) + "\n"); }
  catch (error) { printCommandError(error); process.exitCode = 1; }
} else if (command === "project-policy") {
  try {
    if (commandArguments.length === 1 && ["--help", "-h"].includes(commandArguments[0]!))
      process.stdout.write("Usage: project-policy preview DIRECTORY CANDIDATE.json | apply DIRECTORY CANDIDATE.json CURRENT_SHA|absent CANDIDATE_SHA | auto-apply DIRECTORY CANDIDATE.json | rollback DIRECTORY PREVIOUS_SHA|absent CURRENT_SHA\n");
    else process.stdout.write(JSON.stringify(projectPolicyCli(commandArguments), null, 2) + "\n");
  }
  catch (error) { printCommandError(error); process.exitCode = 1; }
} else if (command === "project-profile") {
  try {
    if (commandArguments.length === 1 && ["--help", "-h"].includes(commandArguments[0]!))
      process.stdout.write("Usage: project-profile preview|refresh DIRECTORY static|configuration|graph [EXACT_TASK...] | show DIRECTORY | rollback DIRECTORY PREVIOUS_SHA|absent CURRENT_SHA\n");
    else process.stdout.write(JSON.stringify(projectProfileCli(commandArguments), null, 2) + "\n");
  }
  catch (error) { printCommandError(error); process.exitCode = 1; }
} else if (command === "trial-run" || command === "trial-recover") {
  try {
    if (commandArguments.length !== 1) throw new Error(`Usage: ${command} SPECIFICATION.json`);
    const result = await runTrial(JSON.parse(readFileSync(commandArguments[0]!, "utf8")) as TrialSpecification, command === "trial-recover");
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    if (result.phase !== "VERIFIED" || command !== "trial-recover" && (result.error || result.result !== "COMPLETED")) process.exitCode = 1;
  } catch (error) { printCommandError(error); process.exitCode = 1; }
} else if (["installation-snapshot", "installation-seal", "installation-restore"].includes(command ?? "")) {
  try {
    let result;
    if (command === "installation-snapshot") {
      const [directory, destination, paths] = commandArguments;
      if (!directory || !destination || commandArguments.length > 3) throw new Error("Usage: installation-snapshot DIRECTORY DESTINATION [DESIRED_PATHS.json]");
      result = captureInstallationRestorePoint(directory, destination, paths ? JSON.parse(readFileSync(paths, "utf8")) : []);
    } else {
      if (commandArguments.length !== 1) throw new Error(`Usage: ${command} SNAPSHOT_DIRECTORY`);
      result = command === "installation-seal" ? sealInstallationSwitch(commandArguments[0]!) : restoreInstallation(commandArguments[0]!);
    }
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } catch (error) { printCommandError(error); process.exitCode = 1; }
} else if (command === "local-package") {
  try {
    const [artifact, directory, flag] = commandArguments;
    if (!artifact || !directory || (flag !== undefined && flag !== "--offline") || commandArguments.length > 3) throw new Error("Usage: local-package ARTIFACT.tgz INSTALLATION_BASE [--offline]");
    const source = installLocalPackage(artifact, directory, flag === "--offline");
    process.stdout.write(JSON.stringify({ source, cli: resolve(source.packageRoot, "dist/cli.js") }, null, 2) + "\n");
  } catch (error) { printCommandError(error); process.exitCode = 1; }
} else if (command === "queue") {
  try {
    const result = await queueCli(commandArguments);
    if (result !== undefined) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (error) { printCommandError(error); process.exitCode = 1; }
} else if (command === undefined || command === "--help" || command === "-h") {
  printHelp();
} else if (command === "init") {
  if (commandArguments.includes("--help") || commandArguments.includes("-h")) {
    printInitHelp();
    process.exitCode = 0;
  } else {
    let targetDirectory: string | undefined;
    let moduleScope: ModuleScope | undefined;
    let primaryModule: string | undefined;
    let gradleVerificationConfigPath: string | undefined;
    let longCommandTimeoutMs: number | undefined;
    let acceptedConflictsPath: string | undefined;
    let previewConflicts = false;
    let json = false;
    const unexpected: string[] = [];

    for (let index = 0; index < commandArguments.length; index += 1) {
      const argument = commandArguments[index] ?? "";
      if (argument === "--json") {
        json = true;
      } else if (argument === "--preview-conflicts") {
        previewConflicts = true;
      } else if (argument === "--accept-conflicts-file") {
        const value = commandArguments[index + 1];
        if (value === undefined || value.startsWith("-")) {
          unexpected.push(argument);
        } else {
          acceptedConflictsPath = value;
          index += 1;
        }
      } else if (argument.startsWith("--accept-conflicts-file=")) {
        const value = argument.slice("--accept-conflicts-file=".length);
        if (value.length === 0) unexpected.push(argument);
        else acceptedConflictsPath = value;
      } else if (argument === "--module-scope") {
        const value = commandArguments[index + 1];
        if (value === undefined || value.startsWith("-")) {
          unexpected.push(argument);
        } else {
          if (isModuleScope(value)) {
            moduleScope = value;
          } else {
            unexpected.push(`${argument} ${value}`);
          }
          index += 1;
        }
      } else if (argument.startsWith("--module-scope=")) {
        const value = argument.slice("--module-scope=".length);
        if (isModuleScope(value)) {
          moduleScope = value;
        } else {
          unexpected.push(argument);
        }
      } else if (argument === "--primary-module") {
        const value = commandArguments[index + 1];
        if (value === undefined || value.startsWith("-")) {
          unexpected.push(argument);
        } else {
          primaryModule = value;
          index += 1;
        }
      } else if (argument.startsWith("--primary-module=")) {
        const value = argument.slice("--primary-module=".length);
        if (value.length === 0) {
          unexpected.push(argument);
        } else {
          primaryModule = value;
        }
      } else if (argument === "--gradle-verification-config") {
        const value = commandArguments[index + 1];
        if (value === undefined || value.startsWith("-")) {
          unexpected.push(argument);
        } else {
          gradleVerificationConfigPath = value;
          index += 1;
        }
      } else if (argument.startsWith("--gradle-verification-config=")) {
        const value = argument.slice("--gradle-verification-config=".length);
        if (value.length === 0) {
          unexpected.push(argument);
        } else {
          gradleVerificationConfigPath = value;
        }
      } else if (argument === "--long-command-timeout-ms") {
        const value = commandArguments[index + 1];
        const parsed = value === undefined
          ? undefined
          : parseLongCommandTimeoutMs(value);
        if (parsed === undefined) {
          unexpected.push(value === undefined ? argument : `${argument} ${value}`);
        } else {
          longCommandTimeoutMs = parsed;
          index += 1;
        }
      } else if (argument.startsWith("--long-command-timeout-ms=")) {
        const parsed = parseLongCommandTimeoutMs(
          argument.slice("--long-command-timeout-ms=".length),
        );
        if (parsed === undefined) {
          unexpected.push(argument);
        } else {
          longCommandTimeoutMs = parsed;
        }
      } else if (argument.startsWith("-")) {
        unexpected.push(argument);
      } else if (targetDirectory === undefined) {
        targetDirectory = argument;
      } else {
        unexpected.push(argument);
      }
    }

    if (unexpected.length > 0) {
      process.stderr.write(
        `Unexpected init argument(s): ${unexpected.join(", ")}\n`,
      );
      process.exitCode = 2;
    } else {
      try {
        const options: ProjectInitializationOptions = {};
        if (moduleScope !== undefined) {
          options.moduleScope = moduleScope;
        }
        if (primaryModule !== undefined) {
          options.primaryModule = primaryModule;
        }
        if (gradleVerificationConfigPath !== undefined) {
          options.gradleVerification = readGradleVerificationConfiguration(
            gradleVerificationConfigPath,
          );
        }
        if (longCommandTimeoutMs !== undefined) {
          options.longCommandTimeoutMs = longCommandTimeoutMs;
        }
        if (previewConflicts) {
          if (acceptedConflictsPath !== undefined) {
            throw new Error("Conflict preview cannot also accept conflicts.");
          }
          const report = previewProjectInitializationConflicts(
            targetDirectory ?? process.cwd(), options,
          );
          process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
          process.exitCode = 0;
        } else {
        if (acceptedConflictsPath !== undefined) {
          const parsed: unknown = JSON.parse(readFileSync(resolve(acceptedConflictsPath), "utf8"));
          if (!Array.isArray(parsed)) {
            throw new Error("Accepted conflicts file must contain the preview conflicts array.");
          }
          options.acceptedConflicts = parsed as InstallationFileConflict[];
        }
        const result = runProjectInitialization(
          targetDirectory ?? process.cwd(),
          options,
        );
        process.stdout.write(
          json
            ? `${JSON.stringify(result, null, 2)}\n`
            : formatProjectInitializationResult(result),
        );
        process.exitCode = 0;
        }
      } catch (error) {
        printCommandError(error);
        process.exitCode = 1;
      }
    }
  }
} else if (command === "upgrade") {
  if (commandArguments.includes("--help") || commandArguments.includes("-h")) {
    printUpgradeHelp();
    process.exitCode = 0;
  } else {
    let targetDirectory: string | undefined;
    let moduleScope: ModuleScope | undefined;
    let primaryModule: string | undefined;
    let gradleVerificationConfigPath: string | undefined;
    let longCommandTimeoutMs: number | undefined;
    let refreshGradleDiscovery = false;
    let json = false;
    const unexpected: string[] = [];

    for (let index = 0; index < commandArguments.length; index += 1) {
      const argument = commandArguments[index] ?? "";
      if (argument === "--json") {
        json = true;
      } else if (argument === "--refresh-gradle-discovery") {
        refreshGradleDiscovery = true;
      } else if (argument === "--module-scope") {
        const value = commandArguments[index + 1];
        if (value === undefined || value.startsWith("-")) {
          unexpected.push(argument);
        } else {
          if (isModuleScope(value)) {
            moduleScope = value;
          } else {
            unexpected.push(`${argument} ${value}`);
          }
          index += 1;
        }
      } else if (argument.startsWith("--module-scope=")) {
        const value = argument.slice("--module-scope=".length);
        if (isModuleScope(value)) {
          moduleScope = value;
        } else {
          unexpected.push(argument);
        }
      } else if (argument === "--primary-module") {
        const value = commandArguments[index + 1];
        if (value === undefined || value.startsWith("-")) {
          unexpected.push(argument);
        } else {
          primaryModule = value;
          index += 1;
        }
      } else if (argument.startsWith("--primary-module=")) {
        const value = argument.slice("--primary-module=".length);
        if (value.length === 0) {
          unexpected.push(argument);
        } else {
          primaryModule = value;
        }
      } else if (argument === "--gradle-verification-config") {
        const value = commandArguments[index + 1];
        if (value === undefined || value.startsWith("-")) {
          unexpected.push(argument);
        } else {
          gradleVerificationConfigPath = value;
          index += 1;
        }
      } else if (argument.startsWith("--gradle-verification-config=")) {
        const value = argument.slice("--gradle-verification-config=".length);
        if (value.length === 0) {
          unexpected.push(argument);
        } else {
          gradleVerificationConfigPath = value;
        }
      } else if (argument === "--long-command-timeout-ms") {
        const value = commandArguments[index + 1];
        const parsed = value === undefined
          ? undefined
          : parseLongCommandTimeoutMs(value);
        if (parsed === undefined) {
          unexpected.push(value === undefined ? argument : `${argument} ${value}`);
        } else {
          longCommandTimeoutMs = parsed;
          index += 1;
        }
      } else if (argument.startsWith("--long-command-timeout-ms=")) {
        const parsed = parseLongCommandTimeoutMs(
          argument.slice("--long-command-timeout-ms=".length),
        );
        if (parsed === undefined) {
          unexpected.push(argument);
        } else {
          longCommandTimeoutMs = parsed;
        }
      } else if (argument.startsWith("-")) {
        unexpected.push(argument);
      } else if (targetDirectory === undefined) {
        targetDirectory = argument;
      } else {
        unexpected.push(argument);
      }
    }

    if (unexpected.length > 0) {
      process.stderr.write(
        `Unexpected upgrade argument(s): ${unexpected.join(", ")}\n`,
      );
      process.exitCode = 2;
    } else {
      try {
        const options: ProjectUpgradeOptions = {};
        if (moduleScope !== undefined) {
          options.moduleScope = moduleScope;
        }
        if (primaryModule !== undefined) {
          options.primaryModule = primaryModule;
        }
        if (gradleVerificationConfigPath !== undefined) {
          options.gradleVerification = readGradleVerificationConfiguration(
            gradleVerificationConfigPath,
          );
        }
        if (longCommandTimeoutMs !== undefined) {
          options.longCommandTimeoutMs = longCommandTimeoutMs;
        }
        if (refreshGradleDiscovery) {
          options.refreshGradleDiscovery = true;
        }
        const result = runProjectUpgrade(
          targetDirectory ?? process.cwd(),
          options,
        );
        process.stdout.write(
          json
            ? `${JSON.stringify(result, null, 2)}\n`
            : formatProjectUpgradeResult(result),
        );
        process.exitCode = 0;
      } catch (error) {
        printCommandError(error);
        process.exitCode = 1;
      }
    }
  }
} else if (command === "uninstall") {
  if (commandArguments.includes("--help") || commandArguments.includes("-h")) {
    printUninstallHelp();
    process.exitCode = 0;
  } else {
    const unknownOptions = commandArguments.filter(
      (argument) => argument.startsWith("-") && argument !== "--json",
    );
    const targetDirectories = commandArguments.filter(
      (argument) => !argument.startsWith("-"),
    );
    if (unknownOptions.length > 0 || targetDirectories.length > 1) {
      process.stderr.write(
        `Unexpected uninstall argument(s): ${[
          ...unknownOptions,
          ...targetDirectories.slice(1),
        ].join(", ")}\n`,
      );
      process.exitCode = 2;
    } else {
      try {
        const result = runProjectUninstall(
          targetDirectories[0] ?? process.cwd(),
        );
        process.stdout.write(
          commandArguments.includes("--json")
            ? `${JSON.stringify(result, null, 2)}\n`
            : formatProjectUninstallResult(result),
        );
        process.exitCode = 0;
      } catch (error) {
        printCommandError(error);
        process.exitCode = 1;
      }
    }
  }
} else if (command === "doctor") {
  if (commandArguments.includes("--help") || commandArguments.includes("-h")) {
    printDoctorHelp();
    process.exitCode = 0;
  } else {
    const unknownOptions = commandArguments.filter(
      (argument) => argument.startsWith("-") && argument !== "--json" && argument !== "--analyze-build" &&
        !["--profile=static", "--profile=configuration", "--profile=graph"].includes(argument) &&
        !argument.startsWith("--entry=") && !argument.startsWith("--analysis-timeout-ms="),
    );
    const targetDirectories = commandArguments.filter(
      (argument) => !argument.startsWith("-"),
    );
    if (unknownOptions.length > 0 || targetDirectories.length > 1) {
      process.stderr.write(
        `Unexpected doctor argument(s): ${[
          ...unknownOptions,
          ...targetDirectories.slice(1),
        ].join(", ")}\n`,
      );
      process.exitCode = 2;
    } else {
      const report = runDoctor({
        checkDependencies: true,
        checkInstallation: true,
        buildEntries: commandArguments.filter(arg => arg.startsWith("--entry=")).map(arg => arg.slice(8)),
        analyzeBuild: commandArguments.includes("--analyze-build"),
        ...(commandArguments.some(arg => arg.startsWith("--profile=")) ? {
          profileLevel: commandArguments.find(arg => arg.startsWith("--profile="))!.slice(10) as "static" | "configuration" | "graph",
        } : {}),
        buildAnalysisTimeoutMs: Number(commandArguments.find(arg => arg.startsWith("--analysis-timeout-ms="))?.split("=")[1] ?? 120000),
        targetDirectory: targetDirectories[0] ?? process.cwd(),
      });
      if (commandArguments.includes("--json")) {
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      } else {
        process.stdout.write(formatDoctorReport(report));
      }
      process.exitCode = report.ok ? 0 : 1;
    }
  }
} else if ((INSTALLER_COMMANDS as readonly string[]).includes(command)) {
  process.stderr.write(
    `Command "${command}" is scaffolded but not implemented yet.\n`,
  );
  process.exitCode = 1;
} else {
  process.stderr.write(`Unknown command: ${command}\n\n`);
  printHelp();
  process.exitCode = 2;
}
