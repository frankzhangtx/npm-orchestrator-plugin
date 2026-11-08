import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

import {
  tool,
  type PluginInput,
  type ToolContext,
  type ToolDefinition,
} from "@opencode-ai/plugin";

import {
  installationDoctorChecks,
  runDoctor,
  type DoctorCheck,
  type DoctorOptions,
  type DoctorReport,
} from "../doctor/index.js";
import { selectTaskVerification, suggestProjectVerificationPolicy, type ProjectVerificationPolicy,
  type VerificationSelectionRequest } from "../adaptation/policy.js";
import { assertProjectProfilePlanningHead } from "../adaptation/fingerprint.js";

export const ORCHESTRATOR_STATUS_TOOL_NAME =
  "android_orchestrator_status";
export const ORCHESTRATOR_DOCTOR_TOOL_NAME =
  "android_orchestrator_doctor";
export const READ_ONLY_TOOL_NAMES = [
  ORCHESTRATOR_STATUS_TOOL_NAME,
  ORCHESTRATOR_DOCTOR_TOOL_NAME,
] as const;

export type ReadOnlyToolName = (typeof READ_ONLY_TOOL_NAMES)[number];
export type ReadOnlyTools = Record<ReadOnlyToolName, ToolDefinition>;

export type ReadOnlyToolErrorCode =
  | "INVALID_TASK_ID"
  | "WORKSPACE_MISMATCH"
  | "TOOL_ABORTED"
  | "UNTRUSTED_INSTALLATION"
  | "STATUS_RUNNER_UNAVAILABLE"
  | "STATUS_COMMAND_FAILED"
  | "STATUS_OUTPUT_TOO_LARGE"
  | "INVALID_STATUS_OUTPUT";

export class ReadOnlyToolError extends Error {
  readonly code: ReadOnlyToolErrorCode;
  readonly details: readonly string[];

  constructor(
    code: ReadOnlyToolErrorCode,
    message: string,
    details: readonly string[] = [],
  ) {
    super(message);
    this.name = "ReadOnlyToolError";
    this.code = code;
    this.details = details;
  }
}

export interface StatusRunnerInput {
  scriptPath: string;
  targetDirectory: string;
  taskId: string;
}

export interface StatusRunnerResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export type StatusRunner = (
  input: StatusRunnerInput,
) => Promise<StatusRunnerResult>;
export type DoctorRunner = (options: DoctorOptions) => DoctorReport;
export type InstallationCheckRunner = (
  targetDirectory: string,
) => readonly DoctorCheck[];

export interface ReadOnlyToolsOptions {
  directory: string;
  worktree: string;
  shell?: PluginInput["$"];
  doctorRunner?: DoctorRunner;
  installationCheckRunner?: InstallationCheckRunner;
  statusRunner?: StatusRunner;
}

const TASK_ID_PATTERN = /^TASK-[A-Z0-9-]+$/;
const STATUS_SCRIPT_RELATIVE_PATH = "scripts/automation/status.sh";
const MAX_STATUS_OUTPUT_BYTES = 16 * 1024;
const REQUIRED_STATUS_CHECKS = [
  "installation-manifest",
  "managed-resources",
  "managed-permissions",
] as const;

function isInside(root: string, candidate: string): boolean {
  const pathFromRoot = relative(root, candidate);
  return (
    pathFromRoot === "" ||
    (pathFromRoot !== ".." &&
      !pathFromRoot.startsWith(`..${sep}`) &&
      !isAbsolute(pathFromRoot))
  );
}

function assertContextIsBounded(
  context: ToolContext,
  projectWorktree: string,
): string {
  const contextWorktree = resolve(context.worktree);
  const contextDirectory = resolve(context.directory);

  if (
    contextWorktree !== projectWorktree ||
    !isInside(projectWorktree, contextDirectory)
  ) {
    throw new ReadOnlyToolError(
      "WORKSPACE_MISMATCH",
      "The tool context does not match the workspace that loaded the plugin.",
      [
        `Plugin worktree: ${projectWorktree}`,
        `Context worktree: ${contextWorktree}`,
        `Context directory: ${contextDirectory}`,
      ],
    );
  }

  if (context.abort.aborted) {
    throw new ReadOnlyToolError(
      "TOOL_ABORTED",
      "The read-only tool call was aborted before execution.",
    );
  }

  return contextDirectory;
}

function createShellStatusRunner(shell: PluginInput["$"]): StatusRunner {
  return async ({ scriptPath, targetDirectory, taskId }) => {
    const result = await shell`${scriptPath} ${taskId}`
      .cwd(targetDirectory)
      .quiet()
      .nothrow();
    return {
      exitCode: result.exitCode,
      stdout: result.stdout.toString("utf8"),
      stderr: result.stderr.toString("utf8"),
    };
  };
}

const unavailableStatusRunner: StatusRunner = async () => {
  throw new ReadOnlyToolError(
    "STATUS_RUNNER_UNAVAILABLE",
    "OpenCode did not provide the shell adapter required by the status tool.",
  );
};

function trustedStatusInstallation(
  checks: readonly DoctorCheck[],
): readonly string[] {
  const checksById = new Map(checks.map((check) => [check.id, check]));
  return REQUIRED_STATUS_CHECKS.flatMap((id) => {
    const check = checksById.get(id);
    if (check === undefined) {
      return [`${id}: required integrity check is missing`];
    }
    if (check.status !== "pass") {
      return [
        `${id}: ${check.summary}`,
        ...check.details.map((detail) => `${id}: ${detail}`),
      ];
    }
    return [];
  });
}

function parseStatusOutput(stdout: string, taskId: string): unknown {
  if (Buffer.byteLength(stdout, "utf8") > MAX_STATUS_OUTPUT_BYTES) {
    throw new ReadOnlyToolError(
      "STATUS_OUTPUT_TOO_LARGE",
      `The status command returned more than ${MAX_STATUS_OUTPUT_BYTES} bytes.`,
    );
  }

  let value: unknown;
  try {
    value = JSON.parse(stdout) as unknown;
  } catch (error) {
    throw new ReadOnlyToolError(
      "INVALID_STATUS_OUTPUT",
      "The status command did not return valid JSON.",
      [error instanceof Error ? error.message : String(error)],
    );
  }

  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    !("contract" in value) ||
    typeof value.contract !== "object" ||
    value.contract === null ||
    Array.isArray(value.contract) ||
    !("id" in value.contract) ||
    value.contract.id !== taskId
  ) {
    throw new ReadOnlyToolError(
      "INVALID_STATUS_OUTPUT",
      "The status JSON does not identify the requested task contract.",
    );
  }

  return value;
}

function validateTaskId(taskId: string): void {
  if (!TASK_ID_PATTERN.test(taskId)) {
    throw new ReadOnlyToolError(
      "INVALID_TASK_ID",
      "Task ID must match TASK-[A-Z0-9-]+.",
    );
  }
}

export function createReadOnlyTools(
  options: ReadOnlyToolsOptions,
): ReadOnlyTools {
  const projectDirectory = resolve(options.directory);
  const projectWorktree = resolve(options.worktree);
  if (!isInside(projectWorktree, projectDirectory)) {
    throw new ReadOnlyToolError(
      "WORKSPACE_MISMATCH",
      "The plugin directory must be inside its worktree.",
      [
        `Plugin worktree: ${projectWorktree}`,
        `Plugin directory: ${projectDirectory}`,
      ],
    );
  }

  const doctorRunner = options.doctorRunner ?? runDoctor;
  const installationCheckRunner =
    options.installationCheckRunner ?? installationDoctorChecks;
  const statusRunner =
    options.statusRunner ??
    (options.shell === undefined
      ? unavailableStatusRunner
      : createShellStatusRunner(options.shell));

  return {
    [ORCHESTRATOR_STATUS_TOOL_NAME]: tool({
      description:
        "Read the authenticated automation state and evidence for one TASK-[A-Z0-9-]+ contract in the current Android project.",
      args: {
        taskId: tool.schema
          .string()
          .regex(TASK_ID_PATTERN, "Task ID must match TASK-[A-Z0-9-]+."),
      },
      async execute({ taskId }, context) {
        validateTaskId(taskId);
        assertContextIsBounded(context, projectWorktree);
        const integrityFailures = trustedStatusInstallation(
          installationCheckRunner(projectWorktree),
        );
        if (integrityFailures.length > 0) {
          throw new ReadOnlyToolError(
            "UNTRUSTED_INSTALLATION",
            "Status execution was refused because the installed read-only script could not be authenticated.",
            integrityFailures,
          );
        }

        context.metadata({
          title: `Android orchestrator status: ${taskId}`,
          metadata: {
            readOnly: true,
            taskId,
          },
        });
        const result = await statusRunner({
          scriptPath: join(projectWorktree, STATUS_SCRIPT_RELATIVE_PATH),
          targetDirectory: projectWorktree,
          taskId,
        });
        if (result.exitCode !== 0) {
          const detail = result.stderr.trim() || result.stdout.trim();
          throw new ReadOnlyToolError(
            "STATUS_COMMAND_FAILED",
            `The status command exited with status ${result.exitCode}.`,
            detail.length === 0 ? [] : [detail.slice(-4_000)],
          );
        }

        const status = parseStatusOutput(result.stdout, taskId);
        return {
          output: `${JSON.stringify(status)}\n`,
          metadata: {
            readOnly: true,
            taskId,
          },
        };
      },
    }),
    [ORCHESTRATOR_DOCTOR_TOOL_NAME]: tool({
      description:
        "Run read-only OpenCode, Android, dependency, SDK, and installed-resource diagnostics. Select static, configuration, or graph profile evidence when planning verification; graph entries must be exact observed task paths.",
      args: {
        profileLevel: tool.schema.enum(["static", "configuration", "graph"]).optional(),
        buildEntries: tool.schema.array(tool.schema.string().regex(/^:(?:[A-Za-z0-9_.-]+(?::[A-Za-z0-9_.-]+)*)$/)).max(32).optional(),
        planningHead: tool.schema.string().regex(/^[a-f0-9]{40,64}$/).optional(),
        verificationRequest: tool.schema.object({
          version: tool.schema.literal(1),
          taskKind: tool.schema.enum(["behavior-change", "preservation"]),
          criteria: tool.schema.array(tool.schema.object({
            id: tool.schema.string(), testSourcePath: tool.schema.string(), filter: tool.schema.string(),
          })).min(1).max(128),
          affectedPaths: tool.schema.array(tool.schema.string()).max(1024),
          includeAssemble: tool.schema.boolean().optional(),
          includeLint: tool.schema.boolean(),
          variants: tool.schema.enum(["all", "debug"]),
          environmentKeys: tool.schema.array(tool.schema.string()).max(128),
        }).optional(),
      },
      async execute(args, context) {
        if (args.buildEntries !== undefined && args.profileLevel !== "graph")
          throw new Error("Exact build entries require graph-level profile evidence");
        if (args.verificationRequest !== undefined && args.profileLevel === "static")
          throw new Error("Verification selection requires configuration-level profile evidence");
        const targetDirectory = assertContextIsBounded(
          context,
          projectWorktree,
        );
        context.metadata({
          title: "Android orchestrator doctor",
          metadata: {
            readOnly: true,
            targetDirectory,
          },
        });
        const report = doctorRunner({
          checkDependencies: true,
          checkInstallation: true,
          targetDirectory,
          ...(args.profileLevel === undefined ? {} : { profileLevel: args.profileLevel }),
          ...(args.buildEntries === undefined ? {} : { buildEntries: args.buildEntries }),
          ...(args.verificationRequest === undefined || args.profileLevel !== undefined ? {} : { profileLevel: "configuration" }),
        });
        let verificationSelection;
        let verificationPolicySuggestion;
        if (args.verificationRequest !== undefined) {
          const blocked = (gap: string) => ({version: 1 as const, status: "blocked" as const,
            demand: null, proposal: null, decisions: [], gaps: [gap]});
          const profile = report.projectProfile;
          const projectRoot = profile?.project.gitRoot;
          if (args.planningHead === undefined) {
            verificationSelection = blocked("PLANNING_HEAD_REQUIRED");
          } else if (!profile || !projectRoot || !isInside(realpathSync(projectWorktree), realpathSync(projectRoot))) {
            verificationSelection = blocked("PROJECT_PROFILE_UNAVAILABLE");
          } else {
            try {
              assertProjectProfilePlanningHead(profile, args.planningHead);
              const committed = spawnSync("git", ["-C", projectRoot, "show",
                `${args.planningHead}:automation/project-verification-policy.json`],
              {encoding:"utf8",timeout:10_000,maxBuffer:256*1024});
              if (committed.status !== 0 && !committed.error) {
                const inventory = spawnSync("git", ["-C", projectRoot, "ls-tree", "--name-only",
                  args.planningHead, "--", "automation/project-verification-policy.json"],
                {encoding:"utf8",timeout:10_000,maxBuffer:1024});
                if (inventory.status === 0 && !inventory.error && inventory.stdout.trim() === "") {
                  verificationPolicySuggestion = suggestProjectVerificationPolicy(profile,
                    args.verificationRequest as VerificationSelectionRequest);
                  verificationSelection = blocked("PROJECT_VERIFICATION_POLICY_REVIEW_REQUIRED");
                } else throw new Error("Committed project policy is unreadable");
              } else if (committed.status !== 0 || committed.error || Buffer.byteLength(committed.stdout ?? "") > 256 * 1024)
                throw new Error("Committed project policy is unavailable");
              else {
                const policy = JSON.parse(committed.stdout) as ProjectVerificationPolicy;
                verificationSelection = selectTaskVerification(profile, policy,
                  args.verificationRequest as VerificationSelectionRequest, args.planningHead);
              }
            } catch {
              verificationSelection = blocked("PROJECT_PROFILE_OR_POLICY_DIFFERS_FROM_PLANNING_HEAD");
            }
          }
        }
        return {
          output: `${JSON.stringify({...report,
            ...(verificationSelection === undefined ? {} : {verificationSelection}),
            ...(verificationPolicySuggestion === undefined ? {} : {verificationPolicySuggestion})}, null, 2)}\n`,
          metadata: {
            readOnly: true,
            ok: report.ok,
            targetDirectory,
          },
        };
      },
    }),
  };
}
