import { DELEGATION_ENV, type DelegationContext } from "./delegation.js";
import { preauthorizedRevision } from "./revisions.js";
import { tool, type ToolContext, type ToolDefinition } from "@opencode-ai/plugin";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { readStoredProjectProfile, refreshProjectProfile } from "../adaptation/profile-store.js";
import { profileFactsSha256, selectTaskVerification, type ProjectVerificationPolicy, type VerificationSelectionRequest } from "../adaptation/policy.js";
import { assertProjectProfilePlanningHead, recheckProjectProfileInputs } from "../adaptation/fingerprint.js";
import { gradleBuildRoot } from "../installer/project-capabilities.js";
import { installationDoctorChecks } from "../doctor/index.js";
import { git, invariant } from "./storage.js";
import { ApprovalLedger } from "./approvals.js";
import { TaskQueue, publicRun, type DraftInput, type JobKind } from "./queue.js";
import { serviceStatus, startService, stopService, wakeService } from "./service.js";
import { PreviewResources } from "./preview-resources.js";
import { compactVerificationPreview, compactTaskDetails, draftQueueResponse, preparedQueueResponse, queueResponse, readTaskEvidence } from "./presentation.js";

export const QUEUE_TOOL_NAMES = ["android_orchestrator_snapshot", "android_orchestrator_intake", "android_orchestrator_queue"] as const;

export function createQueueTools(worktree: string, approvals = new ApprovalLedger()): Record<string, ToolDefinition> {
  const root = resolve(worktree);
  function bounded(context: ToolContext, mutation = false): TaskQueue {
    invariant(!context.abort.aborted && resolve(context.worktree) === root, "Queue tool workspace mismatch or aborted call");
    invariant(context.agent === "scheduled-planner", "Only the interactive Planner may access contract intake and queue controls");
    if (mutation) {
      const checks = installationDoctorChecks(root);
      const failures = ["installation-manifest", "managed-resources", "managed-permissions"].filter(id => !checks.some(check => check.id === id && check.status === "pass"));
      invariant(failures.length === 0, `Queue mutation requires an intact installation: ${failures.join(", ")}`);
    }
    return new TaskQueue(root);
  }
  function delegation(queue: TaskQueue, context: ToolContext): DelegationContext | undefined {
    const id = process.env[DELEGATION_ENV];
    if (!id) return undefined;
    queue.sessionDelegation(id, context.sessionID);
    return { id, sessionID: context.sessionID, messageID: context.messageID };
  }
  return {
    android_orchestrator_snapshot: tool({
      description: "Read stable committed planning code without following the active Coder's branch or working files. Request compact snapshot metadata, discover paths with bounded list pages, then read exact files or chunks at the same planningHead.",
      args: {
        action: tool.schema.enum(["snapshot", "list", "read", "readChunk"]),
        targetBranch: tool.schema.string().optional(), planningHead: tool.schema.string().optional(),
        path: tool.schema.string().optional(), prefix: tool.schema.string().optional(), query: tool.schema.string().optional(),
        cursor: tool.schema.string().optional(), limit: tool.schema.number().int().min(1).max(200).optional(),
      },
      async execute(args, context) {
        const queue = bounded(context);
        const delegated = delegation(queue, context);
        const grant = delegated ? queue.sessionDelegation(delegated.id, context.sessionID).grant : undefined;
        if (grant) invariant(!args.targetBranch || args.targetBranch === grant.targetBranch, "Delegated snapshot target mismatch");
        if (args.action === "snapshot") return JSON.stringify({ ...queue.snapshot(grant?.targetBranch ?? args.targetBranch),
          ...(grant ? { delegation: { source: "delegatedApproval", ...grant, instructions: "Generate the complete plan and contract within this grant. Draft and enqueue consume explicit delegated approval; do not request or simulate question selections." } } : {}) });
        if (args.action === "list") return JSON.stringify(queue.listSnapshot(args.planningHead ?? "", args.prefix, args.query, args.cursor, args.limit));
        if (args.action === "readChunk") return JSON.stringify(queue.readSnapshotChunk(args.planningHead ?? "", args.path ?? "", args.cursor));
        return JSON.stringify(queue.readSnapshot(args.planningHead ?? "", args.path ?? ""));
      },
    }),
    android_orchestrator_intake: tool({
      description: "Prepare a V10 adaptation contract with a configuration profile refresh, or preview bounded verification at a fixed planningHead. Neither action consumes approval, creates a draft or runs behavior tests. Read oversized results with readPreview until nextCursor is null. Recover an existing draft with reviewDraft and its exact key/digest to obtain a fresh contract question without creating a version. Use withdrawDraft only on an explicit withdrawal request, with the exact unqueued key/digest and a reason; it archives without starting execution. Then seal a proposal-approved contract and plan, or enqueue its exact reviewed digest and human-selected approvalText.",
      args: {
        action: tool.schema.enum(["prepare", "preview", "readPreview", "reviewDraft", "withdrawDraft", "draft", "enqueue"]),
        draftJson: tool.schema.string().optional(), key: tool.schema.string().optional(),
        digest: tool.schema.string().optional(), approval: tool.schema.string().optional(),
        reason: tool.schema.string().optional(),
        resourceId: tool.schema.string().optional(), evidenceSha256: tool.schema.string().optional(), cursor: tool.schema.string().optional(),
      },
      async execute(args, context) {
        const queue = bounded(context, !["preview", "readPreview", "reviewDraft"].includes(args.action));
        const resources = new PreviewResources(queue.storage.runtime, context.sessionID);
        if (args.action === "withdrawDraft") {
          invariant(!process.env[DELEGATION_ENV], "Delegated Planner must use its original trusted driver");
          queue.withdrawDraft(args.key ?? "", args.digest ?? "", args.reason ?? "");
          return queueResponse(compactTaskDetails(queue.details(args.key!)));
        }
        if (args.action === "readPreview") return queueResponse(resources.read(args.resourceId ?? "",
          args.evidenceSha256 ?? "", args.cursor));
        if (args.action === "reviewDraft") {
          invariant(!process.env[DELEGATION_ENV], "Delegated Planner must use its original trusted driver");
          const draft = queue.draftForReview(args.key ?? "", args.digest ?? "");
          const approvalText = queue.approvalText(draft);
          const question = approvals.prepare(context.sessionID, "enqueue", `${draft.key}:${draft.digest}`, "合同确认",
            `确认将 ${draft.key}（摘要 ${draft.digest.slice(0, 12)}，目标 ${draft.targetBranch}）按已展示的合同及提交策略入队？`, approvalText);
          return draftQueueResponse(compactTaskDetails(queue.details(draft.key)), draft.verificationPreview,
            { approvalText, question });
        }
        if (args.action === "prepare") {
          const input = JSON.parse(args.draftJson ?? "{}") as DraftInput & {verificationRequest?: VerificationSelectionRequest};
          invariant(Number(input.contract?.schemaVersion) === 10 && !Object.hasOwn(input.contract, "adaptation") &&
            input.verificationRequest?.version === 1 && typeof input.planningHead === "string",
          "V10 preparation requires an unbound contract, exact verification request and fixed planning HEAD");
          const buildRoot = gradleBuildRoot(queue.config(), queue.storage.root);
          const stored = readStoredProjectProfile(buildRoot);
          let profile = stored?.profile;
          let reusable = profile?.status === "available" && profile.inputs.complete &&
            ["configuration", "graph"].includes(profile.evidenceLevel);
          if (reusable) try {
            recheckProjectProfileInputs(profile!, process.env);
            assertProjectProfilePlanningHead(profile!, input.planningHead);
          } catch { reusable = false; }
          if (!reusable) profile = refreshProjectProfile({targetDirectory: buildRoot,
            level: "configuration", environment: process.env}).profile;
          invariant(profile?.status === "available" && profile.inputs.complete,
            "Configuration profile is unavailable or incomplete");
          assertProjectProfilePlanningHead(profile, input.planningHead);
          const path = "automation/project-verification-policy.json";
          const policy = JSON.parse(git(queue.storage.root, ["show", `${input.planningHead}:${path}`])) as ProjectVerificationPolicy;
          invariant(JSON.stringify(policy) === JSON.stringify(JSON.parse(readFileSync(`${queue.storage.root}/${path}`, "utf8"))),
            "Project verification policy changed after planning");
          const selected = selectTaskVerification(profile, policy, input.verificationRequest, input.planningHead);
          invariant(selected.status === "readyForReview" && selected.proposal && selected.demand,
            `Verification selection is blocked: ${selected.gaps.join(", ")}`);
          const contract = structuredClone(input.contract);
          const selectedTargets = selected.demand.targets.map(target => ({gradleTask: target.taskPath, filter: target.filter}));
          invariant(JSON.stringify(contract.targetTests) === JSON.stringify(selectedTargets),
            "Contract target tests differ from selected verification demand");
          const behaviorKinds = [...new Set(selected.proposal.commands.filter(command => command.purpose === "behavior").map(command => command.kind))];
          invariant(behaviorKinds.length === 1 && ["unit", "device"].includes(behaviorKinds[0]!),
            "Verification kind is ambiguous");
          const verificationKind = behaviorKinds[0] === "device" ? "device" : "jvm";
          const adapter = verificationKind === "device" ? "android-instrumentation" : "jvm-test-listener";
          invariant(profile.adapters.some(value => value.id === adapter && value.status === "available"),
            "Selected verification adapter is unavailable");
          const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
          const adaptation: Record<string, unknown> = {version: 1, profileSha256: profileFactsSha256(profile),
            inputFingerprint: profile.inputsSha256, projectPolicy: policy, policySha256: hash(policy),
            verificationPlanSha256: "", adapterIds: [adapter], taskKind: selected.demand.taskKind,
            verificationKind, commands: selected.proposal.commands, commandsSha256: selected.proposal.commandsSha256};
          contract.adaptation = adaptation;
          const protocol = createRequire(import.meta.url)("../../templates/automation/verification/adaptation-contract.cjs") as
            {verificationPlanDigest: (contract: Record<string, unknown>) => string};
          adaptation.verificationPlanSha256 = protocol.verificationPlanDigest(contract);
          return preparedQueueResponse(contract, {status: selected.status,
            decisions: selected.decisions, gaps: selected.gaps,
            selectedTargets: selected.proposal.selectedTargets,
            auxiliaryTasks: selected.proposal.auxiliaryTasks,
            commandsSha256: selected.proposal.commandsSha256},
            queue.preview({contract, planningHead: input.planningHead}),
            (value, summary) => resources.respond(value, input, summary));
        }
        if (args.action === "preview") {
          const input = JSON.parse(args.draftJson ?? "{}") as DraftInput;
          const value = queue.preview(input);
          return resources.respond(value, input, { ...value,
            verificationPreview: compactVerificationPreview(value.verificationPreview as Record<string, unknown>) });
        }
        const delegated = delegation(queue, context);
        if (args.action === "draft") {
          const input = JSON.parse(args.draftJson ?? "{}") as DraftInput;
          const parent = input.revision ? queue.storage.read().items.find(item => item.key === input.revision!.parentKey) : undefined;
          const preauthorized = preauthorizedRevision(parent, input);
          const draft = queue.draft(input,
            delegated || preauthorized ? undefined : approvals.peek(context, "proposal", "proposal"), delegated);
          if (!delegated && !preauthorized) approvals.consume(context, "proposal", "proposal");
          queue.reviewDraft(draft);
          const approvalText = queue.approvalText(draft);
          if (draft.revision?.preauthorized) return draftQueueResponse(compactTaskDetails(queue.details(draft.key)), draft.verificationPreview,
            { approvalText, approvalSource: "preauthorizedRevision", instruction: "Display the sealed supplemental revision and enqueue its exact digest. Authority comes from the unchanged parent policy; no question receipt is fabricated." });
          if (delegated) return draftQueueResponse(compactTaskDetails(queue.details(draft.key)), draft.verificationPreview ?? queue.verificationPreview(draft.contract),
            { approvalText, approvalSource: "delegatedApproval",
            delegationId: delegated.id, instruction: "Display the sealed contract, then enqueue this exact key and digest with approvalText. The trusted grant is consumed atomically; no question receipt is generated." });
          const question = approvals.prepare(context.sessionID, "enqueue", `${draft.key}:${draft.digest}`, "合同确认",
            `确认将 ${draft.key}（摘要 ${draft.digest.slice(0, 12)}，目标 ${draft.targetBranch}）按已展示的合同及提交策略入队？`, approvalText);
          return draftQueueResponse(compactTaskDetails(queue.details(draft.key)), draft.verificationPreview ?? queue.verificationPreview(draft.contract),
            { approvalText, question });
        }
        // An exact duplicate only returns the already authorized record; it
        // cannot recreate a cancelled task or widen its policy.
        const existing = queue.storage.read().items.some(item => item.key === args.key);
        const preauthorized = queue.storage.read().drafts.find(draft => draft.key === args.key && draft.digest === args.digest)?.revision?.preauthorized;
        const proof = existing || delegated || preauthorized ? undefined : approvals.peek(context, "enqueue", `${args.key}:${args.digest}`);
        const item = queue.enqueue(args.key ?? "", args.digest ?? "", args.approval ?? "", proof, delegated);
        if (proof) approvals.consume(context, "enqueue", `${args.key}:${args.digest}`);
        let serviceError: string | null = null;
        if (!delegated) try { startService(queue); } catch (error) { serviceError = String(error); }
        return JSON.stringify({ key: item.key, state: item.state, workspaceStrategy: item.workspaceStrategy, commitPolicy: item.commitPolicy,
          waitingReason: item.waitingReason, serviceError, ...(delegated ? { serviceOwner: "trusted-trial-driver" } : {}), pushed: false });
      },
    }),
    android_orchestrator_queue: tool({
      description: "Inspect durable queue notifications or manage the single repository executor. Task status and review return bounded summaries and an evidence index. Use readEvidence with key, name and evidenceSha256 from the index, then nextCursor, to read exact evidence before approval as needed. Use the complete registered question returned by review; never reconstruct it. Acceptance, recovery and abort share the executor. Integration requires the latest candidate hash and human approval.",
      args: {
        action: tool.schema.enum(["status", "review", "readEvidence", "start", "stop", "pause", "resume", "clear-fault", "cancel", "revoke", "acknowledge", "integrate", "revalidate", "resume-task", "resume-review", "abort", "recover", "recover-execution", "priority", "policy"]),
        operation: tool.schema.enum(["integrate", "resume-task", "resume-review", "abort"]).optional(),
        key: tool.schema.string().optional(), approval: tool.schema.string().optional(), candidate: tool.schema.string().optional(),
        name: tool.schema.string().optional(), evidenceSha256: tool.schema.string().optional(), cursor: tool.schema.string().optional(),
        priority: tool.schema.number().int().min(-100).max(100).optional(),
        workspaceStrategy: tool.schema.enum(["inPlaceExclusive", "isolatedWorktree"]).optional(),
        commitPolicy: tool.schema.enum(["humanApproval", "autoCommit"]).optional(),
      },
      async execute(args, context) {
        const queue = bounded(context, !["status", "review", "readEvidence"].includes(args.action));
        if (process.env[DELEGATION_ENV]) {
          delegation(queue, context);
          invariant(["status", "readEvidence"].includes(args.action), "Delegated Planner cannot widen queue controls; the trusted driver owns cleanup");
        }
        if (args.action === "readEvidence") {
          invariant(args.key && args.name, "Evidence read requires a task key and resource name");
          return queueResponse(readTaskEvidence(queue.details(args.key), args.name, args.evidenceSha256 ?? "", args.cursor));
        }
        if (args.action === "status") {
          if (args.key) return queueResponse(compactTaskDetails(queue.details(args.key)));
          const document = queue.storage.read();
          return JSON.stringify({ service: serviceStatus(queue), paused: document.paused, fault: document.fault, active: publicRun(document.active),
            items: document.items.map(item => {
              const { key, taskId, state, recordedState, progress, waitingReason, workspaceStrategy, commitPolicy,
                targetBranch, taskRoot, dependsOn, sealedDiff, candidateId, completedCommit } = queue.present(item, document);
              const { precondition } = item;
              return { readiness: precondition ? { state: precondition.state, reasonCode: precondition.reasonCode,
                checkedAt: precondition.checkedAt, planningHead: precondition.planningHead, pathCount: precondition.paths.length,
                codingStarted: false, workspaceCreated: false } : null,
                key, taskId, state, recordedState, progress, waitingReason, workspaceStrategy, commitPolicy,
                targetBranch, taskRoot, dependsOn, sealedDiff, candidateId, completedCommit, pushed: false };
            }),
            drafts: document.drafts.filter(draft => !document.items.some(item => item.key === draft.key))
              .map(draft => ({ key: draft.key, digest: draft.digest, taskId: draft.taskId, version: draft.version,
                targetBranch: draft.targetBranch, planningHead: draft.planningHead, state: "DRAFT", nextAction: "reviewDraft" })),
            withdrawnDraftCount: document.withdrawnDrafts?.length ?? 0,
            withdrawnDrafts: (document.withdrawnDrafts ?? []).slice(-20).map(record => ({
              key: record.draft.key, digest: record.draft.digest, state: "WITHDRAWN",
              withdrawnAt: record.withdrawnAt })),
            withdrawnDraftsTruncated: (document.withdrawnDrafts?.length ?? 0) > 20,
            notifications: document.notifications.filter(notification => !notification.acknowledged) });
        }
        if (args.action === "review") {
          invariant(args.operation && args.key, "Review requires a task key and operation");
          const item = queue.item(args.key);
          const config = queue.config();
          const approval = args.operation === "integrate" ? config.approvalPhrases.acceptance : args.operation === "abort" ? config.approvalPhrases.abort : config.approvalPhrases.resume;
          invariant(approval, "Approval phrase is missing");
          const binding = queue.operationBinding(item, args.operation);
          const question = approvals.prepare(context.sessionID, args.operation, binding,
            args.operation === "integrate" ? "最终验收" : args.operation === "abort" ? "中止确认" : "恢复确认",
            `确认对 ${item.key} 执行 ${args.operation}？候选 ${item.candidateId?.slice(0, 12) ?? "未封存"}，目标 ${item.targetBranch}；仅在本地处理，不推送。`, approval);
          return queueResponse({ question, ...compactTaskDetails(queue.details(args.key)), operation: args.operation });
        }
        if (args.action === "start") startService(queue);
        else if (args.action === "stop") stopService(queue);
        else if (args.action === "recover-execution") queue.recoverExecution();
        else if (args.action === "priority") queue.reorder(args.key ?? "", args.priority ?? NaN);
        else if (args.action === "policy") {
          invariant(args.workspaceStrategy && args.commitPolicy, "Specify both repository policies");
          queue.setPolicy(args.workspaceStrategy, args.commitPolicy);
        }
        else if (["pause", "resume", "clear-fault", "cancel", "revoke", "acknowledge"].includes(args.action)) queue.control(args.action as Parameters<TaskQueue["control"]>[0], args.key);
        else {
          const item = queue.item(args.key ?? "");
          const needsApproval = ["integrate", "resume-task", "resume-review", "abort"].includes(args.action);
          const proof = needsApproval ? approvals.consume(context, args.action, queue.operationBinding(item, args.action)) : undefined;
          queue.request(args.key ?? "", (args.action === "resume-task" ? "resume" : args.action) as Exclude<JobKind, "execute">, args.approval, args.candidate, proof);
          startService(queue);
        }
        wakeService(queue);
        return JSON.stringify({ requested: args.action, key: args.key, pushed: false });
      },
    }),
  };
}

/** In unattended runs, executable shell syntax and indirect Git entry points
 * cannot extend the installed agents' command allowlists. */
export function guardExecutorCommand(input: { tool: string }, output: { args: unknown }, directory?: string): void {
  if (!process.env.AUTOMATION_QUEUE_RUN_ID || input.tool !== "bash") return;
  const command = (output.args as { command?: unknown })?.command;
  invariant(typeof command === "string", "Executor shell command is missing");
  invariant(!/[\n\r;|&<>`\\]|\$\(/.test(command), "Shell chaining, substitution and redirection are forbidden in unattended execution");
  const readOnlyGit = /^git (?:status(?: --short)?|diff(?: --(?:stat|name-only))?|rev-parse (?:HEAD|--show-toplevel)|ls-files|show HEAD(?: --stat)?)$/;
  const scripts = /^\.\/scripts\/automation\/(?:status|select-task|claim-task|block-task|record-red|quality-gate|submit-review)\.sh [^\n]+$/;
  const gradle = /^\.\/gradlew (?:(?::?[A-Za-z][A-Za-z0-9_.:-]*)(?: --tests [A-Za-z0-9_.#$*'"-]+)?)(?: (?::?[A-Za-z][A-Za-z0-9_.:-]*))*$/;
  invariant(readOnlyGit.test(command) || scripts.test(command) || gradle.test(command), "Command is outside the unattended allowlist; direct or indirect remote push and Git mutation are forbidden");
  if (gradle.test(command)) {
    invariant(directory, "Gradle execution requires the recorded project configuration");
    const queue = new TaskQueue(directory);
    const document = queue.storage.read();
    const activeItem = document.items.find(item => item.key === document.active?.key);
    invariant((activeItem?.contract.verification as {scope?: {version?: number}} | undefined)?.scope?.version !== 3,
      "Bounded verification permits only managed scripts; direct Gradle cannot extend the approved tasks or filters");
    invariant(!(activeItem?.contract.verification as {scope?: unknown} | undefined)?.scope,
      "Affected verification requires the managed scripts to select and record tasks before execution");
    const config = queue.config();
    invariant(gradleBuildRoot(config, directory) === resolve(directory),
      "Nested builds must use the managed verification scripts, which select the recorded Gradle root");
    const allowed = Object.values(config.gradleVerification).flat();
    const arguments_ = command.slice("./gradlew ".length).split(" ");
    for (let index = 0; index < arguments_.length; index += 1) {
      if (arguments_[index] === "--tests") { index += 1; continue; }
      invariant(allowed.includes(arguments_[index]!), "Gradle task is outside the configured verification allowlist");
    }
  }
}
