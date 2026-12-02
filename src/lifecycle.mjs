export const REQUIREMENT_STATES = [
  "inbox",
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
};

/** @type {Record<string, string>} */
const backward = {
  triaged: "inbox",
  clarified: "triaged",
  planned: "clarified",
  ready: "planned",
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

/** @param {import("./store.mjs").Requirement} requirement */
export function availableActions(requirement) {
  const transitions = [];
  if (forward[requirement.state]) {
    transitions.push({
      to: forward[requirement.state],
      kind: "forward",
      requiresConfirmation: forward[requirement.state] === "ready",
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
