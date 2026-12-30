/**
 * Durable studio review-decision operations (task 3.10).
 * There is no cross-repo transaction: studio sends one durable operation ID;
 * collections persists the result. Same ID + same payload replays the stored
 * result; same ID + different payload is 409; a timeout/503 is ambiguous and
 * studio looks the same ID up — never a new ID, never a double transition,
 * never a false APPROVED.
 *
 * APPROVE publishes a DRAFT/NEEDS_REVIEW/UNPUBLISHED target at the expected
 * version. REJECT proves no publication happened: an unpublished target stays
 * unpublished (NO_EFFECT when already in its pre-review state at the expected
 * version); a version mismatch or already-published target is NO_EFFECT with
 * the current version so studio can reconcile truthfully.
 */
import { AdminError, isUuid, payloadHash, type RecordKind } from "./contracts.ts";
import { getRecord, transitionRecord, type AdminDb } from "./records.ts";

export interface OperationInput {
  heldItemId: string; targetKind: RecordKind; targetId: string;
  expectedTargetVersion: number; decision: "APPROVE" | "REJECT"; policyVersion: number;
}
export interface OperationResult {
  operationId: string; state: "APPLIED" | "NO_EFFECT";
  targetVersion: number | null; appliedAt: string | null;
}
export function validateOperation(body: Record<string, unknown>): OperationInput {
  const bad = (field: string) => new AdminError(422, "invalid_input", `${field} is invalid.`, { field });
  if (!isUuid(body.heldItemId)) throw bad("heldItemId");
  if (body.targetKind !== "WILL" && body.targetKind !== "MAP") throw bad("targetKind");
  if (!isUuid(body.targetId)) throw bad("targetId");
  if (typeof body.expectedTargetVersion !== "number" ||
      !Number.isInteger(body.expectedTargetVersion) || body.expectedTargetVersion < 1)
    throw bad("expectedTargetVersion");
  if (body.decision !== "APPROVE" && body.decision !== "REJECT") throw bad("decision");
  if (typeof body.policyVersion !== "number" ||
      !Number.isInteger(body.policyVersion) || body.policyVersion < 1)
    throw bad("policyVersion");
  return body as unknown as OperationInput;
}

interface StoredOperation extends OperationResult { payloadHash: string }
async function findOperation(db: AdminDb, operationId: string): Promise<StoredOperation | null> {
  const rows = await db.query(
    `SELECT operation_id AS "operationId", state, target_version AS "targetVersion",
       applied_at AS "appliedAt", payload_hash AS "payloadHash"
     FROM collections.admin_operations WHERE operation_id = $1::uuid`, [operationId]);
  if (!rows.length) return null;
  const r = rows[0];
  return {
    operationId: String(r.operationId), state: r.state as OperationResult["state"],
    targetVersion: r.targetVersion === null ? null : Number(r.targetVersion),
    appliedAt: r.appliedAt ? new Date(String(r.appliedAt)).toISOString() : null,
    payloadHash: String(r.payloadHash),
  };
}
export async function lookupOperation(db: AdminDb, operationId: string): Promise<OperationResult | null> {
  const found = await findOperation(db, operationId);
  if (!found) return null;
  const { payloadHash: _h, ...result } = found;
  return result;
}

export async function applyOperation(
  db: AdminDb, operationId: string, input: OperationInput,
): Promise<OperationResult> {
  const hash = await payloadHash(input);
  const existing = await findOperation(db, operationId);
  if (existing) {
    if (existing.payloadHash !== hash)
      throw new AdminError(409, "idempotency_conflict",
        "This operation ID was already used with a different payload.");
    const { payloadHash: _h, ...result } = existing;
    return result;
  }
  const target = await getRecord(db, input.targetKind, input.targetId);
  let result: OperationResult;
  if (!target || target.status === "DELETED") {
    result = { operationId, state: "NO_EFFECT", targetVersion: target?.version ?? null, appliedAt: null };
  } else if (input.decision === "APPROVE" && target.status !== "PUBLISHED" &&
             target.version === input.expectedTargetVersion) {
    const updated = await transitionRecord(db, target, "PUBLISHED");
    result = updated
      ? { operationId, state: "APPLIED", targetVersion: updated.version, appliedAt: new Date().toISOString() }
      : { operationId, state: "NO_EFFECT", targetVersion: (await getRecord(db, input.targetKind, input.targetId))?.version ?? null, appliedAt: null };
  } else if (input.decision === "REJECT" && target.status === "NEEDS_REVIEW" &&
             target.version === input.expectedTargetVersion) {
    const updated = await transitionRecord(db, target, "DRAFT");
    result = updated
      ? { operationId, state: "APPLIED", targetVersion: updated.version, appliedAt: new Date().toISOString() }
      : { operationId, state: "NO_EFFECT", targetVersion: target.version, appliedAt: null };
  } else {
    // Already published, already draft, or version moved: prove no effect.
    result = { operationId, state: "NO_EFFECT", targetVersion: target.version, appliedAt: null };
  }
  try {
    await db.query(
      `INSERT INTO collections.admin_operations
         (operation_id, payload_hash, held_item_id, target_kind, target_id,
          expected_target_version, decision, policy_version, state, target_version, applied_at)
       VALUES ($1::uuid,$2,$3::uuid,$4,$5::uuid,$6,$7,$8,$9,$10,$11)`,
      [operationId, hash, input.heldItemId, input.targetKind, input.targetId,
       input.expectedTargetVersion, input.decision, input.policyVersion,
       result.state, result.targetVersion, result.appliedAt]);
  } catch {
    // Concurrent same-ID insert won: replay its stored result (or 409).
    const winner = await findOperation(db, operationId);
    if (winner) {
      if (winner.payloadHash !== hash)
        throw new AdminError(409, "idempotency_conflict",
          "This operation ID was already used with a different payload.");
      const { payloadHash: _h, ...stored } = winner;
      return stored;
    }
    throw new AdminError(503, "dependency_unavailable", "Operation could not be recorded.");
  }
  return result;
}
