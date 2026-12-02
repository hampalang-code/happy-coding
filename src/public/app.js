/**
 * @typedef {object} Requirement
 * @property {string} id
 * @property {string} title
 * @property {string} problem
 * @property {string} state
 * @property {number} revision
 * @property {string} createdAt
 * @property {string} updatedAt
 *
 * @typedef {object} RequirementEvent
 * @property {string} type
 * @property {string} actor
 * @property {number} revision
 * @property {string} at
 * @property {string} [reason]
 *
 * @typedef {Error & {code?: string}} UiError
 */

/** @type {{requirements: Requirement[], selected: Requirement | null, events: RequirementEvent[]}} */
const state = {
  requirements: [],
  selected: null,
  events: [],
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
  activityEmpty: query("#activity-empty", HTMLElement),
  eventList: query("#event-list", HTMLOListElement),
  createDialog: query("#create-dialog", HTMLDialogElement),
  createForm: query("#create-form", HTMLFormElement),
  createError: query("#create-error", HTMLElement),
  submitCreate: query("#submit-create", HTMLButtonElement),
  editForm: query("#edit-form", HTMLFormElement),
  editError: query("#edit-error", HTMLElement),
  saveEdit: query("#save-edit", HTMLButtonElement),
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
    const { requirements } = await request("/api/requirements");
    state.requirements = requirements;
    const selectedId = state.requirements.some((item) => item.id === selectId) ? selectId : state.requirements[0]?.id;
    renderQueue();
    if (selectedId) await selectRequirement(selectedId);
    else {
      state.selected = null;
      state.events = [];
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
  try {
    const [{ requirement }, { events }] = await Promise.all([
      request(`/api/requirements/${id}`),
      request(`/api/requirements/${id}/events`),
    ]);
    state.selected = requirement;
    state.events = events;
    renderQueue();
    renderDetail();
    renderEvents();
  } catch (error) {
    showAppError(error);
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
  if (!requirement) return;
  elements.detailId.textContent = requirement.id;
  elements.detailState.textContent = requirement.state;
  elements.detailTitle.textContent = requirement.title;
  elements.detailProblem.textContent = requirement.problem;
  elements.detailRevision.textContent = String(requirement.revision);
  elements.detailCreated.textContent = formatTime(requirement.createdAt);
  elements.detailUpdated.textContent = formatTime(requirement.updatedAt);
  elements.editForm.hidden = true;
  elements.editError.hidden = true;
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
    title.textContent = event.type === "requirement.created" ? "需求已创建" : "需求已修订";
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

function openCreateDialog() {
  elements.createError.hidden = true;
  elements.createDialog.classList.remove("is-closing");
  elements.createDialog.showModal();
  query("#create-title-input", HTMLInputElement).focus();
}

function closeCreateDialog() {
  if (!elements.createDialog.open) return;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    elements.createDialog.close();
    return;
  }
  elements.createDialog.classList.add("is-closing");
  setTimeout(() => {
    elements.createDialog.classList.remove("is-closing");
    elements.createDialog.close();
  }, 150);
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
elements.createDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  closeCreateDialog();
});
query("#retry", HTMLElement).addEventListener("click", () => refresh());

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
  query("#edit-title", HTMLInputElement).value = state.selected.title;
  query("#edit-problem", HTMLTextAreaElement).value = state.selected.problem;
  elements.editError.hidden = true;
  elements.editForm.hidden = false;
  query("#edit-title", HTMLInputElement).focus();
});

query("#cancel-edit", HTMLElement).addEventListener("click", () => {
  elements.editForm.hidden = true;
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
        expectedRevision: state.selected.revision,
        actor: "user",
        reason: "HTML 工作台修订",
      }),
    });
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
