import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync,
  realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { detectAndroidProject } from "../installer/android-project.js";
import { atomicJson, fileLock, git, invariant, readJson, safePath } from "../queue/storage.js";
import { readStoredProjectProfile } from "./profile-store.js";
import { projectIdentity } from "./fingerprint.js";
import { validateProjectVerificationPolicy, type ProjectVerificationPolicy } from "./policy.js";

const digest = (value: string | Buffer): string => createHash("sha256").update(value).digest("hex");
const sha = (value: string | null): boolean => value === null || /^[a-f0-9]{64}$/.test(value);
const policyRelativePath = "automation/project-verification-policy.json";
const automationRelativePath = "automation/project-policy-automation.json";
const terminal = new Set(["COMPLETED", "ABORTED", "CANCELLED", "SUPERSEDED"]);
const historyPath = (runtime: string, sha256: string): string =>
  safePath(runtime, `project-policy-history/${sha256}.json`);

export interface ProjectPolicyPreview {
  authority: "none";
  status: "unchanged" | "withinExistingScope" | "requiresReview";
  projectIdentity: string;
  currentSha256: string | null;
  candidateSha256: string;
  differences: Array<{ code: string; values: string[] }>;
}

function context(directory: string): { root: string; identity: string; policyPath: string; runtime: string } {
  const detection = detectAndroidProject(directory);
  invariant(detection.gitRoot && detection.projectRoot && (detection.isAndroidProject ||
    readStoredProjectProfile(directory)?.profile.capabilities?.modules.some(module => module.type !== "jvm-library")),
    "Project verification policy requires a Git-contained Android build root");
  const root = realpathSync(detection.gitRoot);
  const identity = projectIdentity(root, detection.projectRoot);
  const policyPath = safePath(root, policyRelativePath);
  const common = realpathSync(resolve(root, git(root, ["rev-parse", "--git-common-dir"])));
  const runtime = join(common, "automation-runtime");
  if (existsSync(runtime)) invariant(lstatSync(runtime).isDirectory() && !lstatSync(runtime).isSymbolicLink(),
    "Unsafe project policy runtime directory");
  return { root, identity, policyPath, runtime };
}

function currentPolicy(path: string, identity: string): { value: ProjectVerificationPolicy; bytes: Buffer } | null {
  if (!existsSync(path)) return null;
  invariant(lstatSync(path).isFile(), "Project verification policy must be a regular file");
  const bytes = readFileSync(path);
  invariant(bytes.length <= 256 * 1024, "Project verification policy is too large");
  const value = validateProjectVerificationPolicy(JSON.parse(bytes.toString("utf8")) as ProjectVerificationPolicy);
  invariant(value.projectIdentity === identity, "Existing project verification policy belongs to another project");
  return { value, bytes };
}

function candidatePolicy(value: unknown, identity: string): ProjectVerificationPolicy {
  const candidate = validateProjectVerificationPolicy(value as ProjectVerificationPolicy);
  invariant(candidate.projectIdentity === identity, "Candidate project verification policy belongs to another project");
  return candidate;
}

function preview(current: ReturnType<typeof currentPolicy>, candidate: ProjectVerificationPolicy): ProjectPolicyPreview {
  const candidateSha256 = digest(JSON.stringify(candidate));
  const differences: ProjectPolicyPreview["differences"] = [];
  if (!current) differences.push({ code: "NEW_POLICY", values: [] });
  else {
    if (candidate.buildMode !== current.value.buildMode)
      differences.push({ code: "BUILD_MODE_CHANGED", values: [current.value.buildMode, candidate.buildMode] });
    for (const [name, code] of [["allowedTaskPaths", "TASKS_ADDED"],
      ["allowedEnvironmentKeys", "ENVIRONMENT_KEYS_ADDED"], ["enabledKinds", "KINDS_ADDED"]] as const) {
      const existing = new Set<string>(current.value[name]);
      const added = candidate[name].filter(item => !existing.has(item));
      if (added.length) differences.push({ code, values: added.sort() });
    }
  }
  return { authority: "none", status: current && digest(JSON.stringify(current.value)) === candidateSha256 ? "unchanged" :
    differences.length ? "requiresReview" : "withinExistingScope", projectIdentity: candidate.projectIdentity,
    currentSha256: current ? digest(current.bytes) : null, candidateSha256, differences };
}

/** Read-only scope comparison. The output never authorizes execution or a policy write. */
export function previewProjectPolicy(directory: string, value: unknown): ProjectPolicyPreview {
  const project = context(directory);
  return preview(currentPolicy(project.policyPath, project.identity), candidatePolicy(value, project.identity));
}

function assertQueueIdle(runtime: string): void {
  const queue = safePath(runtime, "inbox/queue.json");
  if (!existsSync(queue)) return;
  const document = readJson<{active?: unknown; items?: Array<{state?: unknown}>}>(queue);
  invariant(document.active === null && Array.isArray(document.items) &&
    document.items.every(item => typeof item.state === "string" && terminal.has(item.state)),
  "Project policy cannot change while queue work or sealed tasks remain active");
}

function archive(path: string, bytes: Buffer): void {
  if (existsSync(path)) {
    invariant(lstatSync(path).isFile() && !lstatSync(path).isSymbolicLink(), "Unsafe policy history file");
    invariant(readFileSync(path).equals(bytes), "Policy history digest collision or drift");
    return;
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const pending = `${path}.${randomUUID()}.tmp`;
  const descriptor = openSync(pending, "wx", 0o600);
  try { writeFileSync(descriptor, bytes); fsyncSync(descriptor); }
  finally { closeSync(descriptor); }
  try { renameSync(pending, path); }
  catch (error) { unlinkSync(pending); throw error; }
  const directory = openSync(dirname(path), "r");
  try { fsyncSync(directory); } finally { closeSync(directory); }
}

/** Explicit compare-and-swap policy application; queue lock prevents a new active run during the write. */
export function applyProjectPolicy(directory: string, value: unknown, expectedCurrentSha256: string | null,
  expectedCandidateSha256: string): ProjectPolicyPreview {
  invariant(sha(expectedCurrentSha256) && /^[a-f0-9]{64}$/.test(expectedCandidateSha256),
    "Expected policy digests must come from a reviewed preview");
  const project = context(directory);
  const release = fileLock(safePath(project.runtime, "locks/queue.transaction.lock"));
  try {
    assertQueueIdle(project.runtime);
    const current = currentPolicy(project.policyPath, project.identity);
    const candidate = candidatePolicy(value, project.identity);
    const result = preview(current, candidate);
    invariant(result.currentSha256 === expectedCurrentSha256 && result.candidateSha256 === expectedCandidateSha256,
      "Project policy changed after preview; review a fresh difference");
    if (result.status === "unchanged") return result;
    if (current) archive(historyPath(project.runtime, result.currentSha256!), current.bytes);
    atomicJson(project.policyPath, candidate, 0o644);
    return result;
  } finally { release(); }
}

/** Opt-in automatic narrowing. It never creates a policy or adds authority. */
export function applyProjectPolicyWithinScope(directory: string, value: unknown): ProjectPolicyPreview {
  const project = context(directory);
  const configurationPath = safePath(project.root, automationRelativePath);
  const release = fileLock(safePath(project.runtime, "locks/queue.transaction.lock"));
  try {
  assertQueueIdle(project.runtime);
  invariant(existsSync(configurationPath) && lstatSync(configurationPath).isFile() &&
    lstatSync(configurationPath).size <= 4096, "Automatic policy application requires a bounded regular project configuration");
  const configuration: unknown = JSON.parse(readFileSync(configurationPath, "utf8"));
  invariant(configuration !== null && typeof configuration === "object" && !Array.isArray(configuration) &&
    Object.keys(configuration).length === 2 && (configuration as Record<string, unknown>).version === 1 &&
    (configuration as Record<string, unknown>).enabled === true,
  "Automatic policy application must be explicitly enabled by the project");
    const current = currentPolicy(project.policyPath, project.identity);
    invariant(current !== null, "Automatic policy application cannot create the first policy");
    const candidate = candidatePolicy(value, project.identity);
    const result = preview(current, candidate);
    invariant(result.status !== "requiresReview", "Policy expansion or build-mode change requires explicit review");
    if (result.status === "unchanged") return result;
    archive(historyPath(project.runtime, result.currentSha256!), current.bytes);
    atomicJson(project.policyPath, candidate, 0o644);
    return result;
  } finally { release(); }
}

/** Restore a preserved policy version, or remove the first policy. Both require an idle queue and current digest. */
export function rollbackProjectPolicy(directory: string, previousSha256: string | null,
  expectedCurrentSha256: string): { status: "rolledBack"; previousSha256: string | null; currentSha256: string } {
  invariant(sha(previousSha256) && /^[a-f0-9]{64}$/.test(expectedCurrentSha256),
    "Rollback requires a reviewed previous version and current policy digest");
  const project = context(directory);
  const release = fileLock(safePath(project.runtime, "locks/queue.transaction.lock"));
  try {
    assertQueueIdle(project.runtime);
    const current = currentPolicy(project.policyPath, project.identity);
    invariant(current && digest(current.bytes) === expectedCurrentSha256,
      "Project policy changed after rollback preview");
    let previous: ProjectVerificationPolicy | null = null;
    if (previousSha256 !== null) {
      const history = historyPath(project.runtime, previousSha256);
      invariant(existsSync(history) && lstatSync(history).isFile(), "Requested policy history is unavailable");
      const bytes = readFileSync(history);
      invariant(digest(bytes) === previousSha256, "Requested policy history digest changed");
      previous = candidatePolicy(JSON.parse(bytes.toString("utf8")), project.identity);
    }
    archive(historyPath(project.runtime, expectedCurrentSha256), current.bytes);
    if (previous) atomicJson(project.policyPath, previous, 0o644);
    else {
      unlinkSync(project.policyPath);
      const directory = openSync(dirname(project.policyPath), "r");
      try { fsyncSync(directory); } finally { closeSync(directory); }
    }
    return { status: "rolledBack", previousSha256, currentSha256: expectedCurrentSha256 };
  } finally { release(); }
}
