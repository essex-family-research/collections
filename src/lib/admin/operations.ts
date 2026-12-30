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
import { eligibilityGuardSql, type AdminDb, type AuditInfo } from "./records.ts";

export interface OperationInput {
  heldItemId: string; targetKind: RecordKind; targetId: string;
  expectedTargetVersion: number; decision: "APPROVE" | "REJECT"; policyVersion: number;
}
export interface OperationResult {
  operationId: string; state: "APPLIED" | "NO_EFFECT";
  targetVersion: number | null; appliedAt: string | null;
  /** Internal only: service strips this before responding; audit uses it. */
  replayed?: boolean;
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
  db: AdminDb, operationId: string, input: OperationInput, auditInfo?: AuditInfo,
): Promise<OperationResult> {
  const hash = await payloadHash(input);
  const existing = await findOperation(db, operationId);
  if (existing) {
    if (existing.payloadHash !== hash)
      throw new AdminError(409, "idempotency_conflict",
        "This operation ID was already used with a different payload.");
    const { payloadHash: _h, ...result } = existing;
    return { ...result, replayed: true };
  }
  // One statement = one transaction: target transition (APPROVE re-runs the
  // full eligibility guard in SQL; REJECT returns NEEDS_REVIEW to DRAFT),
  // operation record and audit row commit or roll back together, keyed by
  // the same operation ID. A concurrent same-ID winner makes the INSERT
  // conflict and the whole statement (including any transition) roll back;
  // we then replay the winner's stored result.
  const auditParams = auditInfo
    ? [auditInfo.actorKind, auditInfo.actorId, auditInfo.action, auditInfo.reason, auditInfo.requestId]
    : [null, null, null, null, null];
  let rows: Record<string, unknown>[];
  try {
    rows = await db.query(
      `WITH target AS (
         SELECT * FROM collections.admin_records r
         WHERE r.kind = $4 AND r.id = $5::uuid FOR UPDATE),
       upd AS (
         UPDATE collections.admin_records r SET
           status = CASE WHEN $7 = 'APPROVE' THEN 'PUBLISHED' ELSE 'DRAFT' END,
           version = version + 1, updated_at = now()
         WHERE r.id = $5::uuid AND r.version = $6
           AND EXISTS (SELECT 1 FROM target)
           AND (($7 = 'APPROVE' AND ${eligibilityGuardSql("r")})
             OR ($7 = 'REJECT' AND r.status = 'NEEDS_REVIEW'))
         RETURNING r.version AS new_version, r.status AS new_status),
       ins AS (
         INSERT INTO collections.admin_operations
           (operation_id, payload_hash, held_item_id, target_kind, target_id,
            expected_target_version, decision, policy_version, state, target_version, applied_at)
         SELECT $1::uuid,$2,$3::uuid,$4,$5::uuid,$6,$7,$8,
           CASE WHEN EXISTS (SELECT 1 FROM upd) THEN 'APPLIED' ELSE 'NO_EFFECT' END,
           COALESCE((SELECT new_version FROM upd), (SELECT version FROM target)),
           CASE WHEN EXISTS (SELECT 1 FROM upd) THEN now() ELSE NULL END
         RETURNING state, target_version, applied_at),
       aud AS (
         INSERT INTO collections.admin_audit
           (actor_kind, actor_id, action, target_kind, target_id, outcome, reason, request_id, before_state, after_state)
         SELECT $9,$10,$11,$4,$5::uuid,
           CASE WHEN ins.state = 'APPLIED' THEN 'SUCCESS' ELSE 'NO_EFFECT' END,
           $12,$13,
           (SELECT to_jsonb(target) FROM target),
           jsonb_build_object('state', ins.state, 'targetVersion', ins.target_version)
         FROM ins WHERE $9::text IS NOT NULL RETURNING id)
       SELECT ins.state AS state, ins.target_version AS "targetVersion",
              ins.applied_at AS "appliedAt" FROM ins`,
      [operationId, hash, input.heldItemId, input.targetKind, input.targetId,
       input.expectedTargetVersion, input.decision, input.policyVersion, ...auditParams]);
  } catch (error) {
    const winner = await findOperation(db, operationId).catch(() => null);
    if (winner) {
      if (winner.payloadHash !== hash)
        throw new AdminError(409, "idempotency_conflict",
          "This operation ID was already used with a different payload.");
      const { payloadHash: _h, ...stored } = winner;
      return { ...stored, replayed: true };
    }
    throw error;
  }
  const r = rows[0];
  return {
    operationId, state: r.state as OperationResult["state"],
    targetVersion: r.targetVersion === null || r.targetVersion === undefined ? null : Number(r.targetVersion),
    appliedAt: r.appliedAt ? new Date(String(r.appliedAt)).toISOString() : null,
  };
}
