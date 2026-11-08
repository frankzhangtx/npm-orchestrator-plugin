import { lstatSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { applyProjectPolicy, applyProjectPolicyWithinScope, previewProjectPolicy, rollbackProjectPolicy } from "../adaptation/policy-transaction.js";
import { invariant } from "../queue/storage.js";

function candidate(path: string): unknown {
  const file = resolve(path);
  const stat = lstatSync(file);
  invariant(stat.isFile() && stat.size <= 256 * 1024, "Candidate policy must be a bounded regular JSON file");
  return JSON.parse(readFileSync(file, "utf8"));
}

/** Explicit operator CLI: preview is read-only, apply/rollback require reviewed digest arguments. */
export function projectPolicyCli(args: string[]): unknown {
  const [action, directory, file, expectedCurrent, expectedCandidate, ...extra] = args;
  invariant(directory && ["preview", "apply", "auto-apply", "rollback"].includes(action ?? "") && extra.length === 0,
    "Usage: project-policy preview DIRECTORY CANDIDATE.json | apply DIRECTORY CANDIDATE.json CURRENT_SHA|absent CANDIDATE_SHA | auto-apply DIRECTORY CANDIDATE.json | rollback DIRECTORY PREVIOUS_SHA|absent CURRENT_SHA");
  if (action === "preview") {
    invariant(file && expectedCurrent === undefined && expectedCandidate === undefined,
      "Preview requires one candidate JSON file");
    return previewProjectPolicy(directory, candidate(file));
  }
  if (action === "apply") {
    invariant(file && expectedCurrent && expectedCandidate,
      "Apply requires the candidate, current and candidate digests from preview");
    return applyProjectPolicy(directory, candidate(file), expectedCurrent === "absent" ? null : expectedCurrent,
      expectedCandidate);
  }
  if (action === "auto-apply") {
    invariant(file && expectedCurrent === undefined && expectedCandidate === undefined,
      "Automatic application requires one candidate JSON file");
    return applyProjectPolicyWithinScope(directory, candidate(file));
  }
  invariant(action === "rollback" && file && expectedCurrent && expectedCandidate === undefined,
    "Rollback requires a previous version digest or absent, and the current file digest");
  return rollbackProjectPolicy(directory, file === "absent" ? null : file, expectedCurrent);
}
