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
  return { canArchive: requirement.state !== "archived", transitions };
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
