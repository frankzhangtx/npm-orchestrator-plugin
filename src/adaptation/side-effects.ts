import { lstatSync, readdirSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { join } from "node:path";

export interface CacheSnapshot {
  entries: Map<string, string>;
  complete: boolean;
}

/** Metadata-only, bounded observation. Paths and file contents never enter a profile. */
export function captureCacheSnapshot(root: string, budgetMs: number, maximumEntries = 20_000): CacheSnapshot {
  const entries = new Map<string, string>();
  const deadline = performance.now() + budgetMs;
  let complete = budgetMs >= 10;
  const visit = (directory: string, relative: string): void => {
    if (!complete) return;
    if (performance.now() > deadline || entries.size >= maximumEntries) { complete = false; return; }
    let names;
    try { names = readdirSync(directory, { withFileTypes: true }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") complete = false;
      return;
    }
    for (const item of names) {
      if (!complete) return;
      if (performance.now() > deadline || entries.size >= maximumEntries) { complete = false; return; }
      const name = relative ? `${relative}/${item.name}` : item.name;
      const path = join(directory, item.name);
      try {
        const stats = lstatSync(path);
        if (stats.isSymbolicLink()) { complete = false; return; }
        entries.set(name, `${stats.mode & 0o777}:${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}`);
        if (stats.isDirectory()) visit(path, name);
        else if (!stats.isFile()) { complete = false; return; }
      } catch { complete = false; return; }
    }
  };
  if (complete) {
    try {
      const stats = lstatSync(root);
      if (stats.isSymbolicLink() || !stats.isDirectory()) complete = false;
      else visit(root, "");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") complete = false;
    }
  }
  return { entries, complete };
}

export function changedCacheEntries(before: CacheSnapshot, after: CacheSnapshot): number | null {
  if (!before.complete || !after.complete) return null;
  let changed = 0;
  for (const [path, value] of before.entries) if (after.entries.get(path) !== value) changed++;
  for (const path of after.entries.keys()) if (!before.entries.has(path)) changed++;
  return changed;
}
