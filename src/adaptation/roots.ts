import { spawnSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

/** Candidate settings files are observations only; selecting one requires an explicit target path. */
export function discoverGradleRoots(gitRoot: string): string[] {
  const result = spawnSync("git", ["-C", gitRoot, "ls-files", "-co", "--exclude-standard", "-z"], {
    encoding: "utf8", timeout: 10_000, maxBuffer: 16 * 1024 * 1024,
  });
  if (result.status !== 0 || result.error) return [];
  const roots = new Set<string>();
  for (const file of result.stdout.split("\0")) {
    if (!/(^|\/)settings\.gradle(?:\.kts)?$/.test(file)) continue;
    if (!file.split("/").every(part => /^[A-Za-z0-9_.-]+$/.test(part) && part !== "." && part !== "..")) continue;
    const directory = dirname(resolve(gitRoot, file));
    const path = relative(resolve(gitRoot), directory);
    if (path === ".." || path.startsWith(`..${sep}`)) continue;
    let safe = true;
    for (let cursor = directory; cursor !== resolve(gitRoot); cursor = dirname(cursor)) {
      try { if (lstatSync(cursor).isSymbolicLink()) { safe = false; break; } }
      catch { safe = false; break; }
    }
    try { if (safe && lstatSync(join(gitRoot, file)).isFile()) roots.add(directory); }
    catch { /* Unreadable candidates remain unselected. */ }
    if (roots.size > 64) return [];
  }
  return [...roots].sort();
}
