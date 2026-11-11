import { spawnSync } from "node:child_process";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import type { ProfileProcessRunner, ProfileProcessResult } from "./types.js";

/** The existing supervisor owns a separate process group and kills descendants on timeout. */
export const runProfileProcess: ProfileProcessRunner = (executable, args, options) => {
  const helper = fileURLToPath(new URL("../../templates/automation/verification/build-analysis-process.cjs", import.meta.url));
  // OpenCode's packaged host can expose its own executable as process.execPath.
  // The supervisor is a Node script, so launch Node explicitly in that host.
  const node = "bun" in process.versions || /^opencode(?:\.exe)?$/i.test(basename(process.execPath))
    ? "node" : process.execPath;
  const result = spawnSync(node, [helper, JSON.stringify({ executable, args, cwd: options.cwd,
    timeoutMs: options.timeoutMs, parentPid: process.pid, cancelFile: options.cancelFile ?? null })], {
    cwd: options.cwd, env: options.environment, encoding: "utf8", shell: false,
    timeout: options.timeoutMs + 15_000, maxBuffer: 20 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) return { status: result.status, stdout: "", stderr: "", error: "PROFILE_SUPERVISOR_FAILED" };
  try {
    const value = JSON.parse(result.stdout) as ProfileProcessResult;
    if (!value || !(value.status === null || Number.isInteger(value.status)) || typeof value.stdout !== "string" ||
        typeof value.stderr !== "string" || !(value.error === null || typeof value.error === "string")) throw new Error();
    return value;
  } catch { return { status: null, stdout: "", stderr: "", error: "PROFILE_SUPERVISOR_INVALID_OUTPUT" }; }
};
