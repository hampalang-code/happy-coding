import { doneBlockers } from "./verification-rules.mjs";

/** @type {Record<string, number>} */
const priorities = {
  approval: 1,
  blocked: 2,
  "failed-verification": 3,
  "missing-evidence": 4,
  stale: 5,
  next: 6,
};

/** @param {import("./store.mjs").Requirement} requirement @param {Date} [now] */
export function followUpSignals(requirement, now = new Date()) {
  const signals = [];
  if (requirement.state === "planned") signals.push("approval");
  if (requirement.blocked || (requirement.tasks || []).some((task) => task.state === "blocked")) signals.push("blocked");
  if (requirement.verification) signals.push(requirement.verification.status);
  if (requirement.evidence.some((item) => item.type === "manual" && item.result === "fail")) signals.push("failed-verification");
  const blockers = doneBlockers(requirement);
  if (blockers.some((item) => item.code === "VERIFICATION_FAILED") && !signals.includes("failed-verification")) signals.push("failed-verification");
  if (requirement.state === "verifying" && blockers.some((item) => item.code === "MISSING_ACCEPTANCE_EVIDENCE")) signals.push("missing-evidence");
  const staleMs = Number(process.env.NEXT_STALE_MS ?? 7 * 24 * 60 * 60 * 1000);
  if (now.getTime() - new Date(requirement.updatedAt).getTime() >= staleMs) signals.push("stale");
  return signals;
}

/** @param {import("./store.mjs").Requirement[]} requirements @param {Date} [now] */
export function nextRequirements(requirements, now = new Date()) {
  return requirements
    .filter((requirement) => !["done", "archived"].includes(requirement.state))
    .map((requirement) => {
      const signals = followUpSignals(requirement, now);
      const kind = signals.find((signal) => priorities[signal]) || "next";
      return {
        requirementId: requirement.id,
        title: requirement.title,
        kind,
        reason: reasonFor(requirement, kind),
        action: actionFor(requirement, kind),
        signals,
        updatedAt: requirement.updatedAt,
      };
    })
    .sort((a, b) => priorities[a.kind] - priorities[b.kind] || a.updatedAt.localeCompare(b.updatedAt) || a.requirementId.localeCompare(b.requirementId))
    .map(({ requirementId, title, kind, reason, action, signals }) => ({ requirementId, title, kind, reason, action, signals }));
}

/** @param {import("./store.mjs").Requirement} requirement @param {string} kind */
function reasonFor(requirement, kind) {
  if (kind === "approval") return "planned 等待用户确认 ready";
  if (kind === "blocked") return requirement.blockedReason || "至少一个任务处于 blocked";
  if (kind === "failed-verification" || kind === "missing-evidence") return requirement.verification?.reason || "需要补齐验证";
  if (kind === "stale") return `自 ${requirement.updatedAt} 起未再更新`;
  return `当前状态为 ${requirement.state}，可以继续推进`;
}

/** @param {import("./store.mjs").Requirement} requirement @param {string} kind */
function actionFor(requirement, kind) {
  if (kind === "approval") return "确认 ready";
  if (kind === "blocked") return "查看并解决阻塞原因";
  if (kind === "failed-verification") return "重新运行失败的检查";
  if (kind === "missing-evidence") return "补齐验收证据";
  if (kind === "stale") return "重新检查需求并更新状态";
  if (requirement.state === "ready") return "分配 Agent 并进入 assigned";
  if (requirement.state === "assigned") return "将任务设为 doing 并进入 in-progress";
  return "继续下一生命周期动作";
}
