export const TASK_STATES = ["todo", "doing", "blocked", "done"];

/** @param {string} state */
export function isTaskState(state) {
  return TASK_STATES.includes(state);
}
