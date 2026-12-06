import { verifyRevisionSnapshot, revisionBudget } from "./revisions.js";
import { scopeAllows } from "./run-scope.js";
import { readinessMessage } from "./preconditions.js";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertAuthorized, continuityPolicy, isolatedAutoIntegrationAuthorized, planningInputsDigest, matchesPath, now, TaskQueue, type QueueItem, type QueueRun } from "./queue.js";
import { atomicJson, fileLock, git, gitBuffer, invariant, processIdentity, readJson, recoverLock, safePath, sha256 } from "./storage.js";
import { workerEnvironmentReferences } from "./execution-environment.js";
import { gradleBuildRoot } from "../installer/project-capabilities.js";
import { readStoredProjectProfile } from "../adaptation/profile-store.js";
import { profileFactsSha256 } from "../adaptation/policy.js";
import { recheckProjectProfileInputs } from "../adaptation/fingerprint.js";

interface Workspace {
  taskId: string; sourceRoot: string; originalBranch: string; baselineHead: string;
  taskRoot: string; taskBranch: string; workspaceStrategy: string;
  repositoryLeaseRequired: boolean; queueKey: string; commitPolicy: string;
  worktreeAllowlist: string[]; codingCycle: number; reviewCycles: number;
  [key: string]: unknown;
}
interface CommitTransaction {
  id: string; taskId: string; queueKey: string; stage: "INTENT" | "COMMITTED" | "VERIFIED" | "INTEGRATED" | "COMPLETED";
  baselineHead: string; tree: string; sealedDiff: string; commit: string | null;
  targetBranch: string; authorization: { source: "humanAcceptance" | "contractAutoCommit"; digest: string; candidate: string; targetHead: string };
  paths: string[];
  approvalProof?: QueueItem["authorization"]["proof"];
  pushed: false; createdAt: string;
}
const bridge = fileURLToPath(new URL("./cli.js", import.meta.url));

export function workerEnvironment(runId: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, AUTOMATION_QUEUE_RUN_ID: runId, OPENCODE_ANDROID_ORCHESTRATOR_QUEUE_CLI: bridge,
    GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: "/dev/null" };
  // Model/tool arguments cannot enable shell test bypasses in production runs.
  delete env.AUTOMATION_TEST_MODE;
  delete env.AUTOMATION_SKIP_AGENT_RUN;
  delete env.AUTOMATION_PROJECT_ROOT;
  delete env.AUTOMATION_RUNTIME_ROOT;
  return env;
}

export function helper(root: string, name: string, args: string[] = [], runId = ""): string {
  invariant(/^automation_[a-z_]+$/.test(name), "Invalid automation helper");
  const result = spawnSync("bash", ["-euc", 'source "$1"; shift; "$@"', "automation-helper", join(root, "scripts/automation/lib.sh"), name, ...args], {
    cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, env: workerEnvironment(runId),
  });
  invariant(result.status === 0 && !result.error, `${name}: exit=${result.status} signal=${result.signal}: ${result.error?.message || (result.stderr || result.stdout || "").trim().slice(-8000) || "no diagnostic output"}`);
  return result.stdout.trimEnd();
}

async function script(root: string, name: string, args: string[], runId: string): Promise<void> {
  invariant(/^[a-z-]+\.sh$/.test(name), "Invalid automation script");
  await new Promise<void>((done, reject) => {
    let stderr = "";
    const child = spawn("bash", [join(root, "scripts/automation", name), ...args], {
      cwd: root, stdio: ["inherit", "inherit", "pipe"], env: workerEnvironment(runId),
    });
    child.stderr!.on("data", (chunk: Buffer) => {
      process.stderr.write(chunk);
      stderr = (stderr + chunk.toString()).slice(-8000);
    });
    child.once("error", reject);
    child.once("close", (code, signal) => code === 0 ? done() : reject(new Error(`${name} exited with ${code ?? signal}${stderr.trim() ? `: ${stderr.trim()}` : ""}`)));
  });
}

export class QueueExecutor {
  private readonly evidence: string;
  private readonly workspacePath: string;
  private readonly previousAgentRuns: number;
  private readonly approvalEnvironment = { ...process.env };
  constructor(readonly queue: TaskQueue, readonly run: QueueRun) {
    const item = queue.item(run.key);
    this.evidence = join(queue.storage.runtime, "evidence", item.taskId);
    this.workspacePath = join(queue.storage.runtime, "workspaces", `${item.taskId}.json`);
    const runs = join(this.evidence, "agent-runs.jsonl");
    this.previousAgentRuns = existsSync(runs) ? readFileSync(runs, "utf8").trim().split("\n").filter(Boolean).length : 0;
  }
  private item(): QueueItem { return this.queue.item(this.run.key); }
  private assertAdaptationFresh(): void {
    const item = this.item();
    if (Number(item.contract.schemaVersion) < 10) return;
    const stored = readStoredProjectProfile(gradleBuildRoot(this.queue.config(), item.sourceRoot));
    invariant(stored, "Approved project profile is missing; refresh the proposal");
    const approved = item.contract.adaptation as { profileSha256: string; inputFingerprint: string };
    invariant(profileFactsSha256(stored.profile) === approved.profileSha256 &&
      stored.profile.inputsSha256 === approved.inputFingerprint,
    "Stored project profile differs from the approved adaptation; refresh the proposal");
    recheckProjectProfileInputs(stored.profile, this.approvalEnvironment);
  }
  private async runStageScript(root: string, name: string, args: string[]): Promise<void> {
    // An approved abort archives the candidate and releases its workspace.
    // Input drift must continue to block execution, but cannot block cleanup.
    if (this.run.kind !== "abort") this.assertAdaptationFresh();
    await script(root, name, args, this.run.id);
  }
  private workspace(): Workspace { return readJson<Workspace>(this.workspacePath); }
  private state(): string {
    const path = join(this.queue.storage.runtime, "state", `${this.item().taskId}.json`);
    return existsSync(path) ? readJson<{state: string}>(path).state : this.item().state;
  }
  private setState(state: string, note: string): void {
    const item = this.item();
    const path = join(this.queue.storage.runtime, "state", `${item.taskId}.json`);
    const previous = existsSync(path) ? readJson<{revision: number}>(path) : { revision: 0 };
    atomicJson(path, { taskId: item.taskId, queueRunId: this.run.id, state, revision: previous.revision + 1, updatedAt: now(), updatedBy: "queue-executor", note });
    this.queue.storage.transaction(document => {
      invariant(document.active?.id === this.run.id, "Executor no longer owns the queue slot");
      const current = document.items.find(candidate => candidate.key === item.key)!;
      current.state = state;
      // Publish the reason with the state, before asynchronous reconciliation.
      current.waitingReason = ["BLOCKED", "TEST_FAILED", "NEEDS_HUMAN", "INTEGRATION_BLOCKED"].includes(state) ? note : null;
      this.queue.notify(document, current, note);
    });
  }
  private assertOwner(): void {
    const document = this.queue.storage.read();
    invariant(scopeAllows(document.runScope, this.run.key, this.run.kind === "abort"), "Run scope expired or excludes this task");
    const active = document.active;
    invariant(!active?.supervision || active.supervision.state === "RUNNING", "Worker termination is pending; no new execution action is authorized");
    invariant(active?.id === this.run.id && active.worker?.pid === process.pid, "Executor does not own the repository slot");
    invariant(active.worker.started === processIdentity(process.pid)?.started, "Executor process identity changed");
    if (this.run.kind !== "abort") {
      assertAuthorized(this.item());
      invariant(this.item().request?.kind !== "abort", "Approved abort requested; preserve the candidate before further integration");
    }
    this.queue.config();
  }
  private lease(item: QueueItem, root: string): void {
    helper(root, "automation_acquire_repository_lease", [item.taskId, item.sourceRoot, item.workspaceStrategy], this.run.id);
    if (existsSync(this.workspacePath)) atomicJson(this.workspacePath, { ...this.workspace(), repositoryLeaseRequired: true, executionExited: false });
  }
  private executionInputsChanged(path: string, item: QueueItem): boolean {
    // Other completed tasks bring their own sealed planning files. Those files
    // are protected from Coder edits but are not this task's execution policy.
    const otherArtifact = this.queue.storage.read().items.some(other =>
      other.taskId !== item.taskId && other.state === "COMPLETED" &&
      (path === other.contract.planPath || path === `automation/tasks/${other.taskId}.json`));
    return !otherArtifact && this.queue.config().protectedPaths.some(pattern => matchesPath(pattern, path));
  }
  private startupReady(item: QueueItem): boolean {
    const readiness = this.queue.readiness(item);
    if (readiness.state !== "READY") {
      this.queue.storage.transaction(document => {
        invariant(document.active?.id === this.run.id, "Executor lost its slot during precondition check");
        this.queue.waitForPrecondition(document, document.items.find(candidate => candidate.key === item.key)!, readiness);
      });
      return false;
    }
    return true;
  }
  private prepare(): boolean {
    const item = this.item();
    if (!this.startupReady(item)) return false;
    const config = this.queue.config();
    if (item.workspaceStrategy === "isolatedWorktree") {
      const shared = createRequire(import.meta.url)("../../templates/automation/verification/project.cjs") as {
        gradleBuildRoot(config: unknown, root: string): string;
        assertIsolatedBuildEnvironment(root: string): void;
      };
      shared.assertIsolatedBuildEnvironment(shared.gradleBuildRoot(config, item.sourceRoot));
    }
    invariant(config.unitTestsEnabled === true, "Queued execution requires full unit tests; enable unitTestsEnabled");
    const target = git(item.sourceRoot, ["rev-parse", `refs/heads/${item.targetBranch}`]);
    git(item.sourceRoot, ["merge-base", "--is-ancestor", item.planningHead, target]);
    const changed = target === item.planningHead ? [] : gitBuffer(item.sourceRoot, ["diff", "--no-renames", "--name-only", "-z", item.planningHead, target, "--"]).toString("utf8").split("\0").filter(Boolean);
    const relevant = changed.filter(path => (item.contract.allowedPaths as string[]).some(pattern => matchesPath(pattern, path)) || this.executionInputsChanged(path, item));
    const policy = continuityPolicy(item.contract);
    const refresh: { policy: string; inputDigest?: string; integratedTasks: string[]; reason: string | null } = {
      policy: policy?.planningRefresh ?? "legacy", integratedTasks: [], reason: null,
    };
    if (policy) {
      invariant(item.planningInputsSha256 === planningInputsDigest(item.sourceRoot, item.planningHead, policy.planningInputs), "Approved planning input snapshot is missing or changed");
      refresh.inputDigest = planningInputsDigest(item.sourceRoot, target, policy.planningInputs);
      if (refresh.inputDigest !== item.planningInputsSha256) refresh.reason = "Declared planning inputs changed; approve a revised contract";
      else if (changed.some(path => this.executionInputsChanged(path, item))) refresh.reason = "Execution configuration changed; approve a revised contract";
      else if (target !== item.planningHead) {
        if (policy.planningRefresh === "reject") refresh.reason = "Planning baseline changed and refresh was not approved";
        else {
          const completed = this.queue.storage.read().items.filter(other => other.state === "COMPLETED" &&
            other.sourceRoot === item.sourceRoot && other.targetBranch === item.targetBranch && other.completedCommit);
          const commits = git(item.sourceRoot, ["rev-list", "--reverse", "--parents", `${item.planningHead}..${target}`]).split("\n").filter(Boolean);
          let parent = item.planningHead;
          for (const line of commits) {
            const [commit, previous, ...extraParents] = line.split(" ");
            const owner = completed.find(other => other.completedCommit === commit);
            if (!owner || previous !== parent || extraParents.length) {
              refresh.reason = "Target contains changes outside completed queue integrations; approve a revised contract"; break;
            }
            assertAuthorized(owner);
            const transaction = readJson<CommitTransaction>(join(this.queue.storage.runtime, "evidence", owner.taskId, "commit-transaction.json"));
            invariant(transaction.stage === "COMPLETED" && transaction.commit === commit && transaction.baselineHead === parent &&
              transaction.queueKey === owner.key && transaction.authorization.digest === owner.digest && transaction.targetBranch === item.targetBranch &&
              transaction.pushed === false && git(item.sourceRoot, ["rev-parse", `${commit}^{tree}`]) === transaction.tree,
              "Completed planning dependency lacks its sealed integration transaction");
            refresh.integratedTasks.push(owner.key);
            parent = commit!;
          }
          if (!refresh.reason && parent !== target) refresh.reason = "Target integration history is incomplete";
        }
      }
    } else if (relevant.length) refresh.reason = "Relevant code or execution configuration changed after planning; create and approve a revised contract";
    atomicJson(join(this.evidence, "planning-baseline.json"), { planningHead: item.planningHead, executionHead: target, changedPaths: changed,
      relevantChanges: relevant, refresh, authorizationDigest: item.digest, checkedAt: now() });
    if (refresh.reason) {
      this.setState("BASELINE_REVIEW", refresh.reason);
      return false;
    }
    invariant(git(item.sourceRoot, ["symbolic-ref", "--short", "HEAD"]) === item.targetBranch, "Source root must be on the approved local target branch");
    const taskBranch = `automation/${item.taskId.toLowerCase()}-v${item.version}`;
    const branchCheck = spawnSync("git", ["-C", item.sourceRoot, "show-ref", "--verify", "--quiet", `refs/heads/${taskBranch}`]);
    invariant(branchCheck.status === 1, "Task branch already exists or cannot be inspected");
    let taskRoot = item.sourceRoot;
    let base = "";
    if (item.workspaceStrategy === "isolatedWorktree") {
      base = helper(item.sourceRoot, "automation_worktree_base", [], this.run.id);
      mkdirSync(base, { recursive: true });
      base = realpathSync(base);
      taskRoot = join(base, `${item.taskId.toLowerCase()}-v${item.version}`);
      invariant(!existsSync(taskRoot), "Task worktree already exists");
    }
    if (!this.startupReady(item)) return false;
    this.lease(item, item.sourceRoot);
    const allowlist = JSON.parse(helper(item.sourceRoot, "automation_worktree_allowlist_file_json_at", [item.sourceRoot], this.run.id)) as string[];
    const workspace: Workspace = { taskId: item.taskId, sourceRoot: item.sourceRoot, originalBranch: item.targetBranch,
      baselineHead: target, workspaceStrategy: item.workspaceStrategy, taskRoot, taskBranch,
      repositoryLeaseRequired: true, queueKey: item.key, commitPolicy: item.commitPolicy,
      worktreeBase: base, worktreeAllowlist: allowlist, planningArtifactsCommitPolicy: "withProductChanges",
      codingCycle: 0, reviewCycles: 0, createdAt: now(), executionRunId: this.run.id };
    // Write ownership before mutating Git; partial preparation remains occupied.
    atomicJson(this.workspacePath, workspace);
    this.queue.storage.transaction(document => { document.items.find(candidate => candidate.key === item.key)!.taskRoot = taskRoot; });
    atomicJson(join(this.evidence, "origin.json"), { taskId: item.taskId, sourceRoot: item.sourceRoot,
      originalBranch: item.targetBranch, originalHeadBeforeContract: item.planningHead, baselineHead: target,
      contractPath: `automation/tasks/${item.taskId}.json`, planPath: item.contract.planPath,
      contractSha256: item.contractSha256, planSha256: item.planSha256,
      planningArtifactsCommitPolicy: "withProductChanges", contractCommit: null, approvedAt: item.approvedAt,
      queueKey: item.key, authorizationDigest: item.digest, commitPolicy: item.commitPolicy, pushed: false });
    atomicJson(join(this.evidence, "contract-authorization.json"), item.authorization);
    this.setState("PREPARING", "Preparing only this contract's sealed artifacts");
    const releaseGit = fileLock(join(this.queue.storage.runtime, "locks/git.lock"));
    try {
      if (item.workspaceStrategy === "inPlaceExclusive") git(item.sourceRoot, ["switch", "-c", taskBranch, target]);
      else {
        mkdirSync(base, { recursive: true });
        git(item.sourceRoot, ["worktree", "add", taskRoot, "-b", taskBranch, target]);
      }
    } finally { releaseGit(); }
    for (const [path, content] of [[String(item.contract.planPath), item.plan], [`automation/tasks/${item.taskId}.json`, item.contractText]] as const) {
      const destination = safePath(taskRoot, path);
      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, content, { flag: "wx", mode: 0o644 });
    }
    helper(taskRoot, "automation_assert_planning_artifacts_sealed", [item.taskId, taskRoot], this.run.id);
    if (item.revision) atomicJson(join(this.evidence, "revision-budget.json"), revisionBudget(item.revision, verifyRevisionSnapshot(this.queue.storage.runtime, item.revision)));
    this.setState("PENDING", "Approved queue contract prepared for Coder");
    return true;
  }
  private seal(): void {
    if (!existsSync(this.workspacePath)) return;
    const workspace = this.workspace();
    if (!existsSync(workspace.taskRoot)) return;
    invariant(git(workspace.taskRoot, ["symbolic-ref", "--short", "HEAD"]) === workspace.taskBranch, "Cannot seal a workspace on an unexpected branch");
    const diff = helper(workspace.taskRoot, "automation_worktree_diff_sha", [workspace.taskRoot], this.run.id);
    const patch = helper(workspace.taskRoot, "automation_worktree_patch_at", [workspace.taskRoot], this.run.id);
    atomicJson(join(this.evidence, "queue-seal.json"), { runId: this.run.id, queueKey: this.item().key, taskRoot: workspace.taskRoot,
      taskBranch: workspace.taskBranch, head: git(workspace.taskRoot, ["rev-parse", "HEAD"]), diffSha256: diff,
      patch, state: this.state(), sealedAt: now(), processGroup: process.pid });
    this.queue.storage.transaction(document => {
      const item = document.items.find(item => item.key === this.run.key)!;
      item.sealedDiff = diff;
      item.sealedRunId = this.run.id;
      item.candidateId = sha256(`${item.digest}:${workspace.baselineHead}:${diff}`);
    });
  }
  private restoreRevisionTests(): void {
    const item = this.item();
    if (!item.revision) return;
    const snapshot = verifyRevisionSnapshot(this.queue.storage.runtime, item.revision);
    const workspace = this.workspace();
    invariant(workspace.baselineHead === item.revision.baselineHead, "Revision execution baseline changed");
    const recordPath = join(this.evidence, "contract-revision.json");
    const record = {version: 1, parentKey: item.revision.parentKey, lineageVersion: item.revision.lineageVersion,
      parentContractSha256: item.revision.parentContractSha256, newContractSha256: item.contractSha256,
      parentCandidateId: item.revision.parentCandidateId, reason: item.revision.reason,
      authority: item.authorization, snapshotSha256: item.revision.snapshotSha256,
      executionDeadline: item.revision.executionDeadline, reusedEvidence: [],
      invalidatedEvidence: ["baseline-binding", "RED", "GREEN", "Review", "integration"], state: "PREPARED"};
    if (existsSync(recordPath)) {
      const previous = readJson<typeof record>(recordPath);
      invariant(previous.newContractSha256 === item.contractSha256 && previous.snapshotSha256 === record.snapshotSha256, "Revision transaction identity changed");
    } else atomicJson(recordPath, record);
    for (const test of snapshot.tests) {
      const destination = safePath(workspace.taskRoot, test.path), bytes = Buffer.from(test.content, "base64");
      if (existsSync(destination) && sha256(readFileSync(destination)) === test.sha256) continue;
      const base = git(workspace.taskRoot, ["ls-tree", "-z", workspace.baselineHead, "--", test.path]);
      if (base) invariant(existsSync(destination) && sha256(readFileSync(destination)) === sha256(gitBuffer(workspace.taskRoot, ["show", `${workspace.baselineHead}:${test.path}`])), "Revision would overwrite a changed test");
      else invariant(!existsSync(destination), "Revision would overwrite an unrelated new file");
      mkdirSync(dirname(destination), {recursive: true});
      writeFileSync(destination, bytes, {mode: test.mode});
    }
    const budget = revisionBudget(item.revision, snapshot);
    const budgetPath = join(this.evidence, "revision-budget.json");
    if (existsSync(budgetPath)) invariant(JSON.stringify(readJson(budgetPath)) === JSON.stringify(budget), "Revision budget changed");
    else atomicJson(budgetPath, budget);
    atomicJson(recordPath, {...record, state: "APPLIED"});
  }
  private async captureBaseline(): Promise<void> {
    const item = this.item();
    invariant(Number(item.contract.schemaVersion) >= 5, "Checkpoint recovery requires V5 approval");
    const workspace = this.workspace();
    invariant(git(workspace.taskRoot, ["symbolic-ref", "--short", "HEAD"]) === workspace.taskBranch &&
      git(workspace.taskRoot, ["rev-parse", "HEAD"]) === workspace.baselineHead &&
      git(item.sourceRoot, ["rev-parse", `refs/heads/${item.targetBranch}`]) === workspace.baselineHead,
      "Baseline branch or HEAD changed; approve a revised contract");
    if (this.run.kind !== "execute") {
      invariant(this.state() === "BLOCKED", "Baseline recovery requires a blocked task");
      invariant(item.baselineRecovery && item.sealedDiff === helper(workspace.taskRoot, "automation_worktree_diff_sha", [workspace.taskRoot], this.run.id),
        "Baseline recovery checkpoint is missing or the sealed candidate changed");
      this.lease(item, item.sourceRoot);
      this.setState("PENDING", "Approved V5 baseline recovery; retaining all previous attempts and budgets");
    }
    try {
      await this.runStageScript(workspace.taskRoot, "claim-task.sh", [item.taskId]);
    } finally {
      const ledger = join(this.evidence, "baseline-recovery.json");
      this.queue.storage.transaction(document => {
        invariant(document.active?.id === this.run.id, "Baseline capture lost its queue slot");
        const current = document.items.find(candidate => candidate.key === item.key)!;
        // Any rejected recovery must stop automatic scheduling; an old sidecar
        // may not authorize another retry after an input/ownership rejection.
        if (current.baselineRecovery) current.baselineRecovery.nextRunAt = null;
        if (!existsSync(ledger)) return;
        const record = readJson<{ startedAt: number; state: string; nextRunAt: number | null; waitingReason: string | null;
          attempts: Array<{ queueRunId: string; failure?: Record<string, unknown> }> }>(ledger);
        const last = record.attempts.at(-1);
        if (last?.queueRunId !== this.run.id) return;
        const policy = item.contract.recovery as { maxElapsedMs: number };
        current.baselineRecovery = { sha256: sha256(readFileSync(ledger)), deadline: record.startedAt + policy.maxElapsedMs,
          nextRunAt: record.state === "FAILED" ? record.nextRunAt : null, failure: last.failure ?? null, waitingReason: record.waitingReason };
      });
    }
  }
  private async integrate(recovery = false): Promise<void> {
    this.assertAdaptationFresh();
    this.assertOwner();
    invariant(this.item().request?.kind !== "abort", "Approved abort requested; stop before automatic local commit");
    const item = this.item();
    if (recovery && item.request?.verificationRecovery) invariant(
      JSON.stringify(this.queue.verificationRecovery(item)) === JSON.stringify(item.request.verificationRecovery),
      "Integration recovery candidate, target or ledger changed after request");
    if (recovery) recoverLock(join(this.queue.storage.runtime, "locks/git.lock"));
    const workspace = this.workspace();
    this.lease(item, item.sourceRoot);
    const transactionPath = join(this.evidence, "commit-transaction.json");
    let transaction: CommitTransaction;
    if (existsSync(transactionPath)) {
      invariant(recovery, "A commit transaction already exists; request recovery");
      transaction = readJson<CommitTransaction>(transactionPath);
      invariant(transaction.queueKey === item.key && transaction.authorization.digest === item.digest && transaction.pushed === false, "Commit recovery authorization does not match");
      invariant(transaction.taskId === item.taskId && transaction.targetBranch === item.targetBranch &&
        transaction.baselineHead === workspace.baselineHead && transaction.authorization.targetHead === workspace.baselineHead &&
        transaction.authorization.candidate === sha256(`${item.digest}:${workspace.baselineHead}:${transaction.sealedDiff}`), "Commit transaction candidate or baseline changed");
      invariant(transaction.authorization.source === (item.commitPolicy === "autoCommit" ? "contractAutoCommit" : "humanAcceptance"), "Commit transaction authorization source changed");
      invariant(["INTENT", "COMMITTED", "VERIFIED", "INTEGRATED", "COMPLETED"].includes(transaction.stage), "Invalid commit transaction stage");
    } else {
      invariant(!recovery, "No commit transaction is available to recover");
      invariant(this.state() === (item.commitPolicy === "autoCommit" ? "READY_TO_COMMIT" : "AWAITING_HUMAN"), "Candidate is not ready for authorized integration");
      invariant(item.commitPolicy !== "autoCommit" || item.workspaceStrategy === "inPlaceExclusive" || isolatedAutoIntegrationAuthorized(item),
        "Unsupported automatic commit workspace without explicit V8 approval");
      const head = git(workspace.taskRoot, ["rev-parse", "HEAD"]);
      invariant(head === workspace.baselineHead, "Task HEAD changed before commit");
      const target = git(item.sourceRoot, ["rev-parse", `refs/heads/${item.targetBranch}`]);
      invariant(target === workspace.baselineHead, "Target branch advanced; revalidate isolated candidates before fresh acceptance");
      if (item.workspaceStrategy === "isolatedWorktree") {
        invariant(git(item.sourceRoot, ["symbolic-ref", "--short", "HEAD"]) === item.targetBranch, "Source root no longer on target branch");
        helper(item.sourceRoot, "automation_worktree_is_clean", [item.sourceRoot], this.run.id);
      }
      helper(workspace.taskRoot, "automation_assert_planning_artifacts_sealed", [item.taskId, workspace.taskRoot], this.run.id);
      const diff = helper(workspace.taskRoot, "automation_worktree_diff_sha", [workspace.taskRoot], this.run.id);
      const ready = readJson<{diffSha256: string}>(join(this.evidence, "ready.json"));
      const review = readJson<{decision: string; diffSha256: string; verificationExitCode: number}>(join(this.evidence, "review.json"));
      invariant(diff === ready.diffSha256 && diff === review.diffSha256 && review.decision === "APPROVED" && review.verificationExitCode === 0, "Current candidate lacks matching independent review and quality evidence");
      const candidateId = sha256(`${item.digest}:${workspace.baselineHead}:${diff}`);
      if (item.commitPolicy === "humanApproval") invariant(item.request?.candidate === candidateId, "Human acceptance is stale for this candidate or baseline");
      await script(workspace.taskRoot, "acceptance-report.sh", [item.taskId], this.run.id);
      await script(workspace.taskRoot, "scope-gate.sh", [item.taskId], this.run.id);
      // Require the forced full-test evidence from both Coder and Reviewer.
      const verification = readJson<{fullTestsExecuted: boolean; diffSha256: string}>(join(this.evidence, "full-test-verification.json"));
      if ((item.contract.verification as {scope?: unknown} | undefined)?.scope) {
        const result = spawnSync(process.execPath, [join(workspace.taskRoot, "automation/verification/recovery.cjs"), "--check-impact", "review",
          join(workspace.taskRoot, "automation/tasks", `${item.taskId}.json`), join(workspace.taskRoot, "automation/config.json"), workspace.taskRoot, this.evidence],
          {cwd: workspace.taskRoot, encoding: "utf8", env: workerEnvironment(this.run.id)});
        invariant(result.status === 0, result.stderr || "Affected review evidence is absent or stale");
      } else invariant(verification.fullTestsExecuted && verification.diffSha256 === diff, "Full unit-test execution evidence is absent or stale");
      const paths = helper(workspace.taskRoot, "automation_changed_paths_at", [workspace.taskRoot], this.run.id).split("\n").filter(Boolean);
      invariant(paths.length >= 3, "Combined commit needs product changes and both planning artifacts");
      const index = join(this.evidence, `commit-index-${randomUUID()}`);
      const indexEnv = { ...workerEnvironment(this.run.id), GIT_INDEX_FILE: index };
      for (const args of [["read-tree", head], ["add", "--", ...paths]]) {
        const result = spawnSync("git", ["-C", workspace.taskRoot, ...args], { env: indexEnv, encoding: "utf8" });
        invariant(result.status === 0, result.stderr);
      }
      const treeResult = spawnSync("git", ["-C", workspace.taskRoot, "write-tree"], { env: indexEnv, encoding: "utf8" });
      invariant(treeResult.status === 0, treeResult.stderr);
      transaction = { id: randomUUID(), taskId: item.taskId, queueKey: item.key, stage: "INTENT", baselineHead: head, paths,
        tree: treeResult.stdout.trim(), sealedDiff: diff, commit: null, targetBranch: item.targetBranch,
        authorization: { source: item.commitPolicy === "autoCommit" ? "contractAutoCommit" : "humanAcceptance", digest: item.digest, candidate: candidateId, targetHead: target },
        ...(item.commitPolicy === "autoCommit" ? { approvalProof: item.authorization.proof } : { approvalProof: item.request?.proof }),
        pushed: false, createdAt: now() };
      this.assertOwner();
      atomicJson(transactionPath, transaction);
      atomicJson(join(this.evidence, item.commitPolicy === "autoCommit" ? "auto-commit-authorization.json" : "acceptance.json"), transaction.authorization);
    }
    this.setState("INTEGRATING", "Applying the sealed local commit transaction");
    if (transaction.stage === "INTENT") {
      const branchHead = git(item.sourceRoot, ["rev-parse", `refs/heads/${workspace.taskBranch}`]);
      if (branchHead !== transaction.baselineHead) {
        invariant(!transaction.commit || transaction.commit === branchHead, "Task reference differs from recorded commit");
        invariant(git(item.sourceRoot, ["rev-parse", `${branchHead}^{tree}`]) === transaction.tree && git(item.sourceRoot, ["rev-parse", `${branchHead}^`]) === transaction.baselineHead, "Existing task commit differs from recorded transaction intent");
        transaction.commit = branchHead;
      } else {
        invariant(git(workspace.taskRoot, ["symbolic-ref", "--short", "HEAD"]) === workspace.taskBranch, "Task branch changed before transaction commit");
        invariant(helper(workspace.taskRoot, "automation_worktree_diff_sha", [workspace.taskRoot], this.run.id) === transaction.sealedDiff, "Diff changed after commit intent");
        this.assertOwner();
        const title = helper(item.sourceRoot, "automation_commit_message_at", [item.sourceRoot, `Implement ${item.contract.title} (${item.taskId})`], this.run.id);
        // commit-tree has no hooks or remote side effects; persist its SHA before
        // updating the task reference. A crash can only leave an unreachable
        // object, never a second visible task commit.
        if (!transaction.commit) {
          transaction.commit = git(workspace.taskRoot, ["-c", "commit.gpgSign=false", "commit-tree", transaction.tree, "-p", transaction.baselineHead, "-m", title]);
          atomicJson(transactionPath, transaction);
        }
        this.assertOwner();
        git(workspace.taskRoot, ["update-ref", `refs/heads/${workspace.taskBranch}`, transaction.commit, transaction.baselineHead]);
      }
      invariant(transaction.commit, "Commit transaction has no candidate");
      // Align only committed index entries. Human-owned excluded staged entries
      // must survive handoff just like their working files and build outputs.
      const treeEntries = git(workspace.taskRoot, ["ls-tree", "-r", transaction.commit, "--", ...transaction.paths]);
      const entries = new Map(treeEntries.split("\n").filter(Boolean).map(line => {
        const [header, path] = line.split("\t");
        const [mode, , object] = header!.split(" ");
        return [path!, `${mode} ${object}\t${path}`];
      }));
      const indexInfo = transaction.paths.map(path => entries.get(path) ?? `0 ${"0".repeat(40)}\t${path}`).join("\n") + "\n";
      git(workspace.taskRoot, ["update-index", "--index-info"], indexInfo);
      helper(workspace.taskRoot, "automation_worktree_is_clean", [workspace.taskRoot], this.run.id);
      transaction.stage = "COMMITTED";
      atomicJson(transactionPath, transaction);
    }
    invariant(transaction.commit, "Missing transaction commit");
    invariant(git(item.sourceRoot, ["rev-parse", `${transaction.commit}^{tree}`]) === transaction.tree, "Candidate tree differs from transaction");
    invariant(git(item.sourceRoot, ["rev-parse", `${transaction.commit}^`]) === transaction.baselineHead, "Candidate parent differs from transaction");
    // These are derived records. Rewrite on recovery even if a crash occurred
    // after the durable COMMITTED stage but before its metadata was stored.
    atomicJson(this.workspacePath, { ...this.workspace(), productCommit: transaction.commit, candidateHead: transaction.commit });
    const origin = readJson<Record<string, unknown>>(join(this.evidence, "origin.json"));
    atomicJson(join(this.evidence, "origin.json"), { ...origin, contractCommit: transaction.commit, planningArtifactsCommittedWithProduct: true });
    if (transaction.stage === "COMMITTED") {
      invariant(git(workspace.taskRoot, ["rev-parse", "HEAD"]) === transaction.commit, "Candidate workspace HEAD changed");
      helper(workspace.taskRoot, "automation_worktree_is_clean", [workspace.taskRoot], this.run.id);
      this.assertAdaptationFresh();
      await script(workspace.taskRoot, "verify-integration.sh", [item.taskId, transaction.baselineHead, transaction.commit], this.run.id);
      this.assertAdaptationFresh();
      helper(workspace.taskRoot, "automation_worktree_is_clean", [workspace.taskRoot], this.run.id);
      transaction.stage = "VERIFIED";
      atomicJson(transactionPath, transaction);
    }
    if (transaction.stage === "VERIFIED") {
      const releaseGit = fileLock(join(this.queue.storage.runtime, "locks/git.lock"));
      try {
      this.assertOwner();
      const current = git(item.sourceRoot, ["rev-parse", `refs/heads/${item.targetBranch}`]);
      invariant(current === transaction.baselineHead || current === transaction.commit, "Target advanced during verification; transaction remains blocked");
      if (item.workspaceStrategy === "inPlaceExclusive") {
        helper(item.sourceRoot, "automation_worktree_is_clean", [item.sourceRoot], this.run.id);
        const branch = git(item.sourceRoot, ["symbolic-ref", "--short", "HEAD"]);
        invariant(branch === workspace.taskBranch || branch === item.targetBranch, "Source branch changed before integration");
        if (branch === workspace.taskBranch) git(item.sourceRoot, ["switch", item.targetBranch]);
      }
      invariant(git(item.sourceRoot, ["symbolic-ref", "--short", "HEAD"]) === item.targetBranch, "Source root no longer on target branch");
      helper(item.sourceRoot, "automation_worktree_is_clean", [item.sourceRoot], this.run.id);
      if (current !== transaction.commit) {
        this.assertAdaptationFresh();
        // --ff-only cannot synthesize an unverified merge. Disable hooks in this
        // deterministic integration path; authorization never includes them.
        git(item.sourceRoot, ["-c", "core.hooksPath=/dev/null", "merge", "--ff-only", transaction.commit]);
      }
      invariant(git(item.sourceRoot, ["rev-parse", "HEAD"]) === transaction.commit, "Local target did not reach verified candidate");
      transaction.stage = "INTEGRATED";
      atomicJson(transactionPath, transaction);
      } finally { releaseGit(); }
    }
    invariant(git(item.sourceRoot, ["symbolic-ref", "--short", "HEAD"]) === item.targetBranch &&
      git(item.sourceRoot, ["rev-parse", "HEAD"]) === transaction.commit, "Completed transaction target changed; preserve workspace for recovery");
    helper(item.sourceRoot, "automation_worktree_is_clean", [item.sourceRoot], this.run.id);
    if (transaction.stage === "INTEGRATED") {
      invariant(git(item.sourceRoot, ["rev-parse", `refs/heads/${item.targetBranch}`]) === transaction.commit, "Target moved before final handoff");
      helper(item.sourceRoot, "automation_worktree_is_clean", [item.sourceRoot], this.run.id);
      if (item.workspaceStrategy === "isolatedWorktree" && existsSync(workspace.taskRoot)) {
        helper(workspace.taskRoot, "automation_worktree_is_clean", [workspace.taskRoot], this.run.id);
        if (this.queue.config().autoCleanupWorktrees) git(item.sourceRoot, ["worktree", "remove", workspace.taskRoot]);
        else git(workspace.taskRoot, ["switch", "--detach", transaction.commit]);
      }
      const branch = spawnSync("git", ["-C", item.sourceRoot, "show-ref", "--verify", "--quiet", `refs/heads/${workspace.taskBranch}`]);
      if (branch.status === 0) git(item.sourceRoot, ["branch", "-d", "--", workspace.taskBranch]);
      else invariant(branch.status === 1, "Cannot inspect task branch cleanup");
      transaction.stage = "COMPLETED";
      atomicJson(transactionPath, transaction);
    }
    atomicJson(join(this.evidence, "integration.json"), { taskId: item.taskId, productCommit: transaction.commit,
      integratedHead: transaction.commit, originalBranch: item.targetBranch, authorizationSource: transaction.authorization.source,
      method: `${item.workspaceStrategy}-fast-forward`, verificationExitCode: 0, integratedAt: now(), pushed: false });
    this.queue.storage.transaction(document => { document.items.find(candidate => candidate.key === item.key)!.completedCommit = transaction.commit; });
    this.setState("COMPLETED", `${transaction.authorization.source}: local commit and integration complete; not pushed`);
    helper(item.sourceRoot, "automation_release_repository_lease", [item.taskId], this.run.id);
  }
  private async revalidate(): Promise<void> {
    const item = this.item();
    const workspace = this.workspace();
    invariant(item.workspaceStrategy === "isolatedWorktree" && item.commitPolicy === "humanApproval", "Revalidation requires isolated human-review mode");
    this.lease(item, item.sourceRoot);
    const target = git(item.sourceRoot, ["rev-parse", `refs/heads/${item.targetBranch}`]);
    if (target === workspace.baselineHead) return;
    invariant(helper(workspace.taskRoot, "automation_worktree_diff_sha", [workspace.taskRoot], this.run.id) === item.sealedDiff, "Sealed candidate changed before revalidation");
    invariant(git(workspace.taskRoot, ["rev-parse", "HEAD"]) === workspace.baselineHead, "Candidate has unrecorded commits");
    git(item.sourceRoot, ["merge-base", "--is-ancestor", workspace.baselineHead, target]);
    // A mixed reset/rebase could discard a waiting candidate. Git's three-way
    // checkout preserves the working diff, and fails on conflicts. Archive the
    // complete candidate first and keep the same task root for all verification.
    const archive = readJson<Record<string, unknown>>(join(this.evidence, "queue-seal.json"));
    const revalidationPath = join(this.evidence, `revalidation-${this.run.id}.json`);
    atomicJson(revalidationPath, { previous: workspace, seal: archive, target, state: "INTENT" });
    const changed = git(item.sourceRoot, ["diff", "--name-only", workspace.baselineHead, target, "--"]).split("\n").filter(Boolean);
    invariant(!changed.some(path => this.executionInputsChanged(path, item)), "Execution configuration changed; replan and approve a new contract");
    const paths = helper(workspace.taskRoot, "automation_changed_paths_at", [workspace.taskRoot], this.run.id).split("\n");
    invariant(!changed.some(path => paths.includes(path)), "Revalidation conflicts with the sealed candidate; preserve workspace for explicit recovery");
    invariant(git(workspace.taskRoot, ["diff", "--cached", "--name-only"]) === "", "Unstage the sealed candidate before revalidation; staged contents are preserved");
    // checkout --merge retains uncommitted task changes; no commit or acceptance
    // is fabricated. The existing branch is moved only after checkout succeeds.
    git(workspace.taskRoot, ["switch", "--detach", "--merge", target]);
    git(item.sourceRoot, ["update-ref", `refs/heads/${workspace.taskBranch}`, target, workspace.baselineHead]);
    git(workspace.taskRoot, ["switch", workspace.taskBranch]);
    atomicJson(this.workspacePath, { ...workspace, baselineHead: target, originalBaselineHead: workspace.originalBaselineHead ?? workspace.baselineHead, revalidationRunId: this.run.id, reviewCycles: workspace.reviewCycles + 1, repositoryLeaseRequired: true });
    helper(workspace.taskRoot, "automation_assert_planning_artifacts_sealed", [item.taskId, workspace.taskRoot], this.run.id);
    await this.runStageScript(workspace.taskRoot, "verify-task.sh", [item.taskId]);
    const readyPath = join(this.evidence, "ready.json");
    const ready = readJson<Record<string, unknown>>(readyPath);
    atomicJson(join(this.evidence, `ready-before-${this.run.id}.json`), ready);
    const diff = helper(workspace.taskRoot, "automation_worktree_diff_sha", [workspace.taskRoot], this.run.id);
    atomicJson(readyPath, { ...ready, diffSha256: diff, baselineHead: target, revalidatedAt: now() });
    this.setState("READY_FOR_REVIEW", "New baseline verified; a fresh independent Review and human acceptance are required");
    await this.runStageScript(item.sourceRoot, "orchestrate-task.sh", [item.taskId]);
    atomicJson(revalidationPath, { previous: workspace, target, state: "REVIEWED", completedAt: now() });
  }
  private async resumeVerification(): Promise<void> {
    const item = this.item(), approved = item.request?.verificationRecovery;
    invariant(approved, "Explicit candidate recovery approval is missing");
    const current = this.queue.verificationRecovery(item);
    invariant(JSON.stringify(current) === JSON.stringify(approved), "Recovery candidate, target or ledger changed after approval");
    const workspace = this.workspace();
    invariant(git(workspace.taskRoot, ["rev-parse", "HEAD"]) === workspace.baselineHead && approved.targetHead === workspace.baselineHead,
      "Recovery baseline changed; approve a revised task");
    invariant(helper(workspace.taskRoot, "automation_worktree_diff_sha", [workspace.taskRoot], this.run.id) === item.sealedDiff,
      "Recovery candidate changed after sealing");
    this.lease(item, item.sourceRoot);
    if (approved.phase === "red") {
      this.restoreRevisionTests();
      helper(workspace.taskRoot, "automation_assert_planning_artifacts_sealed", [item.taskId, workspace.taskRoot], this.run.id);
      this.queue.storage.transaction(document => {
        invariant(document.active?.id === this.run.id, "Pre-RED recovery lost ownership");
        const current = document.items.find(candidate => candidate.key === item.key)!;
        current.preRedResumptions ??= [];
        if (!current.preRedResumptions.some(record => record.runId === this.run.id)) current.preRedResumptions.push({runId: this.run.id, candidateId: approved.candidateId, ledgerSha256: approved.ledgerSha256, at: now()});
      });
      atomicJson(join(this.evidence, `pre-red-resumption-${this.run.id}.json`), {version: 1, ...approved, runId: this.run.id, executionDeadline: item.executionDeadline, state: "AUTHORIZED", at: now()});
    }
    this.setState(["green", "red"].includes(approved.phase) ? "CODING" : "REVIEWING", "Resuming the sealed candidate with original baseline, attempts and execution deadline retained");
    if (approved.phase === "green") await this.runStageScript(workspace.taskRoot, "quality-gate.sh", [item.taskId]);
    await this.runStageScript(item.sourceRoot, "orchestrate-task.sh", [item.taskId]);
    if (this.state() === "READY_TO_COMMIT" && this.item().request?.kind !== "abort") await this.integrate();
  }
  async execute(): Promise<void> {
    let error: string | null = null;
    try {
      this.assertOwner();
      const item = this.item();
      if (this.run.kind !== "abort") {
        this.assertAdaptationFresh();
        const stored = Number(item.contract.schemaVersion) >= 10 ? readStoredProjectProfile(gradleBuildRoot(this.queue.config(), item.sourceRoot)) : null;
        if (stored) process.env.AUTOMATION_APPROVED_PROFILE_ENV_JSON = JSON.stringify(Object.fromEntries(
          ["ANDROID_HOME", "ANDROID_SDK_ROOT", "GRADLE_OPTS", "GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0"].map(key =>
            [key, this.approvalEnvironment[key] ?? null])));
        // Validate source-only inputs inside the executor's durable failure path.
        // Ignored files remain in the source tree and are never copied wholesale.
        const references = workerEnvironmentReferences(item.sourceRoot,
          gradleBuildRoot(this.queue.config(), item.sourceRoot), process.env,
          stored?.profile.runtime?.tests.map(test => test.executable) ?? []);
        if (references.sdkDirectory) {
          process.env.ANDROID_HOME = references.sdkDirectory;
          process.env.ANDROID_SDK_ROOT = references.sdkDirectory;
        }
        process.env.ORCHESTRATOR_PROJECT_INPUT_FILES_JSON = JSON.stringify(references.privateFiles);
      }
      if (process.env.AUTOMATION_WORKER_TOKEN) {
        // This internal daemon setting must not alter the approved input binding.
        process.env.GRADLE_OPTS = `${process.env.GRADLE_OPTS ?? ""} -Dorg.gradle.daemon=false`.trim();
      }
      switch (this.run.kind) {
        case "execute":
          if (this.prepare()) {
            if (Number(item.contract.schemaVersion) >= 5) await this.captureBaseline();
            this.restoreRevisionTests();
            await this.runStageScript(item.sourceRoot, "orchestrate-task.sh", [item.taskId]);
            if (this.state() === "READY_TO_COMMIT" && this.item().request?.kind !== "abort") await this.integrate();
          } else {
            error = this.item().precondition ? readinessMessage(this.item().precondition!) : readJson<{refresh: {reason: string}}>(join(this.evidence, "planning-baseline.json")).refresh.reason;
          }
          break;
        case "retry-baseline":
          await this.captureBaseline();
          this.restoreRevisionTests();
          await this.runStageScript(item.sourceRoot, "orchestrate-task.sh", [item.taskId]);
          if (this.state() === "READY_TO_COMMIT" && this.item().request?.kind !== "abort") await this.integrate();
          break;
        case "integrate": await this.integrate(); break;
        case "recover": await this.integrate(true); break;
        case "revalidate": await this.revalidate(); break;
        case "resume":
        case "resume-review":
        case "abort": {
          if (this.run.kind === "resume" && item.request?.verificationRecovery) {
            await this.resumeVerification();
            break;
          }
          if (this.run.kind === "resume" && Number(item.contract.schemaVersion) >= 5) {
            await this.captureBaseline();
            await this.runStageScript(item.sourceRoot, "orchestrate-task.sh", [item.taskId]);
            if (this.state() === "READY_TO_COMMIT" && this.item().request?.kind !== "abort") await this.integrate();
            break;
          }
          this.lease(item, item.sourceRoot);
          const scriptName = this.run.kind === "resume" ? "resume-task.sh" : this.run.kind === "resume-review" ? "resume-review.sh" : "abort-task.sh";
          // request() verifies and persists the approval before reservation.
          // Reviewer recovery's shell protocol takes only the task ID.
          const args = this.run.kind === "resume-review" ? [item.taskId] : [item.taskId, item.request?.approval ?? ""];
          await this.runStageScript(item.sourceRoot, scriptName, args);
          if (this.state() === "READY_TO_COMMIT" && this.item().request?.kind !== "abort") await this.integrate();
          break;
        }
      }
    } catch (failure) {
      error = failure instanceof Error ? failure.message : String(failure);
      const inventoryStatus = join(this.evidence, "inventory-status.json");
      try {
        const detail = existsSync(inventoryStatus) ? readJson<{valid: boolean; queueRunId?: string; phase: string; reasonCode: string; message: string; nextAction: string;
          issues?: Array<{id?: string; taskPath?: string; className?: string; name?: string; problem?: string}>}>(inventoryStatus)
        : null;
        if (detail?.valid === false && detail.queueRunId === this.run.id) {
          const cases = (detail.issues ?? []).map(item => item.id ?? [item.taskPath, item.className, item.name, item.problem].filter(Boolean).join(" / ")).join(", ");
          error = `${detail.phase}: ${detail.reasonCode}: ${detail.message}${cases ? `; cases: ${cases}` : ""}. ${detail.nextAction}`;
        }
      } catch { /* A damaged status sidecar must not mask this execution's failure or interrupt cleanup. */ }
      if (Number(this.item().contract.schemaVersion) >= 7) {
        for (const phase of ["red", "green", "review", "verification-green", "verification-review", "verification-integration"]) {
          try {
            const file = join(this.evidence, "stage-recovery", `${phase}.json`);
            if (!existsSync(file)) continue;
            const record = readJson<{state: string; waitingReason?: string; lastFailure?: {category: string; reasonCode: string};
              attempts: Array<{queueRunId: string}>}>(file);
            if (["BLOCKED", "EXHAUSTED", "FAILED"].includes(record.state) && record.attempts.at(-1)?.queueRunId === this.run.id)
              error += `; ${phase} ${record.state}: ${record.waitingReason ?? record.lastFailure?.reasonCode ?? "inspect stage recovery evidence"}`;
          } catch { /* Preserve the original error when recovery evidence is unreadable. */ }
        }
      }
      const state = this.state();
      if (this.run.kind === "revalidate" || !["BLOCKED", "TEST_FAILED", "NEEDS_HUMAN", "BASELINE_REVIEW", "AWAITING_HUMAN"].includes(state))
        this.setState(state === "INTEGRATING" || (this.run.kind === "recover" && state === "INTEGRATION_BLOCKED") ? "INTEGRATION_BLOCKED" : "BLOCKED", error);
      const recovery = this.item().baselineRecovery;
      if (recovery?.failure) error += `; baseline ${String(recovery.failure.category)}/${String(recovery.failure.reasonCode)}; ${recovery.nextRunAt === null ? recovery.waitingReason ?? "explicit recovery required" : `retry scheduled for ${new Date(recovery.nextRunAt).toISOString()}`}`;
    } finally {
      if (!error && ["BLOCKED", "TEST_FAILED", "NEEDS_HUMAN", "INTEGRATION_BLOCKED"].includes(this.state())) {
        const statePath = join(this.queue.storage.runtime, "state", `${this.item().taskId}.json`);
        const note = existsSync(statePath) ? readJson<{note?: string}>(statePath).note : null;
        error = this.item().request?.kind === "abort" ? "Approved abort requested; preserve the candidate" :
          note?.trim() || `${this.state()}: execution stopped without diagnostic output; inspect retained task evidence`;
      }
      if (!["COMPLETED", "ABORTED", "BASELINE_REVIEW", "WAITING_PRECONDITION"].includes(this.state())) {
        try { this.seal(); } catch (failure) { error = `${error ?? ""} Unable to seal workspace: ${String(failure)}`; }
      }
      this.queue.storage.transaction(document => {
        invariant(document.active?.id === this.run.id, "Cannot finish an execution owned by another process");
        document.active.outcome = { state: this.state(), error };
        const agentRuns = join(this.evidence, "agent-runs.jsonl");
        if (existsSync(agentRuns)) {
          const failed = readFileSync(agentRuns, "utf8").trim().split("\n").filter(Boolean).slice(this.previousAgentRuns)
            .map(line => JSON.parse(line) as { role: string; exitCode: number }).find(result => result.exitCode !== 0);
          // An agent's exit code cannot establish a shared-resource fault.
          // Preserve its evidence on this run; normal CHANGES_REQUESTED also
          // exits nonzero and can subsequently recover within the same run.
          if (failed && ["BLOCKED", "TEST_FAILED", "NEEDS_HUMAN", "INTEGRATION_BLOCKED"].includes(this.state())) {
            document.active.outcome.error = `${error ? `${error}; ` : ""}OpenCode ${failed.role} exited with ${failed.exitCode}; inspect this task's agent evidence`;
          }
        }
      });
    }
  }
}
