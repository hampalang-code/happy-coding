import { createHash } from "node:crypto";

/** @param {number} index */
export function criterionId(index) {
  return `AC-${String(index + 1).padStart(3, "0")}`;
}

/** @param {import("./store.mjs").Requirement} requirement */
export function criterionIds(requirement) {
  return requirement.acceptanceCriteria.map((_, index) => criterionId(index));
}

/** @param {import("./store.mjs").Requirement} requirement */
export function currentCriteriaHash(requirement) {
  return createHash("sha256").update(JSON.stringify(requirement.acceptanceCriteria)).digest("hex");
}

/** @param {import("./store.mjs").Requirement} requirement */
export function doneBlockers(requirement) {
  const blockers = [];
  if (criterionIds(requirement).length === 0) {
    return [{ code: "MISSING_ACCEPTANCE_EVIDENCE", message: "At least one acceptance criterion is required before done", status: 422, details: { criteria: [] } }];
  }
  if (requirement.tasks.some((task) => task.state !== "done")) {
    blockers.push({ code: "TASKS_INCOMPLETE", message: "All tasks must be done before done", status: 422, details: { taskIds: requirement.tasks.filter((task) => task.state !== "done").map((task) => task.id) } });
  }
  if (requirement.blocked || requirement.tasks.some((task) => task.state === "blocked")) {
    blockers.push({ code: "UNRESOLVED_BLOCKERS", message: "Resolve all blockers before done", status: 422 });
  }
  const failed = [];
  const stale = [];
  const missing = [];
  for (const criterion of criterionIds(requirement)) {
    const latest = latestCriterionEvidence(requirement, criterion);
    if (!latest) {
      missing.push(criterion);
      continue;
    }
    if (latest.criteriaHash && latest.criteriaHash !== currentCriteriaHash(requirement)) stale.push(criterion);
    if (!isValidVerificationEvidence(latest)) failed.push(criterion);
  }
  if (failed.length) blockers.push({ code: "VERIFICATION_FAILED", message: "Latest verification evidence is not passing", status: 422, details: { criteria: failed } });
  if (stale.length) blockers.push({ code: "STALE_EVIDENCE", message: "Acceptance criteria changed after evidence was recorded", status: 422, details: { criteria: stale } });
  if (missing.length) blockers.push({ code: "MISSING_ACCEPTANCE_EVIDENCE", message: "Every acceptance criterion needs valid verification evidence", status: 422, details: { criteria: missing } });
  return blockers;
}

/** @param {import("./store.mjs").Requirement} requirement */
export function verificationEvidenceIds(requirement) {
  return criterionIds(requirement).map((criterion) => latestCriterionEvidence(requirement, criterion)?.id).filter(Boolean);
}

/** @param {import("./store.mjs").Requirement} requirement @param {string} criterion */
function latestCriterionEvidence(requirement, criterion) {
  return [...requirement.evidence].reverse().find((item) => ["test", "manual", "github-pr"].includes(item.type) && Array.isArray(item.criteria) && item.criteria.includes(criterion));
}

/** @param {Record<string, any>} evidence */
export function isValidVerificationEvidence(evidence) {
  if (evidence.type === "manual") return evidence.result === "pass";
  if (evidence.type === "test") return evidence.result === "pass" && evidence.exitCode === 0 && evidence.partial !== true;
  if (evidence.type === "github-pr") return evidence.result === "pass";
  return false;
}
