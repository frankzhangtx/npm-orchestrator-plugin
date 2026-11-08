import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  closeSync, existsSync, fchmodSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync,
  readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export function invariant(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

export function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

export function git(root: string, args: readonly string[], input?: string): string {
  const result = spawnSync("git", ["-c", "core.hooksPath=/dev/null", "-C", root, ...args], {
    encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
    ...(input === undefined ? {} : { input }),
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  invariant(result.status === 0, result.error?.message || result.stderr?.trim() || `Git ${args[0]} failed: exit=${result.status} signal=${result.signal}; no diagnostic output`);
  return result.stdout.trimEnd();
}

/** Read exact Git output bytes for snapshot content and NUL-delimited paths. */
export function gitBuffer(root: string, args: readonly string[]): Buffer {
  const result = spawnSync("git", ["-c", "core.hooksPath=/dev/null", "-C", root, ...args], {
    encoding: null, maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  invariant(result.status === 0, result.error?.message || result.stderr?.toString("utf8").trim() || `Git ${args[0]} failed: exit=${result.status} signal=${result.signal}; no diagnostic output`);
  return result.stdout;
}

export function safePath(root: string, path: string): string {
  invariant(path.length > 0 && !path.includes("\0") && !isAbsolute(path), "Expected a repository-relative path");
  invariant(!path.split(/[\\/]/).some(part => part === ".." || part === ".git"), "Unsafe repository path");
  const target = resolve(root, path);
  invariant(target.startsWith(`${resolve(root)}${sep}`), "Path escapes the repository");
  for (let cursor = target; cursor !== resolve(root); cursor = dirname(cursor)) {
    // A queue lock may be released between checking a path and inspecting it.
    // Missing components are safe here; an existing symlink is not.
    let stat;
    try { stat = lstatSync(cursor); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    invariant(!stat.isSymbolicLink(), `Symbolic link is not allowed: ${cursor}`);
  }
  return target;
}

export function readJson<T>(path: string): T {
  invariant(!lstatSync(path).isSymbolicLink(), `Refusing symbolic-link runtime file: ${path}`);
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

/** Replace a complete document; flush both bytes and its directory entry. */
export function atomicJson(path: string, value: unknown, mode = 0o600): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  if (existsSync(path)) invariant(!lstatSync(path).isSymbolicLink(), `Refusing symbolic link: ${path}`);
  const temporary = `${path}.${randomUUID()}.tmp`;
  const descriptor = openSync(temporary, "wx", 0o600);
  try {
    writeFileSync(descriptor, `${JSON.stringify(value, null, 2)}\n`);
    fchmodSync(descriptor, mode);
    fsyncSync(descriptor);
  } finally { closeSync(descriptor); }
  renameSync(temporary, path);
  const directory = openSync(dirname(path), "r");
  try { fsyncSync(directory); } finally { closeSync(directory); }
}

export interface ProcessIdentity { pid: number; started: string }

export function processIdentity(pid: number): ProcessIdentity | null {
  invariant(Number.isInteger(pid) && pid > 0, "Invalid process ID");
  const result = spawnSync("ps", ["-p", String(pid), "-o", "lstart=", "-o", "stat="], { encoding: "utf8", env: { ...process.env, LC_ALL: "C", LANG: "C" } });
  invariant(!result.error, `Cannot inspect process ownership: ${result.error?.message}`);
  if (result.status === 1 && !result.stdout.trim()) return null;
  invariant(result.status === 0 && result.stdout.trim(), "Cannot prove process ownership; recovery required");
  const parts = result.stdout.trim().split(/\s+/);
  if (parts.at(-1)?.startsWith("Z")) return null;
  return { pid, started: parts.slice(0, -1).join(" ") };
}

export function isAlive(owner: ProcessIdentity): boolean {
  const current = processIdentity(owner.pid);
  if (!current) return false;
  if (current.started === owner.started) return true;
  // Known canonical records permit PID-reuse detection. Unknown old localized
  // records must not be treated as proof that the process exited.
  invariant(/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/.test(owner.started),
    "PROCESS_IDENTITY_UNCERTAIN: legacy localized process identity; retain locks and service ownership until the recorded PID exits");
  return false;
}

export function processGroupAlive(pid: number): boolean {
  const result = spawnSync("ps", ["-axo", "pgid=,stat="], { encoding: "utf8" });
  invariant(result.status === 0, "Cannot inspect executor process group; recovery required");
  return result.stdout.split("\n").some(line => {
    const [group, state] = line.trim().split(/\s+/);
    return Number(group) === pid && !state?.startsWith("Z");
  });
}

/** Exclusive creation has no timeout takeover. Unknown/dead owners fail closed.
 * Only a verified dead owner may be removed by explicit recovery. */
export function fileLock(path: string, waitMs = 5000): () => void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const identity = processIdentity(process.pid);
  invariant(identity, "Cannot record lock owner");
  const token = randomUUID();
  // Publish a complete owner record atomically. A crash between exclusive
  // creation and writing must not leave an anonymous, unrecoverable lock.
  const pending = `${path}.pending-${token}`;
  const descriptor = openSync(pending, "wx", 0o600);
  try {
    try {
      writeFileSync(descriptor, JSON.stringify({ ...identity, token }));
      fsyncSync(descriptor);
    } finally { closeSync(descriptor); }
    for (let attempt = 0; ; attempt += 1) {
      try { linkSync(pending, path); break; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST" || attempt * 20 >= waitMs) {
          throw new Error(`Queue transaction is occupied; retry or recover its recorded owner: ${path}`, { cause: error });
        }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      }
    }
  } finally { unlinkSync(pending); }
  return () => {
    const owner = readJson<ProcessIdentity & { token: string }>(path);
    invariant(owner.token === token, "Queue lock ownership changed");
    unlinkSync(path);
  };
}

export function recoverLock(path: string, expectedOwner?: ProcessIdentity & { token?: string }): boolean {
  if (!existsSync(path)) return false;
  const release = fileLock(`${path}.recovery`);
  try {
  if (!existsSync(path)) return false;
  const before = readFileSync(path, "utf8");
  const owner = readJson<ProcessIdentity & { token?: string }>(path);
  if (expectedOwner && (owner.pid !== expectedOwner.pid || owner.started !== expectedOwner.started || owner.token !== expectedOwner.token)) return false;
  invariant(!isAlive(owner), "Lock owner is still alive; refusing recovery");
  invariant(readFileSync(path, "utf8") === before, "Lock changed during recovery");
  // Atomic rename preserves the original record for diagnosis. Never remove a
  // live lock because its heartbeat is old.
  renameSync(path, `${path}.recovered-${randomUUID()}`);
  return true;
  } finally { release(); }
}

export class QueueStorage<T> {
  readonly root: string;
  readonly runtime: string;
  readonly path: string;
  readonly lockPath: string;
  constructor(directory: string, private readonly initial: () => T) {
    this.root = realpathSync(git(resolve(directory), ["rev-parse", "--show-toplevel"]));
    const common = git(this.root, ["rev-parse", "--git-common-dir"]);
    const commonRoot = realpathSync(resolve(this.root, common));
    this.runtime = join(commonRoot, "automation-runtime");
    if (existsSync(this.runtime)) invariant(!lstatSync(this.runtime).isSymbolicLink(), "Runtime must not be a symbolic link");
    for (const path of ["inbox", "locks", "evidence", "workspaces", "state"]) safePath(this.runtime, path);
    this.path = safePath(this.runtime, "inbox/queue.json");
    this.lockPath = safePath(this.runtime, "locks/queue.transaction.lock");
  }
  read(): T { return existsSync(this.path) ? readJson<T>(this.path) : this.initial(); }
  transaction<R>(action: (document: T) => R): R {
    const release = fileLock(this.lockPath);
    try {
      const document = this.read();
      const before = JSON.stringify(document);
      const result = action(document);
      if (JSON.stringify(document) !== before || !existsSync(this.path)) atomicJson(this.path, document);
      return result;
    } finally { release(); }
  }
  relativeRuntime(path: string): string {
    return relative(this.runtime, path);
  }
}
