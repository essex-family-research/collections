/** Pure, conservative application rollback decision logic. Never mutates data. */

export const ROLLBACK_REASONS = Object.freeze({
  TRANSIENT: "transient-failure",
  NEWER_SUCCESS: "newer-successful-deployment",
  DB_INCOMPATIBLE: "database-incompatible",
  NO_STABLE: "no-stable-version",
  ALREADY_ATTEMPTED: "rollback-already-attempted",
  ELIGIBLE: "eligible",
});

export function decideRollback({ deploymentSha, stableVersion, failureEvidence = {}, newerSuccessfulDeployment = false, databaseCompatible = false, rollbackHistory = [] } = {}) {
  if (!deploymentSha) return { rollback: false, reason: ROLLBACK_REASONS.NO_STABLE, detail: "failed deployment SHA is required" };
  if (!failureEvidence.confirmed || failureEvidence.transient) return { rollback: false, reason: ROLLBACK_REASONS.TRANSIENT, detail: "a confirmed non-transient failure is required" };
  if (newerSuccessfulDeployment) return { rollback: false, reason: ROLLBACK_REASONS.NEWER_SUCCESS, detail: "a newer successful deployment must not be overwritten" };
  if (!databaseCompatible) return { rollback: false, reason: ROLLBACK_REASONS.DB_INCOMPATIBLE, detail: "database compatibility was not explicitly confirmed" };
  if (!stableVersion?.id || !stableVersion.sha) return { rollback: false, reason: ROLLBACK_REASONS.NO_STABLE, detail: "a stable previous application version is required" };
  if (rollbackHistory.includes(deploymentSha)) return { rollback: false, reason: ROLLBACK_REASONS.ALREADY_ATTEMPTED, detail: "rollback loop prevented" };
  return { rollback: true, reason: ROLLBACK_REASONS.ELIGIBLE, from: deploymentSha, to: stableVersion.id, stableSha: stableVersion.sha };
}

export function isDestructiveRollback(input) {
  return Boolean(input?.databaseRollback || input?.contentDeletion || input?.forceOverwrite);
}
