import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { VersionHint } from "./types.js";

/** Static declarations are hints only; runtime evidence decides the loaded versions. */
export function scanVersionHints(buildRoot: string | null): VersionHint[] {
  if (!buildRoot) return [];
  const files = ["gradle/wrapper/gradle-wrapper.properties", "settings.gradle", "settings.gradle.kts",
    "build.gradle", "build.gradle.kts", "gradle/libs.versions.toml"];
  const hints: VersionHint[] = [];
  const add = (kind: VersionHint["kind"], value: string, source: string) => {
    if (/^[0-9][A-Za-z0-9.+_-]{0,63}$/.test(value) && !hints.some(hint => hint.kind === kind && hint.value === value && hint.source === source))
      hints.push({ kind, value, source, certainty: "declared" });
  };
  for (const source of files) {
    const file = join(buildRoot, source);
    let content: string;
    try {
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.size > 1024 * 1024) continue;
      content = readFileSync(file, "utf8");
    } catch { continue; }
    if (source.endsWith("gradle-wrapper.properties")) {
      for (const match of content.matchAll(/gradle-([0-9][A-Za-z0-9.+_-]*)-(?:bin|all)\.zip/g)) add("gradle", match[1]!, source);
    } else if (source.endsWith("libs.versions.toml")) {
      for (const match of content.matchAll(/^\s*(?:agp|androidGradlePlugin)\s*=\s*["']([0-9][A-Za-z0-9.+_-]*)["']/gm)) add("agp", match[1]!, source);
      for (const match of content.matchAll(/^\s*(?:kotlin|kotlinVersion)\s*=\s*["']([0-9][A-Za-z0-9.+_-]*)["']/gm)) add("kotlin", match[1]!, source);
    } else {
      for (const match of content.matchAll(/com\.android\.tools\.build:gradle:([0-9][A-Za-z0-9.+_-]*)/g)) add("agp", match[1]!, source);
      for (const match of content.matchAll(/org\.jetbrains\.kotlin:kotlin-gradle-plugin:([0-9][A-Za-z0-9.+_-]*)/g)) add("kotlin", match[1]!, source);
      for (const match of content.matchAll(/(?:id\s*\(\s*["']com\.android\.[^"']+["']\s*\)|id\s+["']com\.android\.[^"']+["'])\s*version\s*["']([0-9][A-Za-z0-9.+_-]*)["']/g)) add("agp", match[1]!, source);
      for (const match of content.matchAll(/(?:id\s*\(\s*["']org\.jetbrains\.kotlin\.[^"']+["']\s*\)|kotlin\s*\(\s*["'][^"']+["']\s*\))\s*version\s*["']([0-9][A-Za-z0-9.+_-]*)["']/g)) add("kotlin", match[1]!, source);
    }
  }
  return hints.slice(0, 32);
}
