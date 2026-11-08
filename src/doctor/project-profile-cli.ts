import { previewProjectProfileRefresh, readStoredProjectProfile, refreshProjectProfile,
  rollbackProjectProfile } from "../adaptation/profile-store.js";
import { invariant } from "../queue/storage.js";
import type { ProjectProbeLevel } from "../adaptation/types.js";

/** Diagnostic profile writes never authorize a task or a verification command. */
export function projectProfileCli(args: string[]): unknown {
  const [action, directory, levelOrDigest, ...rest] = args;
  invariant(directory && ["preview", "refresh", "show", "rollback"].includes(action ?? ""),
    "Usage: project-profile preview|refresh DIRECTORY static|configuration|graph [EXACT_TASK...] | show DIRECTORY | rollback DIRECTORY PREVIOUS_SHA|absent CURRENT_SHA");
  if (action === "show") {
    invariant(levelOrDigest === undefined, "Show accepts only a project directory");
    return readStoredProjectProfile(directory);
  }
  if (action === "rollback") {
    invariant(levelOrDigest && rest.length === 1 && rest[0],
      "Rollback requires the previous profile digest or absent, and the current digest");
    return rollbackProjectProfile(directory, levelOrDigest === "absent" ? null : levelOrDigest, rest[0]!);
  }
  invariant(["static", "configuration", "graph"].includes(levelOrDigest ?? ""),
    "Profile preview or refresh requires static, configuration or graph level");
  invariant(levelOrDigest === "graph" || rest.length === 0,
    "Exact graph task entries require graph level");
  invariant(rest.length <= 32 && rest.every(entry => /^:(?:[A-Za-z0-9_.-]+:)*[A-Za-z0-9_.-]+$/.test(entry)),
    "Graph entries must be up to 32 exact Gradle task paths");
  const options = { targetDirectory: directory, level: levelOrDigest as ProjectProbeLevel,
    ...(rest.length ? { entries: rest } : {}) };
  return action === "preview" ? previewProjectProfileRefresh(options) : refreshProjectProfile(options);
}
