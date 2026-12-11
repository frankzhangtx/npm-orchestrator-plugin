import { buildPolicyVersion } from "./contract-protocol.js";
import { invariant, sha256 } from "./storage.js";

// Tool limits count serialized UTF-8 bytes, including escaping and questions.
export const QUEUE_RESPONSE_MAX_BYTES = 16 * 1024;
const SUMMARY_MAX_BYTES = 12 * 1024;
type Details = Record<string, unknown>;
interface Resource { content: string; format: "json" | "text"; value: unknown }
interface Cursor {
  version: 1; key: unknown; digest: unknown; candidateId: unknown; targetHead: unknown;
  name: string; sha256: string; offset: number;
}

export function queueResponse(value: unknown): string {
  const json = JSON.stringify(value);
  invariant(Buffer.byteLength(json) <= QUEUE_RESPONSE_MAX_BYTES,
    "Queue response metadata exceeds the 16 KiB tool limit; no partial approval question was returned");
  return json;
}

/** Keep the sealed contract intact while omitting duplicate, diagnostic-only lists from prepare. */
export function preparedQueueResponse(contract: unknown, selection: Record<string, unknown>,
  review: { planningHead: string; configSha256: string; verificationPreview: unknown },
  paged?: (value: Details, summary: Details) => string): string {
  const fullPreview = review.verificationPreview as Record<string, unknown>;
  const visiblePreview = compactVerificationPreview(fullPreview);
  const decisions = selection.decisions;
  const compactSelection = Object.fromEntries(["status", "gaps", "selectedTargets", "auxiliaryTasks", "commandsSha256"]
    .filter(key => Object.hasOwn(selection, key)).map(key => [key, selection[key]]));
  compactSelection.decisionCount = Array.isArray(decisions) ? decisions.length : 0;
  compactSelection.decisionsSha256 = sha256(JSON.stringify(decisions ?? null));
  const summary = { contract, verificationSelection: compactSelection,
    planningHead: review.planningHead, configSha256: review.configSha256,
    verificationPreview: visiblePreview,
    verificationPreviewSha256: sha256(JSON.stringify(fullPreview)),
    verificationPreviewBytes: Buffer.byteLength(JSON.stringify(fullPreview)) };
  const complete = { ...summary, verificationSelection: { ...compactSelection, ...selection },
    verificationPreview: fullPreview };
  return paged ? paged(complete, summary) : queueResponse(summary);
}

export function compactVerificationPreview(fullPreview: Record<string, unknown>): Record<string, unknown> {
  const visibleKeys = ["version", "mode", "baseline", "scopePolicy", "targetTests", "cleanTasks",
    "affectedModules", "selectedVariants", "tasks", "testSelection", "testCompatibility", "materialDifferences"];
  return Object.fromEntries(visibleKeys.filter(key => Object.hasOwn(fullPreview, key))
    .map(key => [key, fullPreview[key]]));
}

/** The full preview remains sealed in the draft and available as a resource. */
export function draftQueueResponse(details: Details, fullPreview: unknown, fields: Record<string, unknown>): string {
  if (!fullPreview || typeof fullPreview !== "object" || Array.isArray(fullPreview))
    return queueResponse({ ...details, ...fields });
  const preview = fullPreview as Record<string, unknown>;
  const result = { ...details, ...fields, verificationPreview: compactVerificationPreview(preview),
    verificationPreviewSha256: sha256(JSON.stringify(preview)),
    verificationPreviewBytes: Buffer.byteLength(JSON.stringify(preview)),
    verificationPreviewResource: "verification-preview" };
  if (Buffer.byteLength(JSON.stringify(result)) <= QUEUE_RESPONSE_MAX_BYTES) return queueResponse(result);
  // The complete preview is already available through the task evidence index.
  // Keep the exact question and approval text, never a truncated approval.
  const { verificationPreview: omitted, ...bounded } = result;
  return queueResponse({ ...bounded, verificationPreviewOmitted: true,
    instruction: "Read the complete verification-preview evidence before contract approval." });
}

function resources(details: Details): Record<string, Resource> {
  return Object.fromEntries([
    ["contract", { value: details.contract, content: JSON.stringify(details.contract), format: "json" }],
    ["plan", { value: details.plan, content: String(details.plan), format: "text" }],
    ...(details.verificationPreview === undefined ? [] : [["verification-preview", {
      value: details.verificationPreview, content: JSON.stringify(details.verificationPreview), format: "json" }]]),
    ...Object.entries(details.evidence as Record<string, unknown>).map(([name, value]) =>
      [name, { value, content: JSON.stringify(value), format: "json" }]),
  ]) as Record<string, Resource>;
}

function preview(value: unknown, depth = 2): unknown {
  if (typeof value === "string") return Array.from(value).slice(0, 180).join("");
  if (Array.isArray(value)) return { count: value.length };
  if (value && typeof value === "object") {
    if (depth === 0) return { fields: Object.keys(value).length };
    return Object.fromEntries(Object.entries(value).slice(0, 8)
      .map(([key, entry]) => [Array.from(key).slice(0, 64).join(""), preview(entry, depth - 1)]));
  }
  return value;
}

const SUMMARY_KEYS = ["valid", "state", "reasonCode", "decision", "verificationExitCode", "fullTestsExecuted", "affectedTestsExecuted", "mode", "variants", "affectedModules", "selectedVariants", "tasks", "phase",
  "testSelection", "selectedTestsExecuted", "reusedFrom", "summary", "originalBranchDrifted", "evidence", "bindingChecks", "reviewSummary", "elapsedSeconds",
  "schemaVersion", "title", "acceptanceCriteria", "criteriaEvidence", "allowedPaths", "lastFailure", "failure", "waitingReason",
  "lineageVersion", "parentKey", "executionDeadline", "preparationUsed", "compatibilityFailures", "invalidatedEvidence"];
function resourceSummary(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const object = value as Record<string, unknown>;
  return Object.fromEntries(SUMMARY_KEYS.filter(key => Object.hasOwn(object, key)).map(key => [key, preview(object[key])]));
}

/** A presentation only: execution and authorization still use original records. */
export function compactTaskDetails(details: Details): Details {
  const fields = ["key", "taskId", "version", "state", "digest", "targetBranch", "planningHead", "currentTargetHead",
    "workspaceStrategy", "commitPolicy", "taskRoot", "runId", "sealedDiff", "candidateId", "completedCommit",
    "contractSha256", "planSha256", "recordedState", "progress", "verificationFallbackReason", "verificationBudgets",
    "notBefore", "dependsOn", "priority", "createdAt", "withdrawal"];
  const result: Details = Object.fromEntries(fields.map(key => [key, details[key]]));
  result.format = "task-summary-v1";
  result.pushed = false;
  const contract = details.contract as Record<string, unknown>;
  const buildPolicy = contract.buildPolicy as {buildTaskAllowlistEnabled:boolean}|undefined;
  result.buildMode = buildPolicyVersion(contract.schemaVersion) ? (buildPolicy?.buildTaskAllowlistEnabled ? "allowlist" : "compatible") : "legacyStrict";
  const adaptation = contract.adaptation as {profileSha256?: string; inputFingerprint?: string;
    policySha256?: string; verificationPlanSha256?: string; adapterIds?: string[];
    taskKind?: string; verificationKind?: string; commands?: unknown[]} | undefined;
  if (adaptation) result.adaptation = {
    profileSha256: adaptation.profileSha256, inputFingerprint: adaptation.inputFingerprint,
    policySha256: adaptation.policySha256, verificationPlanSha256: adaptation.verificationPlanSha256,
    adapterIds: adaptation.adapterIds, taskKind: adaptation.taskKind,
    verificationKind: adaptation.verificationKind, commandCount: adaptation.commands?.length,
  };
  if (adaptation && details.verificationPreview && typeof details.verificationPreview === "object") {
    const material = (details.verificationPreview as {materialDifferences?: {stages?: Array<{
      status?: string; differenceCount?: number; differences?: unknown[]; truncated?: boolean }>}}).materialDifferences;
    if (material?.stages) (result.adaptation as Details).materialDifferences = {
      stageCount: material.stages.length,
      requiresRevision: material.stages.filter(stage => stage.status === "requiresRevision").length,
      analysisUnavailable: material.stages.filter(stage => stage.status === "analysisUnavailable").length,
      differenceCount: material.stages.reduce((total, stage) => total + (stage.differenceCount ?? stage.differences?.length ?? 0), 0),
      detailsResource: "verification-preview",
    };
  }
  const acceptance = (details.evidence as Record<string, unknown>)?.["acceptance-report"] as
    {state?: string; criteriaEvidence?: Array<{obligations?: Array<{kind?: string}>}>} | undefined;
  if (acceptance?.criteriaEvidence && Array.isArray(acceptance.criteriaEvidence)) {
    const obligations = acceptance.criteriaEvidence.flatMap(criterion =>
      Array.isArray(criterion.obligations) ? criterion.obligations : []);
    result.acceptanceEvidence = {
      state: acceptance.state,
      criterionCount: acceptance.criteriaEvidence.length,
      behaviorCount: obligations.filter(item => item.kind === "behavior").length,
      compileCount: obligations.filter(item => item.kind === "compile").length,
      detailsResource: "acceptance-report",
    };
  }
  const revision = details.revision as Record<string, unknown>|undefined;
  if (revision) result.revision = Object.fromEntries(["parentKey", "lineageVersion", "kind", "preauthorized", "compatibilityUsed", "supplementalUsed", "executionDeadline"]
    .map(key => [key, revision[key]]));
  const readiness = details.precondition as Record<string, unknown> | undefined;
  if (readiness) result.readiness = { state: readiness.state, reasonCode: readiness.reasonCode, checkedAt: readiness.checkedAt,
    planningHead: readiness.planningHead, observedHead: readiness.observedHead, codingStarted: false, workspaceCreated: false,
    pathCount: (readiness.paths as unknown[]).length, nextAction: preview(readiness.nextAction) };
  result.waitingReason = preview(details.waitingReason);
  result.waitingReasonTruncated = result.waitingReason !== details.waitingReason;
  const authorization = details.authorization as Record<string, unknown>;
  result.authorization = { source: authorization.source, revoked: authorization.revoked, pushAfterAcceptance: false };
  result.evidence = Object.fromEntries(Object.entries(resources(details)).map(([name, resource]) => [name, {
    bytes: Buffer.byteLength(resource.content), sha256: sha256(resource.content), format: resource.format,
    summary: resourceSummary(resource.value),
  }]));
  result.evidenceRead = "Summaries are previews, not complete evidence. Use readEvidence with key, name and evidenceSha256 from this index; follow nextCursor for exact content. Refresh review if the candidate or evidence changes.";
  // Keep every digest and resource available, even when summaries themselves
  // contain unusually large messages. Never crop serialized approval JSON.
  if (Buffer.byteLength(JSON.stringify(result)) > SUMMARY_MAX_BYTES) {
    for (const descriptor of Object.values(result.evidence as Record<string, Record<string, unknown>>)) delete descriptor.summary;
    result.summariesOmitted = true;
  }
  invariant(Buffer.byteLength(JSON.stringify(result)) <= SUMMARY_MAX_BYTES, "Task identity exceeds the queue summary limit");
  return result;
}

/** No filesystem path is accepted; only resources already exposed by details. */
export function readTaskEvidence(details: Details, name: string, expectedSha256: string, cursor?: string): Details {
  const available = resources(details);
  invariant(Object.hasOwn(available, name), "Unknown evidence resource; use a name from task status or review");
  const resource = available[name]!;
  const digest = sha256(resource.content);
  invariant(/^[a-f0-9]{64}$/.test(expectedSha256), "Evidence digest is required from task status or review");
  invariant(digest === expectedSha256, "Evidence digest changed; refresh task status or review");
  const binding = { version: 1 as const, key: details.key, digest: details.digest, candidateId: details.candidateId,
    targetHead: details.currentTargetHead, name, sha256: digest };
  let offset = 0;
  if (cursor !== undefined) {
    invariant(cursor.length <= 8192, "Invalid evidence cursor");
    let parsed: Cursor;
    try { parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as Cursor; }
    catch { throw new Error("Invalid evidence cursor"); }
    invariant(parsed && typeof parsed === "object" && !Array.isArray(parsed) &&
      Object.keys(parsed).length === Object.keys(binding).length + 1 &&
      Object.entries(binding).every(([key, value]) => (parsed as unknown as Details)[key] === value),
    "Evidence cursor does not match this task, candidate, target or resource");
    offset = parsed.offset;
  }
  const bytes = Buffer.from(resource.content);
  invariant(Number.isSafeInteger(offset) && offset >= 0 && offset <= bytes.length &&
    (offset === bytes.length || (bytes[offset]! & 0xc0) !== 0x80), "Invalid evidence cursor offset");
  let end = Math.min(offset + 4096, bytes.length);
  for (;;) {
    while (end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
    invariant(end > offset || offset === bytes.length, "Evidence identity leaves no room for forward progress");
    const result = { ...binding, bytes: bytes.length, format: resource.format, offset,
      content: bytes.subarray(offset, end).toString("utf8"),
      nextCursor: end < bytes.length ? Buffer.from(JSON.stringify({ ...binding, offset: end })).toString("base64url") : null };
    if (Buffer.byteLength(JSON.stringify(result)) <= QUEUE_RESPONSE_MAX_BYTES) return result;
    invariant(end > offset, "Evidence identity exceeds the queue response limit");
    end = offset + Math.floor((end - offset) / 2);
  }
}
