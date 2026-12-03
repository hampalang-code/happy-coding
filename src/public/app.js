/**
 * @typedef {object} Requirement
 * @property {string} id
 * @property {string} title
 * @property {string} problem
 * @property {string} state
 * @property {string[]} acceptanceCriteria
 * @property {string[]} nonGoals
 * @property {string[]} taskDrafts
 * @property {string[]} dependencies
 * @property {string[]} risks
 * @property {number} revision
 * @property {string} createdAt
 * @property {boolean} [externalModified]
 * @property {string} updatedAt
 * @property {{provider: "github", number: number, url: string, state: string, importedAt: string} | null} remote
 * @property {{id: string, title: string, state: "todo" | "doing" | "blocked" | "done", assignee: string, createdAt: string, updatedAt: string}[]} tasks
 * @property {string[]} labels
 * @property {boolean} blocked
 * @property {string} blockedReason
 * @property {{status: "failed-verification" | "missing-evidence", reason: string} | null} verification
 * @property {({id: string, type: "git" | "manual" | "agent-summary" | "test" | "github-pr", taskId?: string, createdAt: string} & Record<string, unknown>)[]} evidence
 * @property {boolean} reopened
 * @property {string} reopenedReason
 * @property {{id: string, relation: string, feedbackId?: string}[]} relatedRequirements
 * @property {{id: string, body: string, source: string, author: string, classification: string, suggestedClassification?: string, reason?: string, relatedRequirementId?: string, remoteCommentId?: string, remoteUrl?: string, remoteCreatedAt?: string, syncedAt?: string, untrusted?: boolean, createdAt: string}[]} feedback
 * @property {"requirement" | "design" | "plan" | "tasks" | "done"} [stage]
 * @property {string} [designDoc]
 * @property {string} [planDoc]
 * @property {{state: "idle" | "working" | "waiting", stage: string, message: string, updatedAt: string}} [agentStatus]
 * @property {{id: string, stage: string, author: "user" | "agent", action: string, body: string, edits?: {field: string, before: string, after: string}[], consumed: boolean, createdAt: string}[]} [collabMessages]
 *
 * @typedef {object} RequirementEvent
 * @property {string} type
 * @property {string} actor
 * @property {number} revision
 * @property {string} at
 * @property {string} [reason]
 * @property {{from?: string, to?: string}} [data]
 *
 * @typedef {object} TransitionAction
 * @property {string} to
 * @property {"forward" | "backward"} kind
 * @property {boolean} requiresConfirmation
 * @property {boolean} requiresReason
 * @property {string[]} missingFields
 *
 * @typedef {{canArchive: boolean, canAcceptExternal: boolean, transitions: TransitionAction[]}} RequirementActions
 *
 * @typedef {{code: string, message: string, path: string, hint: string}} Diagnostic
 *
 * @typedef {Error & {code?: string}} UiError
 */

/** @type {{requirements: Requirement[], selected: Requirement | null, events: RequirementEvent[], actions: RequirementActions, diagnostics: Diagnostic[], editing: boolean, editBaseRevision: number, followUps: Record<string, string[]>, nextItems: {requirementId: string, title: string, kind: string, reason: string, action: string}[], taskStates: string[], taskUpdating: boolean, criteria: {id: string, text: string}[], evidence: Requirement["evidence"], pendingFeedbackId: string, activeStage: "requirement" | "design" | "plan" | "tasks", activeStageReqId: string, filters: {q: string, state: string, label: string, followUp: string, blocked: boolean}}} */
const state = {
  requirements: [],
  selected: null,
  events: [],
  actions: { canArchive: false, canAcceptExternal: false, transitions: [] },
  diagnostics: [],
  editing: false,
  editBaseRevision: 0,
  followUps: {},
  nextItems: [],
  taskStates: [],
  taskUpdating: false,
  criteria: [],
  evidence: [],
  pendingFeedbackId: "",
  activeStage: "requirement",
  activeStageReqId: "",
  filters: { q: "", state: "", label: "", followUp: "", blocked: false },
};

const elements = {
  appError: query("#app-error", HTMLElement),
  appErrorMessage: query("#app-error-message", HTMLElement),
  queueLoading: query("#queue-loading", HTMLElement),
  queueEmpty: query("#queue-empty", HTMLElement),
  requirementList: query("#requirement-list", HTMLDivElement),
  requirementCount: query("#requirement-count", HTMLElement),
  detailEmpty: query("#detail-empty", HTMLElement),
  detailContent: query("#detail-content", HTMLElement),
  detailId: query("#detail-id", HTMLElement),
  detailState: query("#detail-state", HTMLElement),
  detailTitle: query("#detail-title", HTMLElement),
  detailProblem: query("#detail-problem", HTMLElement),
  detailRevision: query("#detail-revision", HTMLElement),
  detailCreated: query("#detail-created", HTMLElement),
  detailUpdated: query("#detail-updated", HTMLElement),
  remoteLink: query("#remote-link", HTMLAnchorElement),
  activityEmpty: query("#activity-empty", HTMLElement),
  eventList: query("#event-list", HTMLOListElement),
  createDialog: query("#create-dialog", HTMLDialogElement),
  createForm: query("#create-form", HTMLFormElement),
  createError: query("#create-error", HTMLElement),
  submitCreate: query("#submit-create", HTMLButtonElement),
  editForm: query("#edit-form", HTMLFormElement),
  editError: query("#edit-error", HTMLElement),
  saveEdit: query("#save-edit", HTMLButtonElement),
  archiveRequirement: query("#archive-requirement", HTMLButtonElement),
  acceptExternal: query("#accept-external", HTMLButtonElement),
  readyMissing: query("#ready-missing", HTMLElement),
  transitionActions: query("#transition-actions", HTMLDivElement),
  diagnosticsPanel: query("#diagnostics-panel", HTMLElement),
  diagnosticsSummary: query("#diagnostics-summary", HTMLElement),
  diagnosticsList: query("#diagnostics-list", HTMLUListElement),
  filterForm: query("#filter-form", HTMLFormElement),
  filterQ: query("#filter-q", HTMLInputElement),
  filterState: query("#filter-state", HTMLSelectElement),
  filterFollowUp: query("#filter-followUp", HTMLSelectElement),
  filterLabel: query("#filter-label", HTMLInputElement),
  filterBlocked: query("#filter-blocked", HTMLInputElement),
  nextAction: query("#next-action", HTMLButtonElement),
  nextEmpty: query("#next-empty", HTMLElement),
  taskList: query("#task-list", HTMLDivElement),
  materializeTasks: query("#materialize-tasks", HTMLButtonElement),
  toggleBlock: query("#toggle-block", HTMLButtonElement),
  taskAddForm: query("#task-add-form", HTMLFormElement),
  taskTitle: query("#task-title", HTMLInputElement),
  taskAssignee: query("#task-assignee", HTMLInputElement),
  evidenceList: query("#evidence-list", HTMLDivElement),
  gitDialog: query("#git-dialog", HTMLDialogElement),
  manualDialog: query("#manual-dialog", HTMLDialogElement),
  agentDialog: query("#agent-dialog", HTMLDialogElement),
  confirmGit: query("#confirm-git", HTMLButtonElement),
  confirmManual: query("#confirm-manual", HTMLButtonElement),
  previewAgent: query("#preview-agent", HTMLButtonElement),
  agentPreview: query("#agent-preview", HTMLElement),
  confirmAgent: query("#confirm-agent", HTMLButtonElement),
  testDialog: query("#test-dialog", HTMLDialogElement),
  confirmTest: query("#confirm-test", HTMLButtonElement),
  testError: query("#test-error", HTMLElement),
  doneDialog: query("#done-dialog", HTMLDialogElement),
  confirmDone: query("#confirm-done", HTMLButtonElement),
  readyDialog: query("#ready-dialog", HTMLDialogElement),
  archiveDialog: query("#archive-dialog", HTMLDialogElement),
  confirmReady: query("#confirm-ready", HTMLButtonElement),
  confirmArchive: query("#confirm-archive", HTMLButtonElement),
  githubDialog: query("#github-dialog", HTMLDialogElement),
  githubLoading: query("#github-loading", HTMLElement),
  githubError: query("#github-error", HTMLElement),
  githubOptions: query("#github-options", HTMLDivElement),
  confirmGithub: query("#confirm-github", HTMLButtonElement),
  toast: query("#toast", HTMLElement),
};

/** @type {ReturnType<typeof setTimeout> | undefined} */
let toastTimer;

/**
 * @template {HTMLElement} T
 * @param {string} selector
 * @param {new () => T} type
 * @returns {T}
 */
function query(selector, type) {
  const element = document.querySelector(selector);
  if (!(element instanceof type)) throw new Error(`Missing UI element: ${selector}`);
  return element;
}

/**
 * @param {string} path
 * @param {RequestInit} [options]
 * @returns {Promise<any>}
 */
async function request(path, options = {}) {
  const headers = new Headers(options.headers);
  headers.set("content-type", "application/json");
  const response = await fetch(path, {
    ...options,
    headers,
    signal: AbortSignal.timeout(15_000),
  });
  const body = await response.json();
  if (!response.ok) {
    const error = /** @type {UiError} */ (new Error(body.error?.message || `请求失败（${response.status}）`));
    error.code = body.error?.code;
    throw error;
  }
  return body;
}

/** @param {string | undefined} [selectId] */
async function refresh(selectId = state.selected?.id) {
  elements.appError.hidden = true;
  elements.queueLoading.hidden = false;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(state.filters)) {
    if (value) query.set(key, String(value));
  }
  try {
    const [{ requirements, followUps }, { diagnostics }, { items }, { states }] = await Promise.all([
      request(`/api/requirements?${query}`),
      request("/api/diagnostics"),
      request(`/api/next?${query}`),
      request("/api/task-states"),
    ]);
    state.requirements = requirements;
    state.followUps = followUps;
    state.nextItems = items;
    state.taskStates = states;
    state.diagnostics = diagnostics;
    renderDiagnostics();
    renderNext();
    const selectedId = state.requirements.some((item) => item.id === selectId) ? selectId : state.requirements[0]?.id;
    renderQueue();
    if (selectedId) await selectRequirement(selectedId);
    else {
      state.selected = null;
      state.events = [];
      state.actions = { canArchive: false, canAcceptExternal: false, transitions: [] };
      state.evidence = [];
      renderDetail();
      renderEvidence();
    }
  } catch (error) {
    showAppError(error);
  } finally {
    elements.queueLoading.hidden = true;
  }
}

/** @param {string} id */
async function selectRequirement(id) {
  if (state.editing && state.selected && state.selected.id !== id) {
    showToast("请先保存或取消当前编辑，再切换需求");
    return;
  }
  try {
    const [{ requirement, actions, criteria }, { events }] = await Promise.all([
      request(`/api/requirements/${id}`),
      request(`/api/requirements/${id}/events`),
    ]);
    state.selected = requirement;
    state.events = events;
    state.actions = actions;
    state.criteria = criteria;
    state.evidence = requirement.evidence;
    renderQueue();
    renderDetail();
    renderEvidence();
    renderEvents();
  } catch (error) {
    showAppError(error);
  }
}

function renderDiagnostics() {
  elements.diagnosticsPanel.hidden = state.diagnostics.length === 0;
  elements.diagnosticsSummary.textContent = `检测到 ${state.diagnostics.length} 个事实源问题`;
  elements.diagnosticsList.replaceChildren();
  for (const diagnostic of state.diagnostics) {
    const item = document.createElement("li");
    const code = document.createElement("code");
    code.textContent = diagnostic.code;
    const message = document.createElement("p");
    message.textContent = diagnostic.message;
    const path = document.createElement("p");
    path.textContent = diagnostic.path;
    const hint = document.createElement("p");
    hint.textContent = diagnostic.hint;
    item.append(code, message, path, hint);
    elements.diagnosticsList.append(item);
  }
}

function renderNext() {
  const next = state.nextItems[0];
  elements.nextEmpty.hidden = Boolean(next);
  elements.nextAction.hidden = !next;
  if (!next) return;
  elements.nextAction.dataset.requirementId = next.requirementId;
  elements.nextAction.textContent = `${next.title} · ${next.action}`;
  elements.nextAction.title = next.reason;
  elements.nextAction.setAttribute("aria-label", `${next.kind}：${next.title}。${next.reason}。${next.action}`);
}

function renderQueue() {
  elements.requirementCount.textContent = String(state.requirements.length);
  elements.queueEmpty.hidden = state.requirements.length !== 0;
  elements.requirementList.replaceChildren();
  for (const requirement of state.requirements) {
    const wrapper = document.createElement("div");
    wrapper.setAttribute("role", "listitem");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "requirement-card";
    button.dataset.requirementId = requirement.id;
    button.setAttribute("aria-pressed", String(state.selected?.id === requirement.id));
    button.setAttribute("aria-label", `${requirement.id} ${requirement.title}，${requirement.state}，修订 ${requirement.revision}`);

    const meta = document.createElement("span");
    meta.className = "card-meta";
    const id = document.createElement("span");
    id.textContent = requirement.id;
    const revision = document.createElement("span");
    revision.textContent = `REV ${requirement.revision}`;
    meta.append(id, revision);
    const title = document.createElement("span");
    title.className = "card-title";
    title.textContent = requirement.title;
    const problem = document.createElement("span");
    problem.className = "card-problem";
    problem.textContent = requirement.problem;
    const badges = document.createElement("span");
    badges.className = "card-badges";
    for (const signal of state.followUps[requirement.id] || []) {
      const badge = document.createElement("span");
      badge.className = "signal-badge";
      badge.textContent = signal;
      badges.append(badge);
    }
    for (const label of requirement.labels) {
      const badge = document.createElement("span");
      badge.className = "label-badge";
      badge.textContent = label;
      badges.append(badge);
    }
    button.append(meta, title, problem, badges);
    button.addEventListener("click", () => selectRequirement(requirement.id));
    wrapper.append(button);
    elements.requirementList.append(wrapper);
  }
}

function renderDetail() {
  const requirement = state.selected;
  elements.detailEmpty.hidden = Boolean(requirement);
  elements.detailContent.hidden = !requirement;
  if (!requirement) {
    elements.transitionActions.replaceChildren();
    elements.readyMissing.hidden = true;
    return;
  }
  elements.detailId.textContent = requirement.id;
  elements.detailState.textContent = requirement.state;
  elements.detailTitle.textContent = requirement.title;
  elements.detailProblem.textContent = requirement.problem;
  elements.detailRevision.textContent = String(requirement.revision);
  elements.detailCreated.textContent = formatTime(requirement.createdAt);
  elements.detailUpdated.textContent = formatTime(requirement.updatedAt);
  elements.remoteLink.hidden = !requirement.remote;
  if (requirement.remote) {
    elements.remoteLink.textContent = `打开 GitHub Issue #${requirement.remote.number}`;
    elements.remoteLink.href = requirement.remote.url;
  } else {
    elements.remoteLink.removeAttribute("href");
  }
  if (!state.editing) {
    elements.editForm.hidden = true;
    elements.editError.hidden = true;
  }
  renderCollabStudio();
  renderClarificationFields();
  renderLifecycleActions();
  renderTasks();
  renderFeedback();
}

/** @type {Record<string, string>} */
const fieldLabels = {
  acceptanceCriteria: "验收标准",
  nonGoals: "非目标",
  taskDrafts: "任务草案",
  dependencies: "依赖",
  risks: "风险",
  labels: "标签",
};

function renderClarificationFields() {
  if (!state.selected) return;
  for (const field of /** @type {const} */ (["acceptanceCriteria", "nonGoals", "taskDrafts", "dependencies", "risks", "labels"])) {
    const list = query(`#view-${field}`, HTMLUListElement);
    list.replaceChildren();
    const values = state.selected[field];
    if (values.length === 0) {
      const empty = document.createElement("li");
      empty.className = "field-empty";
      empty.textContent = "尚未填写";
      list.append(empty);
    } else {
      for (const value of values) {
        const item = document.createElement("li");
        item.textContent = value;
        list.append(item);
      }
    }
  }
}

function renderLifecycleActions() {
  elements.archiveRequirement.hidden = !state.actions.canArchive;
  elements.acceptExternal.hidden = !state.actions.canAcceptExternal;
  elements.transitionActions.replaceChildren();
  const readyAction = state.actions.transitions.find((action) => action.to === "ready");
  elements.readyMissing.hidden = !readyAction;
  if (readyAction) {
    elements.readyMissing.textContent = readyAction.missingFields.length
      ? `进入 ready 前仍需补齐：${readyAction.missingFields.map((field) => fieldLabels[field] || field).join("、")}。`
      : "所有 ready 字段已齐备，等待用户确认。";
  }

  for (const action of state.actions.transitions) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = action.to === "ready" ? "button primary" : "button secondary";
    button.textContent = action.to === "done" ? "确认进入 done" : action.to === "ready" ? "确认进入 ready" : action.kind === "backward" ? `退回 ${action.to}` : `进入 ${action.to}`;
    button.disabled = action.missingFields.length > 0;
    button.addEventListener("click", async () => {
      if (action.requiresConfirmation) {
        showDialog(action.to === "done" ? elements.doneDialog : elements.readyDialog);
        return;
      }
      let reason = `HTML 工作台进入 ${action.to}`;
      if (action.requiresReason) {
        const input = window.prompt("请输入回退原因；事件历史会保留这条原因。", "");
        if (input === null || !input.trim()) return;
        reason = input.trim();
      }
      button.disabled = true;
      await performTransition(action.to, false, reason);
    });
    elements.transitionActions.append(button);
  }
}

function renderTasks() {
  if (!state.selected) {
    elements.taskList.replaceChildren();
    elements.materializeTasks.hidden = true;
    elements.toggleBlock.hidden = true;
    return;
  }
  const { tasks, taskDrafts, state: requirementState, blocked } = state.selected;
  elements.materializeTasks.hidden = !(requirementState === "ready" && tasks.length === 0 && taskDrafts.length > 0);
  elements.toggleBlock.hidden = false;
  elements.toggleBlock.textContent = blocked ? "解除阻塞" : "标记阻塞";
  elements.taskList.replaceChildren();
  if (tasks.length === 0) {
    const empty = document.createElement("p");
    empty.className = "field-empty";
    empty.textContent = "尚未创建执行任务";
    elements.taskList.append(empty);
  }
  for (const task of tasks) {
    const item = document.createElement("div");
    item.className = "task-item";
    item.dataset.taskId = task.id;
    const title = document.createElement("strong");
    title.textContent = task.title;
    const stateLabel = document.createElement("label");
    stateLabel.textContent = "状态";
    const select = document.createElement("select");
    select.dataset.taskState = task.id;
    for (const value of state.taskStates) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = value;
      option.selected = task.state === value;
      select.append(option);
    }
    select.addEventListener("change", () => updateTask(task.id, { state: select.value }));
    stateLabel.append(select);
    const assigneeLabel = document.createElement("label");
    assigneeLabel.textContent = "执行者";
    const assignee = document.createElement("input");
    assignee.value = task.assignee;
    assignee.dataset.taskAssignee = task.id;
    assignee.addEventListener("change", () => updateTask(task.id, { assignee: assignee.value }));
    assigneeLabel.append(assignee);
    item.append(title, stateLabel, assigneeLabel);
    elements.taskList.append(item);
  }
}

/** @param {string} taskId @param {Record<string, string>} changes */
async function updateTask(taskId, changes) {
  if (!state.selected) return;
  state.taskUpdating = true;
  setTaskControlsDisabled(true);
  try {
    await request(`/api/requirements/${state.selected.id}/tasks/${taskId}`, {
      method: "PATCH",
      body: JSON.stringify({ ...changes, expectedRevision: state.selected.revision, actor: "user", reason: "HTML 更新任务" }),
    });
    await refresh(state.selected.id);
    showToast(`${taskId} 已更新`);
  } catch (error) {
    showAppError(error);
  } finally {
    state.taskUpdating = false;
    setTaskControlsDisabled(false);
  }
}

/** @param {boolean} disabled */
function setTaskControlsDisabled(disabled) {
  for (const control of document.querySelectorAll("#task-list select, #task-list input, #materialize-tasks, #task-add-form button, #task-add-form input, #toggle-block")) {
    /** @type {HTMLButtonElement | HTMLInputElement | HTMLSelectElement} */ (control).disabled = disabled;
  }
}

/**
 * @param {string} to
 * @param {boolean} confirmed
 * @param {string} reason
 * @returns {Promise<boolean>}
 */
async function performTransition(to, confirmed, reason) {
  if (!state.selected) return false;
  const id = state.selected.id;
  try {
    const { requirement } = await request(`/api/requirements/${id}/transitions`, {
      method: "POST",
      body: JSON.stringify({ to, expectedRevision: state.selected.revision, actor: "user", confirmed, reason }),
    });
    await refresh(requirement.id);
    showToast(to === "done" ? "用户已确认 done" : to === "ready" ? "用户已确认 ready" : `需求已进入 ${to}`);
    return true;
  } catch (error) {
    showAppError(error);
    return false;
  }
}

/** @returns {Promise<boolean>} */
async function archiveSelected() {
  if (!state.selected) return false;
  const id = state.selected.id;
  try {
    await request(`/api/requirements/${id}/archive`, {
      method: "POST",
      body: JSON.stringify({
        expectedRevision: state.selected.revision,
        actor: "user",
        reason: query("#archive-reason", HTMLTextAreaElement).value.trim(),
      }),
    });
    await refresh();
    showToast(`${id} 已归档，历史仍可查询`);
    return true;
  } catch (error) {
    showAppError(error);
    return false;
  }
}

function renderEvidence() {
  elements.evidenceList.replaceChildren();
  if (state.evidence.length === 0) {
    const empty = document.createElement("p");
    empty.className = "field-empty";
    empty.textContent = "还没有交付证据。可以关联提交、人工验证或 Agent 摘要。";
    elements.evidenceList.append(empty);
    return;
  }
  for (const evidence of state.evidence) {
    const item = document.createElement("article");
    item.className = "evidence-item";
    item.dataset.evidenceType = evidence.type;
    const header = document.createElement("div");
    header.className = "evidence-header";
    const badge = document.createElement("span");
    badge.className = "signal-badge";
    badge.textContent = evidence.type === "agent-summary" ? "Agent 自述" : evidence.type === "github-pr" ? "远程平台 PR" : evidence.type;
    header.append(badge);
    const title = document.createElement("strong");
    title.textContent = evidence.type === "git"
      ? `${String(evidence.sha).slice(0, 8)} · ${String(evidence.title)}`
      : evidence.type === "manual"
        ? String(evidence.note)
        : evidence.type === "test"
          ? String(evidence.command)
          : evidence.type === "github-pr"
            ? `PR #${String(evidence.prNumber)} · ${String(evidence.title)}`
            : String(evidence.goal);
    const task = document.createElement("div");
    task.className = "event-meta";
    task.textContent = evidence.taskId ? `关联 ${evidence.taskId}` : "关联需求";
    item.append(header, title, task);
    if (evidence.type === "test") {
      const result = document.createElement("p");
      result.className = "event-meta";
      result.textContent = `${String(evidence.result)} · ${Array.isArray(evidence.criteria) ? evidence.criteria.join(", ") : ""} · ${String(evidence.logPath)}`;
      item.append(result);
    }
    if (evidence.type === "github-pr") {
      const result = document.createElement("p");
      result.className = "event-meta";
      result.textContent = `${String(evidence.prState)} · ${String(evidence.result)} · 刷新于 ${formatTime(String(evidence.refreshedAt || evidence.createdAt))}`;
      item.append(result);
    }
    if (typeof evidence.url === "string") {
      const link = document.createElement("a");
      link.className = "evidence-link";
      link.href = String(evidence.url);
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "打开证据链接";
      item.append(link);
    }
    const time = document.createElement("time");
    const timestamp = evidence.type === "git" ? evidence.committedAt : evidence.createdAt;
    time.dateTime = String(timestamp);
    time.textContent = formatTime(String(timestamp));
    item.append(time);
    elements.evidenceList.append(item);
  }
}

function renderEvents() {
  elements.activityEmpty.hidden = state.events.length !== 0;
  elements.activityEmpty.textContent = state.selected ? "这条需求还没有事件。" : "选择需求后读取它的事件历史。";
  elements.eventList.replaceChildren();
  for (const event of [...state.events].reverse()) {
    const item = document.createElement("li");
    item.className = "event-item";
    item.dataset.eventType = event.type;
    const type = document.createElement("div");
    type.className = "event-type";
    type.textContent = event.type;
    const title = document.createElement("div");
    title.className = "event-title";
    /** @type {Record<string, string>} */
    const eventTitles = {
      "requirement.created": "需求已创建",
      "requirement.updated": "需求已修订",
      "requirement.archived": "需求已归档",
      "requirement.imported": "已从 GitHub 导入",
      "requirement.external-accepted": "已接受外部修订",
      "tasks.materialized": "任务草案已生成并分配",
      "task.created": "任务已创建",
      "task.updated": "任务已更新",
      "requirement.blocked": "需求已阻塞",
      "requirement.unblocked": "阻塞已解除",
      "evidence.added": "证据已加入交付链",
      "evidence.refreshed": "远程证据已刷新",
      "verification.recorded": "验证跟进已记录",
      "feedback.added": "反馈已记录",
      "feedback.confirmed": "反馈分类已确认",
      "requirement.reopened": "需求已重开",
      "requirement.linked": "已关联新需求",
      "requirement.published": "已发布到 GitHub",
      "requirement.synced": "已同步到 GitHub",
      "feedback.synced": "已同步 GitHub 评论",
    };
    title.textContent = event.type === "requirement.transitioned"
      ? `状态迁移：${event.data?.from || "未知"} → ${event.data?.to || "未知"}`
      : eventTitles[event.type] || "需求已修订";
    const meta = document.createElement("div");
    meta.className = "event-meta";
    meta.textContent = `${event.actor} · 修订 ${event.revision} · ${formatTime(event.at)}`;
    item.append(type, title, meta);
    if (event.reason) {
      const reason = document.createElement("p");
      reason.className = "event-reason";
      reason.textContent = event.reason;
      item.append(reason);
    }
    elements.eventList.append(item);
  }
}

/** @param {HTMLDialogElement} dialog */
function showDialog(dialog) {
  dialog.classList.remove("is-closing");
  dialog.showModal();
}

function openCreateDialog() {
  elements.createError.hidden = true;
  showDialog(elements.createDialog);
  query("#create-title-input", HTMLInputElement).focus();
}

/** @param {HTMLDialogElement} dialog */
function closeDialog(dialog) {
  if (!dialog.open) return;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    dialog.close();
    return;
  }
  dialog.classList.add("is-closing");
  setTimeout(() => {
    dialog.classList.remove("is-closing");
    dialog.close();
  }, 150);
}

function closeCreateDialog() {
  closeDialog(elements.createDialog);
}

async function openGithubDialog() {
  showDialog(elements.githubDialog);
  await loadGithubIssues();
}

async function loadGithubIssues() {
  elements.githubLoading.hidden = false;
  elements.githubError.hidden = true;
  elements.confirmGithub.disabled = true;
  elements.githubOptions.replaceChildren();
  try {
    const { issues } = await request("/api/github/issues");
    for (const issue of issues) {
      const label = document.createElement("label");
      label.className = "github-option";
      label.dataset.githubNumber = String(issue.number);
      const input = document.createElement("input");
      input.type = "radio";
      input.name = "github-issue";
      input.value = String(issue.number);
      input.addEventListener("change", () => { elements.confirmGithub.disabled = false; });
      const number = document.createElement("span");
      number.className = "github-number";
      number.textContent = `#${issue.number}`;
      const title = document.createElement("span");
      title.className = "github-title";
      title.textContent = issue.title;
      const meta = document.createElement("span");
      meta.className = "github-meta";
      meta.textContent = issue.imported ? `${issue.state} · 已导入` : issue.state;
      label.append(input, number, title, meta);
      elements.githubOptions.append(label);
    }
    if (issues.length === 0) {
      const empty = document.createElement("p");
      empty.textContent = "远程仓库没有可导入的 Issues。";
      elements.githubOptions.append(empty);
    }
  } catch (error) {
    elements.githubError.textContent = `读取失败：${toUiError(error).message}。请检查网络或 gh 登录状态后重试。`;
    elements.githubError.hidden = false;
  } finally {
    elements.githubLoading.hidden = true;
  }
}

/** @param {unknown} error */
function showAppError(error) {
  elements.appErrorMessage.textContent = `：${toUiError(error).message || "本地服务没有响应"}`;
  elements.appError.hidden = false;
}

/** @param {string} message */
function showToast(message) {
  clearTimeout(toastTimer);
  elements.toast.textContent = message;
  elements.toast.hidden = false;
  document.body.classList.remove("app-saved");
  void document.body.offsetWidth;
  document.body.classList.add("app-saved");
  toastTimer = setTimeout(() => {
    elements.toast.hidden = true;
    document.body.classList.remove("app-saved");
  }, 4_000);
}

/** @param {string} value */
function formatTime(value) {
  return new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "medium" }).format(new Date(value));
}

/** @param {FormData} form @param {string} field */
function formLines(form, field) {
  const value = form.get(field);
  return typeof value === "string" ? value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean) : [];
}

/** @param {unknown} value @returns {UiError} */
function toUiError(value) {
  return value instanceof Error ? value : new Error(String(value));
}

/** @type {any} */
let previewedSummary = null;

/** @param {HTMLSelectElement} select */
function fillTaskOptions(select) {
  select.replaceChildren();
  if (!state.selected || state.selected.tasks.length === 0) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = "需求整体";
    select.append(option);
    return;
  }
  for (const task of state.selected.tasks) {
    const option = document.createElement("option");
    option.value = task.id;
    option.textContent = `${task.id} · ${task.title}`;
    select.append(option);
  }
}

/** @param {HTMLElement} container */
function fillCriteria(container) {
  container.replaceChildren();
  if (!state.selected) return;
  for (const criterion of state.criteria) {
    const id = criterion.id;
    const label = document.createElement("label");
    label.className = "criteria-option";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = true;
    input.dataset.criterion = id;
    const text = document.createElement("span");
    text.textContent = `${id} · ${criterion.text}`;
    label.append(input, text);
    container.append(label);
  }
}

/** @param {string} selector */
function selectedCriteria(selector) {
  return [...document.querySelectorAll(`${selector} input:checked`)].map((input) => /** @type {HTMLInputElement} */ (input).dataset.criterion);
}

/** @param {string} id */
async function runTest(id) {
  if (!state.selected) return;
  elements.confirmTest.disabled = true;
  elements.testError.hidden = true;
  try {
    await request(`/api/requirements/${id}/tests`, {
      method: "POST",
      body: JSON.stringify({
        command: query("#test-command", HTMLInputElement).value,
        args: query("#test-args", HTMLTextAreaElement).value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean),
        criteria: selectedCriteria("#test-criteria"),
        timeoutMs: Number(query("#test-timeout", HTMLInputElement).value),
        expectedRevision: state.selected.revision,
        actor: "user",
      }),
    });
    closeDialog(elements.testDialog);
    await refresh(id);
    showToast("测试已执行并写入证据链");
  } catch (error) {
    elements.testError.textContent = `测试执行失败：${toUiError(error).message}。输入已保留。`;
    elements.testError.hidden = false;
  } finally {
    elements.confirmTest.disabled = false;
  }
}

/** @param {HTMLDialogElement} dialog @param {HTMLSelectElement} taskSelect */
function openEvidenceDialog(dialog, taskSelect) {
  fillTaskOptions(taskSelect);
  showDialog(dialog);
}

/** @param {string} id */
async function addGitEvidence(id) {
  if (!state.selected) return;
  const sha = query("#git-sha", HTMLInputElement).value.trim();
  const taskId = query("#git-task", HTMLSelectElement).value;
  try {
    await request(`/api/requirements/${id}/evidence/git`, {
      method: "POST",
      body: JSON.stringify({ sha: sha || undefined, taskId: taskId || undefined, expectedRevision: state.selected.revision, actor: "user" }),
    });
    closeDialog(elements.gitDialog);
    await refresh(id);
    showToast("Git 提交已加入证据链");
  } catch (error) {
    showAppError(error);
  }
}

/** @param {string} id */
async function addManualEvidence(id) {
  if (!state.selected) return;
  try {
    await request(`/api/requirements/${id}/evidence/manual`, {
      method: "POST",
      body: JSON.stringify({
        note: query("#manual-note", HTMLTextAreaElement).value,
        url: query("#manual-url", HTMLInputElement).value.trim() || undefined,
        result: query("#manual-result", HTMLSelectElement).value,
        criteria: selectedCriteria("#manual-criteria"),
        taskId: query("#manual-task", HTMLSelectElement).value || undefined,
        expectedRevision: state.selected.revision,
        actor: "user",
      }),
    });
    closeDialog(elements.manualDialog);
    await refresh(id);
    showToast("人工验证已加入证据链");
  } catch (error) {
    showAppError(error);
  }
}

function agentSummaryInput() {
  return {
    goal: query("#agent-goal", HTMLInputElement).value,
    actions: query("#agent-actions", HTMLTextAreaElement).value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean),
    results: query("#agent-results", HTMLTextAreaElement).value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean),
    openItems: query("#agent-open-items", HTMLTextAreaElement).value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean),
  };
}

function renderFeedback() {
  const requirement = state.selected;
  if (!requirement) return;
  const syncCommentsButton = query("#sync-github-comments", HTMLButtonElement);
  syncCommentsButton.hidden = !requirement.remote;
  const syncMeta = query("#comment-sync-meta", HTMLElement);
  const lastSynced = /** @type {{lastCommentSyncedAt?: string} | null} */ (requirement.remote)?.lastCommentSyncedAt;
  syncMeta.hidden = !lastSynced;
  syncMeta.textContent = lastSynced ? `上次评论同步：${formatTime(lastSynced)}` : "";
  const banner = query("#reopened-banner", HTMLElement);
  banner.hidden = !requirement.reopened;
  banner.textContent = requirement.reopened ? `已重开：${requirement.reopenedReason || "缺陷反馈触发重开"}` : "";

  const relatedList = query("#related-list", HTMLElement);
  relatedList.replaceChildren();
  for (const link of requirement.relatedRequirements || []) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button secondary related-link";
    button.textContent = `${link.relation}: ${link.id}`;
    button.addEventListener("click", () => selectRequirement(link.id));
    relatedList.append(button);
  }

  const list = query("#feedback-list", HTMLElement);
  list.replaceChildren();
  const items = requirement.feedback || [];
  if (items.length === 0) {
    const empty = document.createElement("p");
    empty.className = "field-empty";
    empty.textContent = "暂无反馈记录。";
    list.append(empty);
    return;
  }
  for (const item of items) {
    const card = document.createElement("article");
    card.className = "evidence-item";
    card.dataset.feedbackId = item.id;
    const header = document.createElement("div");
    header.className = "evidence-header";
    const badge = document.createElement("span");
    badge.className = "signal-badge";
    badge.textContent = item.classification;
    header.append(badge);
    if (item.suggestedClassification) {
      const suggested = document.createElement("span");
      suggested.className = "label-badge";
      suggested.textContent = `建议: ${item.suggestedClassification}`;
      header.append(suggested);
    }
    if (item.untrusted) {
      const untrusted = document.createElement("span");
      untrusted.className = "label-badge";
      untrusted.textContent = "不可信外部数据";
      header.append(untrusted);
    }
    const meta = document.createElement("div");
    meta.className = "event-meta";
    meta.textContent = `${item.source} · ${item.author} · ${formatTime(item.remoteCreatedAt || item.createdAt)}${item.syncedAt ? ` · 同步于 ${formatTime(item.syncedAt)}` : ""}`;
    const body = document.createElement("p");
    body.textContent = item.body;
    card.append(header, meta, body);
    if (item.remoteUrl) {
      const link = document.createElement("a");
      link.className = "evidence-link";
      link.href = item.remoteUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "查看原评论";
      card.append(link);
    }
    if (item.classification === "unclassified") {
      const confirmButton = document.createElement("button");
      confirmButton.type = "button";
      confirmButton.className = "button secondary";
      confirmButton.dataset.confirmFeedback = item.id;
      confirmButton.textContent = "确认分类";
      confirmButton.addEventListener("click", () => {
        state.pendingFeedbackId = item.id;
        query("#feedback-classification", HTMLSelectElement).value = item.suggestedClassification || "discussion";
        query("#feedback-target-state", HTMLSelectElement).value = "review";
        query("#feedback-new-title", HTMLInputElement).value = "";
        query("#feedback-reason", HTMLTextAreaElement).value = "";
        showDialog(query("#feedback-dialog", HTMLDialogElement));
      });
      card.append(confirmButton);
    } else if (item.relatedRequirementId) {
      const jump = document.createElement("button");
      jump.type = "button";
      jump.className = "button secondary";
      jump.textContent = `查看关联需求 ${item.relatedRequirementId}`;
      jump.addEventListener("click", () => selectRequirement(item.relatedRequirementId || ""));
      card.append(jump);
    }
    list.append(card);
  }
}

query("#sync-github-comments", HTMLButtonElement).addEventListener("click", async () => {
  if (!state.selected) return;
  try {
    const result = await request(`/api/requirements/${state.selected.id}/github/comments/sync`, { method: "POST" });
    await refresh(state.selected.id);
    showToast(result.imported.length ? `已同步 ${result.imported.length} 条新评论` : "没有新的 GitHub 评论");
  } catch (error) {
    showAppError(error);
  }
});

query("#feedback-add-form", HTMLFormElement).addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!state.selected) return;
  const bodyInput = query("#feedback-body", HTMLInputElement);
  const suggestInput = query("#feedback-suggest", HTMLSelectElement);
  try {
    await request(`/api/requirements/${state.selected.id}/feedback`, {
      method: "POST",
      body: JSON.stringify({
        body: bodyInput.value,
        suggestedClassification: suggestInput.value || undefined,
        expectedRevision: state.selected.revision,
        actor: "user",
      }),
    });
    bodyInput.value = "";
    suggestInput.value = "";
    await refresh(state.selected.id);
    showToast("反馈已添加（未分类）");
  } catch (error) {
    showAppError(error);
  }
});

query("#cancel-feedback", HTMLButtonElement).addEventListener("click", () => closeDialog(query("#feedback-dialog", HTMLDialogElement)));
query("#confirm-feedback", HTMLButtonElement).addEventListener("click", async () => {
  if (!state.selected || !state.pendingFeedbackId) return;
  const classification = query("#feedback-classification", HTMLSelectElement).value;
  const targetState = query("#feedback-target-state", HTMLSelectElement).value;
  const title = query("#feedback-new-title", HTMLInputElement).value.trim();
  const reason = query("#feedback-reason", HTMLTextAreaElement).value.trim();
  try {
    const result = await request(`/api/requirements/${state.selected.id}/feedback/${state.pendingFeedbackId}/confirm`, {
      method: "POST",
      body: JSON.stringify({
        classification,
        ...(classification === "defect" ? { targetState } : {}),
        ...(classification === "new-scope" && title ? { title } : {}),
        reason,
        expectedRevision: state.selected.revision,
        actor: "user",
        confirmed: true,
      }),
    });
    closeDialog(query("#feedback-dialog", HTMLDialogElement));
    await refresh(state.selected.id);
    showToast(result.createdRequirement ? `已创建关联需求 ${result.createdRequirement.id}` : "反馈分类已确认");
  } catch (error) {
    showAppError(error);
  }
});

query("#publish-github", HTMLButtonElement).addEventListener("click", async () => {
  if (!state.selected) return;
  const dialog = query("#publish-dialog", HTMLDialogElement);
  const previewBox = query("#publish-preview", HTMLElement);
  const sensitiveBox = query("#publish-sensitive", HTMLElement);
  const driftBox = query("#publish-drift", HTMLElement);
  const overwriteLabel = query("#publish-overwrite-label", HTMLElement);
  const overwriteInput = query("#publish-overwrite-drift", HTMLInputElement);
  const errorBox = query("#publish-error", HTMLElement);
  errorBox.hidden = true;
  driftBox.hidden = true;
  overwriteLabel.hidden = true;
  overwriteInput.checked = false;
  sensitiveBox.textContent = "正在计算发布差异与脱敏预览…";
  previewBox.textContent = "";
  showDialog(dialog);
  try {
    const preview = await request(`/api/requirements/${state.selected.id}/github/preview`);
    sensitiveBox.textContent = `${preview.action} · 本地状态 ${preview.mapping.localState} → 远程 ${preview.mapping.remoteState} · ${preview.sensitiveFindings.message}`;
    const diffHeader = preview.diff?.remoteTitle
      ? `远程标题: ${preview.diff.remoteTitle}\n本地标题: ${preview.payload.title}\n标题变更: ${preview.diff.titleChanged ? "是" : "否"} · 正文变更: ${preview.diff.bodyChanged ? "是" : "否"}\n---\n`
      : `新建标题: ${preview.payload.title}\n---\n`;
    previewBox.textContent = `${diffHeader}${preview.payload.body}`;
    if (preview.drift) {
      driftBox.hidden = false;
      overwriteLabel.hidden = false;
    }
  } catch (error) {
    errorBox.hidden = false;
    errorBox.textContent = error instanceof Error ? error.message : String(error);
  }
});

query("#cancel-publish", HTMLButtonElement).addEventListener("click", () => closeDialog(query("#publish-dialog", HTMLDialogElement)));
query("#confirm-publish", HTMLButtonElement).addEventListener("click", async () => {
  if (!state.selected) return;
  const dialog = query("#publish-dialog", HTMLDialogElement);
  const errorBox = query("#publish-error", HTMLElement);
  errorBox.hidden = true;
  try {
    const result = await request(`/api/requirements/${state.selected.id}/github/publish`, {
      method: "POST",
      body: JSON.stringify({
        expectedRevision: state.selected.revision,
        actor: "user",
        confirmed: true,
        overwriteDrift: query("#publish-overwrite-drift", HTMLInputElement).checked,
        reason: "HTML 工作台确认发布/同步",
      }),
    });
    closeDialog(dialog);
    await refresh(state.selected.id);
    showToast(`已同步到 GitHub Issue #${result.remoteIssue.number}`);
  } catch (error) {
    errorBox.hidden = false;
    errorBox.textContent = error instanceof Error ? error.message : String(error);
  }
});

query("#pr-evidence", HTMLButtonElement).addEventListener("click", () => {
  if (!state.selected) return;
  query("#pr-number", HTMLInputElement).value = "";
  fillCriteria(query("#pr-criteria", HTMLElement));
  openEvidenceDialog(query("#pr-dialog", HTMLDialogElement), query("#pr-task", HTMLSelectElement));
});
query("#cancel-pr", HTMLButtonElement).addEventListener("click", () => closeDialog(query("#pr-dialog", HTMLDialogElement)));
query("#confirm-pr", HTMLButtonElement).addEventListener("click", async () => {
  if (!state.selected) return;
  const prNumber = Number(query("#pr-number", HTMLInputElement).value);
  try {
    await request(`/api/requirements/${state.selected.id}/evidence/pr`, {
      method: "POST",
      body: JSON.stringify({
        prNumber,
        criteria: selectedCriteria("#pr-criteria"),
        taskId: query("#pr-task", HTMLSelectElement).value || undefined,
        expectedRevision: state.selected.revision,
        actor: "user",
      }),
    });
    closeDialog(query("#pr-dialog", HTMLDialogElement));
    await refresh(state.selected.id);
    showToast(`PR #${prNumber} 证据已更新`);
  } catch (error) {
    showAppError(error);
  }
});

query("#toggle-left-pane", HTMLButtonElement).addEventListener("click", (event) => {
  const collapsed = document.body.classList.toggle("left-collapsed");
  const button = /** @type {HTMLButtonElement} */ (event.currentTarget);
  button.setAttribute("aria-expanded", String(!collapsed));
  button.textContent = collapsed ? "展开队列" : "折叠队列";
});

query("#toggle-right-pane", HTMLButtonElement).addEventListener("click", (event) => {
  const collapsed = document.body.classList.toggle("right-collapsed");
  const button = /** @type {HTMLButtonElement} */ (event.currentTarget);
  button.setAttribute("aria-expanded", String(!collapsed));
  button.textContent = collapsed ? "展开证据" : "折叠证据";
});

query("#toggle-static-bg", HTMLButtonElement).addEventListener("click", (event) => {
  const active = document.body.classList.toggle("static-bg");
  const button = /** @type {HTMLButtonElement} */ (event.currentTarget);
  button.setAttribute("aria-pressed", String(active));
  button.textContent = active ? "动态背景" : "静态背景";
});

function renderCollabStudio() {
  const requirement = state.selected;
  if (!requirement) return;
  if (state.activeStageReqId !== requirement.id) {
    state.activeStageReqId = requirement.id;
    const reqStage = requirement.stage;
    state.activeStage = reqStage === "design" || reqStage === "plan" || reqStage === "tasks" ? reqStage : "requirement";
  }
  const status = requirement.agentStatus || { state: "idle", stage: "requirement", message: "", updatedAt: "" };
  const banner = query("#agent-status-banner", HTMLElement);
  banner.dataset.agentState = status.state;
  const titleEl = query("#agent-status-title", HTMLElement);
  const msgEl = query("#agent-status-message", HTMLElement);
  titleEl.textContent = status.state === "waiting"
    ? "Agent 正在等待你的反馈"
    : status.state === "working"
      ? "Agent 正在工作中…"
      : "Agent 空闲";
  msgEl.textContent = status.message || (status.state === "waiting" ? "编辑文档或写下回复，点击下方按钮唤醒 Agent。" : "随时可以编辑文档或留言。");

  for (const tab of document.querySelectorAll("[data-stage-tab]")) {
    const el = /** @type {HTMLButtonElement} */ (tab);
    el.setAttribute("aria-selected", String(el.dataset.stageTab === state.activeStage));
  }

  const editorWrap = query("#collab-editor-wrap", HTMLElement);
  const editor = query("#collab-doc-editor", HTMLTextAreaElement);
  const docLabel = query("#collab-doc-label", HTMLElement);
  if (state.activeStage === "tasks") {
    editorWrap.hidden = true;
  } else {
    editorWrap.hidden = false;
    docLabel.textContent = state.activeStage === "requirement"
      ? "需求文档（可直接编辑 Markdown）"
      : state.activeStage === "design"
        ? "设计文档（可直接编辑 Markdown）"
        : "实施计划（可直接编辑 Markdown）";
    const docValue = state.activeStage === "requirement"
      ? requirement.problem
      : state.activeStage === "design"
        ? (requirement.designDoc || "")
        : (requirement.planDoc || "");
    if (document.activeElement !== editor) {
      editor.value = docValue;
    }
  }

  const thread = query("#collab-thread", HTMLElement);
  thread.replaceChildren();
  const messages = (requirement.collabMessages || []).filter((item) => item.stage === state.activeStage);
  if (messages.length === 0) {
    const empty = document.createElement("p");
    empty.className = "field-empty";
    empty.textContent = "当前阶段还没有协作回复。";
    thread.append(empty);
  } else {
    for (const msg of messages) {
      const card = document.createElement("div");
      card.className = "collab-message";
      card.dataset.collabId = msg.id;
      const head = document.createElement("div");
      const author = document.createElement("strong");
      author.textContent = msg.author === "user" ? "你" : "Agent";
      const badge = document.createElement("span");
      badge.className = "signal-badge";
      badge.textContent = msg.action === "approve" ? "已批准" : msg.action === "feedback" ? "反馈" : msg.action;
      head.append(author, badge);
      const body = document.createElement("p");
      body.textContent = msg.body || (msg.edits?.length ? "已直接编辑文档" : "已确认继续");
      card.append(head, body);
      thread.append(card);
    }
  }
}

for (const tab of document.querySelectorAll("[data-stage-tab]")) {
  tab.addEventListener("click", (event) => {
    const el = /** @type {HTMLButtonElement} */ (event.currentTarget);
    const next = el.dataset.stageTab;
    if (next === "requirement" || next === "design" || next === "plan" || next === "tasks") {
      state.activeStage = next;
      renderCollabStudio();
    }
  });
}

query("#collab-save-draft", HTMLButtonElement).addEventListener("click", async () => {
  if (!state.selected || state.activeStage === "tasks") return;
  const content = query("#collab-doc-editor", HTMLTextAreaElement).value;
  try {
    await request(`/api/requirements/${state.selected.id}/collab/doc`, {
      method: "PUT",
      body: JSON.stringify({ stage: state.activeStage, content, actor: "user", reason: "HTML 保存草稿" }),
    });
    await refresh(state.selected.id);
    showToast("草稿已保存（尚未唤醒 Agent）");
  } catch (error) {
    showAppError(error);
  }
});

/** @param {"feedback" | "approve"} action */
async function submitCollab(action) {
  if (!state.selected) return;
  const replyInput = query("#collab-reply-input", HTMLTextAreaElement);
  const editor = query("#collab-doc-editor", HTMLTextAreaElement);
  try {
    await request(`/api/requirements/${state.selected.id}/collab/reply`, {
      method: "POST",
      body: JSON.stringify({
        stage: state.activeStage,
        action,
        body: replyInput.value,
        ...(state.activeStage !== "tasks" ? { content: editor.value } : {}),
        actor: "user",
      }),
    });
    replyInput.value = "";
    await refresh(state.selected.id);
    showToast(action === "approve" ? "已批准并通知 Agent 进入下一阶段" : "反馈已发送给 Agent");
  } catch (error) {
    showAppError(error);
  }
}

query("#collab-send-feedback", HTMLButtonElement).addEventListener("click", () => submitCollab("feedback"));
query("#collab-approve-stage", HTMLButtonElement).addEventListener("click", () => submitCollab("approve"));

for (const id of ["#new-requirement", "#empty-create"]) {
  query(id, HTMLElement).addEventListener("click", openCreateDialog);
}
for (const id of ["#close-create", "#cancel-create"]) {
  query(id, HTMLElement).addEventListener("click", closeCreateDialog);
}
for (const dialog of [elements.createDialog, elements.readyDialog, elements.archiveDialog, elements.githubDialog, elements.gitDialog, elements.manualDialog, elements.agentDialog, elements.testDialog, elements.doneDialog]) {
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeDialog(dialog);
  });
}
query("#retry", HTMLElement).addEventListener("click", () => refresh());
query("#reindex", HTMLElement).addEventListener("click", async (event) => {
  const button = /** @type {HTMLButtonElement} */ (event.currentTarget);
  button.disabled = true;
  try {
    await request("/api/reindex", { method: "POST", body: "{}" });
    await refresh();
    showToast("已从事实源重建派生索引");
  } catch (error) {
    showAppError(error);
  } finally {
    button.disabled = false;
  }
});

query("#import-github", HTMLElement).addEventListener("click", openGithubDialog);
query("#cancel-github", HTMLElement).addEventListener("click", () => closeDialog(elements.githubDialog));
query("#retry-github", HTMLElement).addEventListener("click", loadGithubIssues);
elements.confirmGithub.addEventListener("click", async () => {
  const selected = query('input[name="github-issue"]:checked', HTMLInputElement);
  elements.confirmGithub.disabled = true;
  elements.githubError.hidden = true;
  try {
    const result = await request("/api/github/import", {
      method: "POST",
      body: JSON.stringify({ number: Number(selected.value) }),
    });
    closeDialog(elements.githubDialog);
    await refresh(result.requirement.id);
    showToast(result.duplicate ? `${result.requirement.id} 已存在，未重复导入` : `${result.requirement.id} 已导入到 inbox`);
  } catch (error) {
    elements.githubError.textContent = `导入失败：${toUiError(error).message}。选择已保留，请修复问题后重试。`;
    elements.githubError.hidden = false;
  } finally {
    elements.confirmGithub.disabled = false;
  }
});

query("#git-evidence", HTMLElement).addEventListener("click", () => openEvidenceDialog(elements.gitDialog, query("#git-task", HTMLSelectElement)));
query("#manual-evidence", HTMLElement).addEventListener("click", () => {
  fillCriteria(query("#manual-criteria", HTMLElement));
  openEvidenceDialog(elements.manualDialog, query("#manual-task", HTMLSelectElement));
});
query("#agent-evidence", HTMLElement).addEventListener("click", () => openEvidenceDialog(elements.agentDialog, query("#agent-task", HTMLSelectElement)));
elements.confirmGit.addEventListener("click", () => {
  if (state.selected) addGitEvidence(state.selected.id);
});
elements.confirmManual.addEventListener("click", () => {
  if (state.selected) addManualEvidence(state.selected.id);
});
query("#cancel-git", HTMLElement).addEventListener("click", () => closeDialog(elements.gitDialog));
query("#cancel-manual", HTMLElement).addEventListener("click", () => closeDialog(elements.manualDialog));
query("#cancel-agent", HTMLElement).addEventListener("click", () => closeDialog(elements.agentDialog));
elements.previewAgent.addEventListener("click", async () => {
  try {
    const { redacted } = await request("/api/redact", { method: "POST", body: JSON.stringify(agentSummaryInput()) });
    previewedSummary = redacted;
    elements.agentPreview.textContent = JSON.stringify(redacted, null, 2);
    elements.agentPreview.hidden = false;
    elements.confirmAgent.disabled = false;
  } catch (error) {
    showAppError(error);
  }
});
elements.confirmAgent.addEventListener("click", async () => {
  if (!state.selected || !previewedSummary) return;
  elements.confirmAgent.disabled = true;
  try {
    await request(`/api/requirements/${state.selected.id}/evidence/agent-summary`, {
      method: "POST",
      body: JSON.stringify({
        ...previewedSummary,
        confirmed: true,
        taskId: query("#agent-task", HTMLSelectElement).value || undefined,
        expectedRevision: state.selected.revision,
        actor: "agent",
      }),
    });
    closeDialog(elements.agentDialog);
    previewedSummary = null;
    elements.agentPreview.hidden = true;
    await refresh(state.selected.id);
    showToast("Agent 自述摘要已脱敏并加入证据链");
  } catch (error) {
    showAppError(error);
  } finally {
    elements.confirmAgent.disabled = false;
  }
});

query("#test-evidence", HTMLElement).addEventListener("click", () => {
  fillCriteria(query("#test-criteria", HTMLElement));
  showDialog(elements.testDialog);
});
elements.confirmTest.addEventListener("click", () => {
  if (state.selected) runTest(state.selected.id);
});
query("#cancel-test", HTMLElement).addEventListener("click", () => closeDialog(elements.testDialog));
query("#cancel-done", HTMLElement).addEventListener("click", () => closeDialog(elements.doneDialog));
elements.confirmDone.addEventListener("click", async () => {
  elements.confirmDone.disabled = true;
  const succeeded = await performTransition("done", true, "验收标准已有通过测试");
  if (succeeded) closeDialog(elements.doneDialog);
  elements.confirmDone.disabled = false;
});

elements.materializeTasks.addEventListener("click", async () => {
  if (!state.selected) return;
  elements.materializeTasks.disabled = true;
  try {
    await request(`/api/requirements/${state.selected.id}/tasks/materialize`, {
      method: "POST",
      body: JSON.stringify({ expectedRevision: state.selected.revision, actor: "user", assignee: "agent" }),
    });
    await refresh(state.selected.id);
    showToast("任务草案已生成并分配给 Agent");
  } catch (error) {
    showAppError(error);
  } finally {
    elements.materializeTasks.disabled = false;
  }
});

elements.taskAddForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!state.selected) return;
  const button = /** @type {HTMLButtonElement | null} */ (event.submitter);
  if (button) button.disabled = true;
  try {
    await request(`/api/requirements/${state.selected.id}/tasks`, {
      method: "POST",
      body: JSON.stringify({
        title: elements.taskTitle.value,
        assignee: elements.taskAssignee.value,
        expectedRevision: state.selected.revision,
        actor: "user",
        reason: "HTML 添加任务",
      }),
    });
    elements.taskTitle.value = "";
    await refresh(state.selected.id);
    showToast("新任务已加入执行队列");
  } catch (error) {
    showAppError(error);
  } finally {
    if (button) button.disabled = false;
  }
});

elements.toggleBlock.addEventListener("click", async () => {
  if (!state.selected) return;
  const blocked = !state.selected.blocked;
  let reason = blocked ? window.prompt("请输入阻塞原因", "") : "用户解除阻塞";
  if (reason === null || (blocked && !reason.trim())) return;
  try {
    await request(`/api/requirements/${state.selected.id}/block`, {
      method: "POST",
      body: JSON.stringify({ blocked, expectedRevision: state.selected.revision, actor: "user", reason }),
    });
    await refresh(state.selected.id);
    showToast(blocked ? "已标记阻塞并更新 next" : "已解除阻塞并更新 next");
  } catch (error) {
    showAppError(error);
  }
});

elements.nextAction.addEventListener("click", () => {
  if (elements.nextAction.dataset.requirementId) selectRequirement(elements.nextAction.dataset.requirementId);
});

elements.filterForm.addEventListener("submit", (event) => {
  event.preventDefault();
  state.filters = {
    q: elements.filterQ.value.trim(),
    state: elements.filterState.value,
    label: elements.filterLabel.value.trim(),
    followUp: elements.filterFollowUp.value,
    blocked: elements.filterBlocked.checked,
  };
  refresh();
});

elements.createForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  elements.createError.hidden = true;
  elements.submitCreate.disabled = true;
  elements.submitCreate.textContent = "正在创建…";
  const form = new FormData(elements.createForm);
  try {
    const { requirement } = await request("/api/requirements", {
      method: "POST",
      body: JSON.stringify({ title: form.get("title"), problem: form.get("problem"), actor: "user" }),
    });
    closeCreateDialog();
    elements.createForm.reset();
    await refresh(requirement.id);
    showToast(`${requirement.id} 已写入本地事实源`);
  } catch (error) {
    elements.createError.textContent = `创建失败：${toUiError(error).message}。输入已保留，请修正后重试。`;
    elements.createError.hidden = false;
  } finally {
    elements.submitCreate.disabled = false;
    elements.submitCreate.textContent = "创建需求";
  }
});

query("#edit-requirement", HTMLElement).addEventListener("click", () => {
  if (!state.selected) return;
  state.editing = true;
  state.editBaseRevision = state.selected.revision;
  query("#edit-title", HTMLInputElement).value = state.selected.title;
  query("#edit-problem", HTMLTextAreaElement).value = state.selected.problem;
  for (const field of /** @type {const} */ (["acceptanceCriteria", "nonGoals", "taskDrafts", "dependencies", "risks", "labels"])) {
    query(`#edit-${field}`, HTMLTextAreaElement).value = state.selected[field].join("\n");
  }
  elements.editError.hidden = true;
  elements.editForm.hidden = false;
  query("#edit-title", HTMLInputElement).focus();
});

query("#cancel-edit", HTMLElement).addEventListener("click", () => {
  state.editing = false;
  state.editBaseRevision = 0;
  elements.editForm.hidden = true;
});

elements.archiveRequirement.addEventListener("click", () => {
  showDialog(elements.archiveDialog);
  query("#archive-reason", HTMLTextAreaElement).focus();
});
elements.acceptExternal.addEventListener("click", async () => {
  if (!state.selected) return;
  elements.acceptExternal.disabled = true;
  try {
    const { requirement } = await request(`/api/requirements/${state.selected.id}/accept`, {
      method: "POST",
      body: JSON.stringify({ expectedRevision: state.selected.revision, actor: "user", reason: "已审阅并接受外部修订" }),
    });
    await refresh(requirement.id);
    showToast(`已接受外部内容，当前修订 ${requirement.revision}`);
  } catch (error) {
    showAppError(error);
  } finally {
    elements.acceptExternal.disabled = false;
  }
});
query("#cancel-ready", HTMLElement).addEventListener("click", () => closeDialog(elements.readyDialog));
query("#cancel-archive", HTMLElement).addEventListener("click", () => closeDialog(elements.archiveDialog));
elements.confirmReady.addEventListener("click", async () => {
  elements.confirmReady.disabled = true;
  const succeeded = await performTransition("ready", true, "字段完整，用户确认可以执行");
  if (succeeded) closeDialog(elements.readyDialog);
  elements.confirmReady.disabled = false;
});
elements.confirmArchive.addEventListener("click", async () => {
  elements.confirmArchive.disabled = true;
  const succeeded = await archiveSelected();
  if (succeeded) closeDialog(elements.archiveDialog);
  elements.confirmArchive.disabled = false;
});

elements.editForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!state.selected) return;
  elements.editError.hidden = true;
  elements.saveEdit.disabled = true;
  elements.saveEdit.textContent = "正在保存…";
  const form = new FormData(elements.editForm);
  try {
    const { requirement } = await request(`/api/requirements/${state.selected.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        title: form.get("title"),
        problem: form.get("problem"),
        acceptanceCriteria: formLines(form, "acceptanceCriteria"),
        nonGoals: formLines(form, "nonGoals"),
        taskDrafts: formLines(form, "taskDrafts"),
        dependencies: formLines(form, "dependencies"),
        risks: formLines(form, "risks"),
        labels: formLines(form, "labels"),
        expectedRevision: state.editBaseRevision,
        actor: "user",
        reason: "HTML 工作台修订",
      }),
    });
    state.editing = false;
    state.editBaseRevision = 0;
    await refresh(requirement.id);
    showToast(`已保存修订 ${requirement.revision}`);
  } catch (error) {
    const uiError = toUiError(error);
    elements.editError.textContent = uiError.code === "REVISION_CONFLICT"
      ? "保存失败：需求已被其他入口更新。当前输入已保留，请重新读取后再合并修改。"
      : `保存失败：${uiError.message}。当前输入已保留。`;
    elements.editError.hidden = false;
  } finally {
    elements.saveEdit.disabled = false;
    elements.saveEdit.textContent = "保存修改";
  }
});

refresh();
startLiveSync();

function startLiveSync() {
  const events = new EventSource("/api/events");
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let refreshTimer;
  events.addEventListener("requirements.changed", () => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => refresh(), 100);
  });
  window.addEventListener("beforeunload", () => events.close());
}
