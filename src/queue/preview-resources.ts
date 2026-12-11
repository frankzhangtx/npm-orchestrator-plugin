import { atomicJson, invariant, readJson, safePath, sha256 } from "./storage.js";
import { QUEUE_RESPONSE_MAX_BYTES, queueResponse, readTaskEvidence } from "./presentation.js";

type Payload = Record<string, unknown>;
interface StoredPreview {
  sessionID: string; requestSha256: string; value: Payload;
}

/** Presentation snapshots carry no approval authority. They survive a host
 * restart and never alter queue history or acknowledge notifications. */
export class PreviewResources {
  constructor(private readonly runtime: string, private readonly sessionID: string) {}

  respond(value: Payload, request: unknown, summary: Payload): string {
    if (Buffer.byteLength(JSON.stringify(value)) <= QUEUE_RESPONSE_MAX_BYTES) return queueResponse(value);
    const record: StoredPreview = { sessionID: this.sessionID,
      requestSha256: sha256(JSON.stringify(request)), value };
    const id = sha256(JSON.stringify(record));
    atomicJson(safePath(this.runtime, `presentation/${id}.json`), record);
    const content = JSON.stringify(value);
    const resource = { id, sha256: sha256(content), bytes: Buffer.byteLength(content),
      requestSha256: record.requestSha256, action: "readPreview" };
    const common = { format: "paged-preview-v1", reviewRequired: true, resource,
      instruction: "Read the complete payload with intake readPreview, resourceId and evidenceSha256; follow nextCursor to null before proposal approval. This snapshot grants no authority; draft and enqueue revalidate inputs." };
    const result = { ...summary, ...common };
    if (Buffer.byteLength(JSON.stringify(result)) <= QUEUE_RESPONSE_MAX_BYTES) return queueResponse(result);
    // Keep the execution envelope visible when diagnostics or a prepared
    // contract dominate the response; the complete review is still mandatory.
    const preview = value.verificationPreview as Payload | undefined;
    const envelope = preview ? Object.fromEntries(["mode", "scopePolicy", "targetTests", "cleanTasks",
      "affectedModules", "selectedVariants", "tasks"].filter(key => Object.hasOwn(preview, key))
      .map(key => [key, preview[key]])) : undefined;
    const fallback = { planningHead: value.planningHead, configSha256: value.configSha256,
      verificationPreview: envelope, ...common };
    if (Buffer.byteLength(JSON.stringify(fallback)) <= QUEUE_RESPONSE_MAX_BYTES) return queueResponse(fallback);
    return queueResponse({ planningHead: value.planningHead, configSha256: value.configSha256,
      envelopeOmitted: true, ...common });
  }

  read(id: string, digest: string, cursor?: string): Payload {
    invariant(/^[a-f0-9]{64}$/.test(id), "Invalid preview resource ID");
    const record = readJson<StoredPreview>(safePath(this.runtime, `presentation/${id}.json`));
    invariant(record.sessionID === this.sessionID && sha256(JSON.stringify(record)) === id,
      "Preview resource changed or belongs to another session; refresh preview");
    return readTaskEvidence({ key: id, digest: record.requestSha256, candidateId: null,
      currentTargetHead: record.value.planningHead, contract: {}, plan: "",
      evidence: { payload: record.value } }, "payload", digest, cursor);
  }
}
