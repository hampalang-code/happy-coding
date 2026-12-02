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

/** @type {{requirements: Requirement[], selected: Requirement | null, events: RequirementEvent[], actions: RequirementActions, diagnostics: Diagnostic[], editing: boolean, editBaseRevision: number}} */
const state = {
  requirements: [],
  selected: null,
  events: [],
  actions: { canArchive: false, canAcceptExternal: false, transitions: [] },
  diagnostics: [],
  editing: false,
  editBaseRevision: 0,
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
  try {
    const [{ requirements }, { diagnostics }] = await Promise.all([
      request("/api/requirements"),
      request("/api/diagnostics"),
    ]);
    state.requirements = requirements;
    state.diagnostics = diagnostics;
    renderDiagnostics();
    const selectedId = state.requirements.some((item) => item.id === selectId) ? selectId : state.requirements[0]?.id;
    renderQueue();
    if (selectedId) await selectRequirement(selectedId);
    else {
      state.selected = null;
      state.events = [];
      state.actions = { canArchive: false, canAcceptExternal: false, transitions: [] };
      renderDetail();
      renderEvents();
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
    const [{ requirement, actions }, { events }] = await Promise.all([
      request(`/api/requirements/${id}`),
      request(`/api/requirements/${id}/events`),
    ]);
    state.selected = requirement;
    state.events = events;
    state.actions = actions;
    renderQueue();
    renderDetail();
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
    button.append(meta, title, problem);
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
  renderClarificationFields();
  renderLifecycleActions();
}

/** @type {Record<string, string>} */
const fieldLabels = {
  acceptanceCriteria: "验收标准",
  nonGoals: "非目标",
  taskDrafts: "任务草案",
  dependencies: "依赖",
  risks: "风险",
};

function renderClarificationFields() {
  if (!state.selected) return;
  for (const field of /** @type {const} */ (["acceptanceCriteria", "nonGoals", "taskDrafts", "dependencies", "risks"])) {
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
    button.textContent = action.to === "ready" ? "确认进入 ready" : action.kind === "backward" ? `退回 ${action.to}` : `进入 ${action.to}`;
    button.disabled = action.missingFields.length > 0;
    button.addEventListener("click", async () => {
      if (action.requiresConfirmation) {
        showDialog(elements.readyDialog);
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
    showToast(to === "ready" ? "用户已确认 ready" : `需求已进入 ${to}`);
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
    title.textContent = event.type === "requirement.created"
      ? "需求已创建"
      : event.type === "requirement.transitioned"
        ? `状态迁移：${event.data?.from || "未知"} → ${event.data?.to || "未知"}`
        : event.type === "requirement.archived"
          ? "需求已归档"
          : event.type === "requirement.imported" ? "已从 GitHub 导入" : "需求已修订";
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

function closeCreateDialog() {
  closeDialog(elements.createDialog);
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

for (const id of ["#new-requirement", "#empty-create"]) {
  query(id, HTMLElement).addEventListener("click", openCreateDialog);
}
for (const id of ["#close-create", "#cancel-create"]) {
  query(id, HTMLElement).addEventListener("click", closeCreateDialog);
}
for (const dialog of [elements.createDialog, elements.readyDialog, elements.archiveDialog, elements.githubDialog]) {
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
  for (const field of /** @type {const} */ (["acceptanceCriteria", "nonGoals", "taskDrafts", "dependencies", "risks"])) {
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
