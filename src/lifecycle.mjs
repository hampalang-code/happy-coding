import { doneBlockers } from "./verification-rules.mjs";

export const REQUIREMENT_STATES = [  "inbox",
  "triaged",
  "clarified",
  "planned",
  "ready",
  "assigned",
  "in-progress",
  "review",
  "verifying",
  "done",
];

/** @type {Record<string, string>} */
const forward = {
  inbox: "triaged",
  triaged: "clarified",
  clarified: "planned",
  planned: "ready",
  ready: "assigned",
  assigned: "in-progress",
  "in-progress": "review",
  review: "verifying",
  verifying: "done",
};

/** @type {Record<string, string>} */
const backward = {
  triaged: "inbox",
  clarified: "triaged",
  planned: "clarified",
  ready: "planned",
  assigned: "ready",
  "in-progress": "assigned",
  review: "in-progress",
  verifying: "review",
};

/** @param {string} state */
export function isRequirementState(state) {
  return REQUIREMENT_STATES.includes(state) || state === "archived";
}

/**
 * @param {string} from
 * @param {string} to
 * @returns {"forward" | "backward" | null}
 */
export function transitionKind(from, to) {
  if (forward[from] === to) return "forward";
  if (backward[from] === to) return "backward";
  return null;
}

/** @param {import("./store.mjs").Requirement} requirement @param {string} to */
function meetsTransitionPrerequisites(requirement, to) {
  if (to === "assigned") return requirement.tasks.length > 0 && requirement.tasks.every((task) => task.assignee.trim().length > 0);
  if (to === "in-progress") return requirement.tasks.some((task) => task.state === "doing");
  if (to === "review") return requirement.evidence.length > 0 && requirement.tasks.every((task) => task.state !== "doing");
  if (to === "done") return doneBlockers(requirement).length === 0;
  return true;
}

/** @param {import("./store.mjs").Requirement} requirement */
export function availableActions(requirement) {
  const transitions = [];
  if (forward[requirement.state] && meetsTransitionPrerequisites(requirement, forward[requirement.state])) {
    transitions.push({
      to: forward[requirement.state],
      kind: "forward",
      requiresConfirmation: ["ready", "done"].includes(forward[requirement.state]),
      requiresReason: false,
      missingFields: forward[requirement.state] === "ready" ? missingReadyFields(requirement) : [],
    });
  }
  if (backward[requirement.state]) {
    transitions.push({ to: backward[requirement.state], kind: "backward", requiresConfirmation: false, requiresReason: true, missingFields: [] });
  }
  return { canArchive: requirement.state !== "archived", canAcceptExternal: requirement.externalModified === true, transitions };
}

/**
 * @param {import("./store.mjs").Requirement} requirement
 * @param {{to: string, actor?: string, reason?: string, confirmed?: boolean}} input
 * @returns {null | {code: string, message: string, status: number, details?: object}}
 */
export function validateTransition(requirement, input) {
  const kind = transitionKind(requirement.state, input.to);
  if (!kind) return { code: "INVALID_TRANSITION", message: `Cannot transition ${requirement.state} to ${input.to}`, status: 409 };
  const reason = input.reason || "";
  if (typeof reason !== "string") return { code: "VALIDATION_ERROR", message: "reason must be a string", status: 400 };
  if (kind === "backward" && !reason.trim()) {
    return { code: "REASON_REQUIRED", message: "A reason is required when moving a requirement backward", status: 400 };
  }
  if (input.to === "ready") {
    if (input.actor !== "user" || input.confirmed !== true) {
      return { code: "APPROVAL_REQUIRED", message: "ready requires explicit user confirmation", status: 403 };
    }
    const missing = missingReadyFields(requirement);
    if (missing.length) return { code: "MISSING_READY_FIELDS", message: "Requirement is not ready", status: 422, details: { missing } };
  }
  if (input.to === "assigned" && !meetsTransitionPrerequisites(requirement, "assigned")) {
    return { code: "TASKS_UNASSIGNED", message: "Every task must have an assignee before entering assigned", status: 422 };
  }
  if (input.to === "in-progress" && !meetsTransitionPrerequisites(requirement, "in-progress")) {
    return { code: "NO_DOING_TASK", message: "At least one task must be doing before entering in-progress", status: 409 };
  }
  if (input.to === "review" && !meetsTransitionPrerequisites(requirement, "review")) {
    return requirement.evidence.length === 0
      ? { code: "EVIDENCE_REQUIRED", message: "At least one piece of evidence is required before review", status: 422 }
      : { code: "TASKS_STILL_DOING", message: "All doing tasks must stop before review", status: 409 };
  }
  if (input.to === "done") {
    if (input.actor !== "user" || input.confirmed !== true) {
      return { code: "APPROVAL_REQUIRED", message: "done requires explicit user confirmation", status: 403 };
    }
    if (!input.reason?.trim()) {
      return { code: "REASON_REQUIRED", message: "A reason is required when confirming done", status: 400 };
    }
    const blockers = doneBlockers(requirement);
    if (blockers.length) return blockers[0];
  }
  return null;
}

/** @param {import("./store.mjs").Requirement} requirement */
export function missingReadyFields(requirement) {
  const missing = [];
  if (!requirement.problem.trim()) missing.push("problem");
  for (const field of /** @type {const} */ (["acceptanceCriteria", "nonGoals", "taskDrafts", "dependencies", "risks"])) {
    if (requirement[field].length === 0) missing.push(field);
  }
  return missing;
}
