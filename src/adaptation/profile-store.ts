import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync,
  renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { detectAndroidProject } from "../installer/android-project.js";
import { atomicJson, fileLock, git, invariant, readJson, safePath } from "../queue/storage.js";
import { inspectProjectProfile } from "./index.js";
import { projectIdentity } from "./fingerprint.js";
import { validateProjectProfile } from "./schema.js";
import type { ProjectProfile, ProjectProfileOptions } from "./types.js";

const sha256 = (value: string | Buffer): string => createHash("sha256").update(value).digest("hex");
const terminal = new Set(["COMPLETED", "ABORTED", "CANCELLED", "SUPERSEDED"]);
const maximumProfileBytes = 16 * 1024 * 1024;

interface ProfileContext {
  root: string;
  buildRoot: string;
  identity: string;
  runtime: string;
  currentPath: string;
  historyDirectory: string;
}

export interface ProjectProfileRefreshPreview {
  authority: "none";
  status: "new" | "unchanged" | "changed";
  projectIdentity: string;
  currentSha256: string | null;
  candidateSha256: string;
  differences: Array<{ code: string; previous: string | null; current: string }>;
  profile: ProjectProfile;
}

function context(directory: string): ProfileContext {
  const detected = detectAndroidProject(directory);
  invariant(detected.gitRoot && detected.projectRoot && detected.isAndroidProject,
    "Profile refresh requires a Git-contained Android build root");
  const root = realpathSync(detected.gitRoot);
  const buildRoot = realpathSync(detected.projectRoot);
  const identity = projectIdentity(root, buildRoot);
  const common = realpathSync(resolve(root, git(root, ["rev-parse", "--git-common-dir"])));
  const runtime = safePath(common, "automation-runtime");
  const key = sha256(`${root}\0${buildRoot}`);
  return {
    root, buildRoot, identity, runtime,
    currentPath: safePath(runtime, `project-profiles/${key}.json`),
    historyDirectory: safePath(runtime, `project-profile-history/${key}`),
  };
}

function matchesProject(profile: ProjectProfile, project: ProfileContext): boolean {
  return profile.project.identity === project.identity && profile.project.gitRoot !== null &&
    profile.project.buildRoot !== null && realpathSync(profile.project.gitRoot) === project.root &&
    realpathSync(profile.project.buildRoot) === project.buildRoot;
}

function readCurrent(project: ProfileContext): { profile: ProjectProfile; bytes: Buffer } | null {
  if (!existsSync(project.currentPath)) return null;
  const stat = lstatSync(project.currentPath);
  invariant(stat.isFile() && !stat.isSymbolicLink() && stat.size <= maximumProfileBytes,
    "Current project profile is not a bounded regular file");
  const bytes = readFileSync(project.currentPath);
  const profile = validateProjectProfile(JSON.parse(bytes.toString("utf8")));
  invariant(matchesProject(profile, project), "Stored project profile belongs to another build root");
  return { profile, bytes };
}

function assertIdle(project: ProfileContext): void {
  const queue = safePath(project.runtime, "inbox/queue.json");
  if (!existsSync(queue)) return;
  const document = readJson<{ active?: unknown; items?: Array<{ state?: unknown }> }>(queue);
  invariant(document.active === null && Array.isArray(document.items) &&
    document.items.every(item => typeof item.state === "string" && terminal.has(item.state)),
  "Project profile cannot change while queue work or sealed tasks remain active");
}

function stableDigest(profile: ProjectProfile): string {
  const { generatedAt: _generatedAt, cache: _cache, ...stable } = profile;
  const { probeSideEffects: _probeSideEffects, ...execution } = stable.execution;
  return sha256(JSON.stringify({ ...stable, execution }));
}

function preview(project: ProfileContext, candidate: ProjectProfile,
  current: ReturnType<typeof readCurrent>): ProjectProfileRefreshPreview {
  invariant(matchesProject(candidate, project), "Refreshed profile belongs to another build root");
  const differences: ProjectProfileRefreshPreview["differences"] = [];
  const values: Array<[string, string | null, string]> = [
    ["INPUTS", current?.profile.inputsSha256 ?? null, candidate.inputsSha256],
    ["STATUS", current?.profile.status ?? null, candidate.status],
    ["EVIDENCE_LEVEL", current?.profile.evidenceLevel ?? null, candidate.evidenceLevel],
    ["CAPABILITIES", current ? current.profile.capabilities ? sha256(JSON.stringify(current.profile.capabilities)) : "absent" : null,
      candidate.capabilities ? sha256(JSON.stringify(candidate.capabilities)) : "absent"],
    ["ADAPTERS", current ? sha256(JSON.stringify(current.profile.adapters)) : null,
      sha256(JSON.stringify(candidate.adapters))],
  ];
  for (const [code, previous, value] of values) {
    if (previous !== value) differences.push({ code, previous, current: value });
  }
  return {
    authority: "none",
    status: current === null ? "new" : stableDigest(current.profile) === stableDigest(candidate) ? "unchanged" : "changed",
    projectIdentity: project.identity,
    currentSha256: current ? sha256(current.bytes) : null,
    candidateSha256: stableDigest(candidate),
    differences,
    profile: candidate,
  };
}

function inspect(options: ProjectProfileOptions): { project: ProfileContext; candidate: ProjectProfile } {
  const project = context(options.targetDirectory);
  const candidate = inspectProjectProfile(options);
  return { project, candidate };
}

/** Reprobe the project and show the exact evidence change without writing a profile. */
export function previewProjectProfileRefresh(options: ProjectProfileOptions): ProjectProfileRefreshPreview {
  const { project, candidate } = inspect(options);
  return preview(project, candidate, readCurrent(project));
}

function archive(path: string, bytes: Buffer): void {
  if (existsSync(path)) {
    invariant(lstatSync(path).isFile() && !lstatSync(path).isSymbolicLink() && readFileSync(path).equals(bytes),
      "Stored profile history is unsafe or changed");
    return;
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  const descriptor = openSync(temporary, "wx", 0o600);
  try { writeFileSync(descriptor, bytes); fsyncSync(descriptor); }
  finally { closeSync(descriptor); }
  try { renameSync(temporary, path); }
  catch (error) { unlinkSync(temporary); throw error; }
  const directory = openSync(dirname(path), "r");
  try { fsyncSync(directory); } finally { closeSync(directory); }
}

/** Refresh only diagnostic evidence, under the queue transaction lock. */
export function refreshProjectProfile(options: ProjectProfileOptions): ProjectProfileRefreshPreview {
  const { project, candidate } = inspect(options);
  const release = fileLock(safePath(project.runtime, "locks/queue.transaction.lock"));
  try {
    assertIdle(project);
    const current = readCurrent(project);
    const result = preview(project, candidate, current);
    if (result.status === "unchanged") return result;
    if (current) archive(safePath(project.historyDirectory, `${sha256(current.bytes)}.json`), current.bytes);
    const serialized = JSON.stringify(candidate);
    invariant(Buffer.byteLength(serialized) <= maximumProfileBytes, "Refreshed project profile is too large");
    atomicJson(project.currentPath, candidate, 0o600);
    return result;
  } finally { release(); }
}

export function readStoredProjectProfile(directory: string): { sha256: string; profile: ProjectProfile } | null {
  const current = readCurrent(context(directory));
  return current ? { sha256: sha256(current.bytes), profile: current.profile } : null;
}

/** Rollback restores archived diagnostic evidence; callers must still check input freshness before reuse. */
export function rollbackProjectProfile(directory: string, previousSha256: string | null,
  expectedCurrentSha256: string): { status: "rolledBack"; previousSha256: string | null; currentSha256: string } {
  invariant((previousSha256 === null || /^[a-f0-9]{64}$/.test(previousSha256)) &&
    /^[a-f0-9]{64}$/.test(expectedCurrentSha256), "Profile rollback requires exact SHA-256 digests");
  const project = context(directory);
  const release = fileLock(safePath(project.runtime, "locks/queue.transaction.lock"));
  try {
    assertIdle(project);
    const current = readCurrent(project);
    invariant(current && sha256(current.bytes) === expectedCurrentSha256,
      "Current project profile changed after rollback selection");
    let previous: ProjectProfile | null = null;
    if (previousSha256 !== null) {
      const path = safePath(project.historyDirectory, `${previousSha256}.json`);
      invariant(existsSync(path) && lstatSync(path).isFile(), "Requested profile history is unavailable");
      const bytes = readFileSync(path);
      invariant(bytes.length <= maximumProfileBytes && sha256(bytes) === previousSha256,
        "Requested project profile history digest changed");
      previous = validateProjectProfile(JSON.parse(bytes.toString("utf8")));
      invariant(matchesProject(previous, project), "Profile history belongs to another build root");
    }
    archive(safePath(project.historyDirectory, `${expectedCurrentSha256}.json`), current.bytes);
    if (previous) atomicJson(project.currentPath, previous, 0o600);
    else {
      unlinkSync(project.currentPath);
      const descriptor = openSync(dirname(project.currentPath), "r");
      try { fsyncSync(descriptor); } finally { closeSync(descriptor); }
    }
    return { status: "rolledBack", previousSha256, currentSha256: expectedCurrentSha256 };
  } finally { release(); }
}
