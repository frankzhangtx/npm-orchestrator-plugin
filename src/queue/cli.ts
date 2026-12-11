#!/usr/bin/env node
import {verifyRevisionSnapshot, revisionBudget} from "./revisions.js";
import { runQueuedModel } from "./model-run.js";
import { gradleBuildRoot } from "../installer/project-capabilities.js";
import { readStoredProjectProfile } from "../adaptation/profile-store.js";
import { profileFactsSha256 } from "../adaptation/policy.js";
import { recheckProjectProfileInputs } from "../adaptation/fingerprint.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { supervise } from "./supervision.js";
import { TaskQueue, publicRun, type DraftInput, type JobKind } from "./queue.js";
import { invariant, isAlive, recoverLock, sha256 } from "./storage.js";
import { runWorker, serve, serviceStatus, startService, stopService, wakeService } from "./service.js";

export async function queueCli(args: string[]): Promise<unknown> {
  const [action = "status", ...rest] = args;
  if (action === "--help" || action === "-h") return {
    usage: "opencode-android-orchestrator queue <action> [directory] [arguments]",
    actions: {
      status: "Durable queue, waiting reasons, notifications and daemon status",
      start: "Start the detached repository scheduler", stop: "Stop scheduling; retain the current executor",
      pause: "Pause new executions", resume: "Resume consumption", snapshot: "[targetBranch] Read compact stable planning metadata",
      list: "<planningHead> [prefix] [query] [cursor] [limit] List bounded stable file pages",
      read: "<planningHead> <path> Read a file at a fixed commit",
      "read-chunk": "<planningHead> <path> [cursor] Read a bounded exact file chunk",
      preview: "<input.json> Read bounded verification at planningHead without approval, queue changes or Gradle",
      draft: "<input.json> Seal contract, plan, scheduling and commit policy in the inbox",
      "withdraw-draft": "<key> <digest> <reason> Archive an unqueued draft without executing it; preserve its original content and withdrawal receipt",
      enqueue: "<key> <digest> <approval> Approve a reviewed draft; new contracts resume the queue and start or wake its service",
      cancel: "<key> Cancel an unstarted contract", revoke: "<key> Revoke future commit authorization",
      integrate: "<key> <approval> <candidate> Request local integration after fresh final acceptance",
      revalidate: "<key> Revalidate an isolated candidate on the current target branch",
      "resume-task": "<key> <approval> Queue approved Coder recovery", "resume-review": "<key> <approval> Queue approved Reviewer recovery",
      abort: "<key> <approval> Queue approved archival and safe workspace handoff",
      recover: "<key> Resume a sealed local commit transaction",
      "recover-lock": "Recover a queue transaction only after proving its owner has exited",
      "clear-fault": "Clear a resolved public fault while no executor is active",
      "recover-execution": "Prove the recorded executor and children have exited, then retain its interrupted workspace",
      priority: "<key> <priority> Reorder an unstarted item without changing its sealed authorization",
      policy: "<workspaceStrategy> <commitPolicy> Change repository defaults only while paused and unoccupied",
    },
  };
  if (action === "_supervise") {
    invariant(rest.length === 2, "Invalid supervisor invocation");
    return supervise(new TaskQueue(rest[1]!), rest[0]!);
  }
  if (action === "_worker") {
    invariant(rest.length === 2, "Invalid executor invocation");
    return runWorker(new TaskQueue(rest[1]!), rest[0]!);
  }
  const [directory = process.cwd(), ...values] = rest;
  const queue = new TaskQueue(directory);
  if (action === "_profile-recheck") {
    invariant(values.length === 0, "Invalid profile recheck invocation");
    const document = queue.storage.read(), active = document.active;
    invariant(active?.id === process.env.AUTOMATION_QUEUE_RUN_ID && active?.worker && isAlive(active.worker) &&
      active.supervision?.state === "RUNNING" && active.supervision.token === process.env.AUTOMATION_WORKER_TOKEN,
    "Profile recheck requires the supervised Worker");
    const item = document.items.find(candidate => candidate.key === active.key)!;
    if (Number(item.contract.schemaVersion) < 10) return {status: "legacy"};
    const stored = readStoredProjectProfile(gradleBuildRoot(queue.config(), item.sourceRoot));
    invariant(stored, "Approved project profile is missing; refresh the proposal");
    const approved = item.contract.adaptation as {profileSha256: string; inputFingerprint: string};
    invariant(profileFactsSha256(stored.profile) === approved.profileSha256 &&
      stored.profile.inputsSha256 === approved.inputFingerprint,
    "Stored project profile differs from the approved adaptation; refresh the proposal");
    const original = JSON.parse(process.env.AUTOMATION_APPROVED_PROFILE_ENV_JSON ?? "{}") as Record<string, string | null>;
    invariant(Object.keys(original).sort().join(",") === "ANDROID_HOME,ANDROID_SDK_ROOT,GIT_CONFIG_COUNT,GIT_CONFIG_KEY_0,GIT_CONFIG_VALUE_0,GRADLE_OPTS" &&
      Object.values(original).every(value => value === null || typeof value === "string"),
    "Approved worker environment snapshot is missing");
    const environment = {...process.env};
    for (const [key, value] of Object.entries(original)) {
      if (value === null) delete environment[key]; else environment[key] = value;
    }
    recheckProjectProfileInputs(stored.profile, environment);
    return {status: "current", profileSha256: approved.profileSha256};
  }
  if (action === "_model-run") {
    invariant(values.length === 4, "Invalid model bridge invocation");
    return runQueuedModel(queue, values[0]!, values[1]!, Number(values[2]), Number(values[3]));
  }
  if (action === "_revision-budget") {
    const document=queue.storage.read(),active=document.active;
    invariant(active?.id===process.env.AUTOMATION_QUEUE_RUN_ID && active?.worker && isAlive(active.worker) &&
      active.supervision?.state==="RUNNING" && active.supervision.token===process.env.AUTOMATION_WORKER_TOKEN,"Revision evidence requires its supervised Worker");
    const item=document.items.find(item=>item.key===active.key)!;
    if (!item.revision) return {revision: null};
    invariant(Date.now()<item.revision.executionDeadline,"Revision execution deadline exhausted");
    const expected=revisionBudget(item.revision,verifyRevisionSnapshot(queue.storage.runtime,item.revision));
    const file=join(queue.storage.runtime,"evidence",item.taskId,"revision-budget.json");
    invariant(JSON.stringify(JSON.parse(readFileSync(file,"utf8")))===JSON.stringify(expected),"Revision budget changed");
    return {sha256:sha256(readFileSync(file)),authorizationDigest:item.digest};
  }
  if (action === "_stage-record") {
    const [phase, previous, next] = values;
    invariant(phase && ["red", "green", "review", "verification-green", "verification-review", "verification-integration"].includes(phase) && previous !== undefined && next && /^[a-f0-9]{64}$/.test(next), "Invalid stage checkpoint");
    queue.storage.transaction(document => {
      const active = document.active;
      invariant(active?.id === process.env.AUTOMATION_QUEUE_RUN_ID && active?.worker && isAlive(active.worker) &&
        active.supervision?.state === "RUNNING" && active.supervision.token === process.env.AUTOMATION_WORKER_TOKEN,
        "Stage checkpoint requires the supervised Worker");
      const item = document.items.find(candidate => candidate.key === active.key)!;
      invariant(Number(item.contract.schemaVersion) >= 7, "Stage checkpoint requires V7 approval");
      if (phase.startsWith("verification-")) invariant((item.contract.verification as {scope?: unknown})?.scope, "Impact scope approval is missing");
      invariant((item.stageRecovery?.[phase]?.sha256 ?? "") === previous, "Stage recovery ledger changed outside its owner");
      const file = join(queue.storage.runtime, "evidence", item.taskId, "stage-recovery", `${phase}.json`);
      invariant(sha256(readFileSync(file)) === next, "Stage recovery bytes changed before checkpoint");
      item.stageRecovery ??= {};
      item.stageRecovery[phase] = { sha256: next };
    });
    return;
  }
  if (action === "issue-delegation") {
    invariant(values.length === 1, "issue-delegation requires a trusted grant JSON file");
    queue.issueDelegation(JSON.parse(readFileSync(values[0]!, "utf8")));
    return { issued: true };
  }
  if (action === "set-run-scope") {
    invariant(values.length === 1, "set-run-scope requires a scope JSON file");
    queue.setRunScope(JSON.parse(readFileSync(values[0]!, "utf8")));
    return { runScope: queue.storage.read().runScope };
  }
  if (action === "_serve") return serve(queue);
  if (action === "status") {
    if (values[0]) return queue.details(values[0]);
    const document = queue.storage.read();
    return { service: serviceStatus(queue), ...document, items: document.items.map(item => queue.present(item, document)), active: publicRun(document.active), runs: document.runs.map(publicRun) };
  }
  if (action === "snapshot") return queue.snapshot(values[0]);
  if (action === "list") return queue.listSnapshot(values[0] ?? "", values[1], values[2], values[3], values[4] === undefined ? undefined : Number(values[4]));
  if (action === "read") return queue.readSnapshot(values[0] ?? "", values[1] ?? "");
  if (action === "read-chunk") return queue.readSnapshotChunk(values[0] ?? "", values[1] ?? "", values[2]);
  if (action === "preview") {
    invariant(values.length === 1, "preview requires an input JSON file containing contract and planningHead");
    return queue.preview(JSON.parse(readFileSync(values[0]!, "utf8")) as DraftInput);
  }
  if (action === "draft") {
    invariant(values.length === 1, "draft requires an input JSON file");
    const draft = queue.draft(JSON.parse(readFileSync(values[0]!, "utf8")) as DraftInput);
    return { ...draft, readiness: queue.reviewDraft(draft), approvalText: queue.approvalText(draft) };
  }
  if (action === "withdraw-draft") {
    invariant(values.length === 3, "withdraw-draft requires exact key, digest and reason");
    const record = queue.withdrawDraft(values[0]!, values[1]!, values[2]!);
    return { key: record.draft.key, digest: record.draft.digest, state: "WITHDRAWN",
      withdrawnAt: record.withdrawnAt, reason: record.reason, pushed: false };
  }
  if (action === "enqueue") {
    invariant(values.length === 3, "enqueue requires key, digest and exact review approval");
    const item = queue.enqueue(values[0]!, values[1]!, values[2]!);
    let serviceError: string | null = null;
    try { startService(queue); } catch (error) { serviceError = String(error); }
    return { key: item.key, state: item.state, commitPolicy: item.commitPolicy, workspaceStrategy: item.workspaceStrategy, serviceError, pushed: false };
  }
  if (action === "start") { startService(queue); return { requested: "start" }; }
  if (action === "stop") { stopService(queue); return { requested: "stop" }; }
  if (["pause", "resume", "clear-fault", "cancel", "revoke", "acknowledge"].includes(action)) {
    const result = queue.control(action as Parameters<TaskQueue["control"]>[0], values[0]);
    wakeService(queue); return { ...result, active: publicRun(result.active), runs: result.runs.map(publicRun) };
  }
  if (action === "recover-lock") {
    recoverLock(queue.storage.lockPath);
    return { recovered: true };
  }
  if (action === "recover-execution") { queue.recoverExecution(); wakeService(queue); return { recovered: true }; }
  if (action === "priority") { queue.reorder(values[0] ?? "", Number(values[1])); wakeService(queue); return { reordered: values[0] }; }
  if (action === "policy") {
    invariant(values.length === 2, "policy requires workspaceStrategy and commitPolicy");
    queue.setPolicy(values[0] as Parameters<TaskQueue["setPolicy"]>[0], values[1] as Parameters<TaskQueue["setPolicy"]>[1]);
    return { policy: queue.config() };
  }
  if (["integrate", "revalidate", "resume-task", "resume-review", "abort", "recover"].includes(action)) {
    const kind = action === "resume-task" ? "resume" : action;
    queue.request(values[0] ?? "", kind as Exclude<JobKind, "execute">, values[1], values[2]);
    startService(queue); return { key: values[0], requested: kind };
  }
  throw new Error(`Unknown queue action: ${action}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  queueCli(process.argv.slice(2)).then(result => {
    if (result !== undefined) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  }).catch(error => { process.stderr.write(`${String(error)}\n`); process.exitCode = 1; });
}
