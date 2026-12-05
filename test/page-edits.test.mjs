import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fetchState, openPage, postEvent, runCli, runPatch, show, startProjectServer, tempProject } from "./harness.mjs";

// The page sends an edit as an event and shows it at once; the agent mirrors it with a patch and
// then raises `agent.handled`. Until the agent has handled the event, the state must already carry
// the edit: otherwise the page's next poll shows the user their own edit undone, and whatever they
// send next carries the stale version. What is folded goes through the same gates as the agent's
// patch, and never covers what the agent records about a task's progress.

const TASKS = [
  { id: "t-1", title: "搭建列表", status: "todo" },
  { id: "t-2", title: "记录打卡", status: "todo", dependsOn: ["t-1"] },
  { id: "t-3", title: "补充复盘统计", status: "todo" },
];
const WITHOUT_T3 = TASKS.slice(0, 2);
const PRD = "## 目标\n原来的";
const EDITED_PRD = "## 目标\n改过的";

/** A project with one requirement holding this document and task list; its page talks to `server`. */
async function project(t) {
  const cwd = await tempProject(t, "happy-coding-page-edits-");
  await runPatch(cwd, { requirements: [{ id: "req-1", title: "每日习惯打卡", stage: "plan", tasks: TASKS, prd: PRD }] });
  return { cwd, server: await startProjectServer(cwd, t) };
}

/** What the page posts when the user sends or approves the task list as the one given. */
const taskEvent = (server, kind, tasks) => postEvent(server.url, {
  kind, id: "req-1", stage: "plan", tasks,
  removedTaskIds: TASKS.filter((task) => !tasks.some((kept) => kept.id === task.id)).map((task) => task.id),
});
const syncTasks = (server, tasks) => taskEvent(server, "stage.send", tasks);

/** The requirement entered in Build with a manual start: it now waits for the user. */
async function waitingForStart(t) {
  const { cwd, server } = await project(t);
  const { body } = await postEvent(server.url, { kind: "settings.change", start: "manual" });
  await runPatch(cwd, { agent: { handled: body.event.seq }, requirements: [{ id: "req-1", stage: "build" }] });
  return { cwd, server };
}

const taskIds = (req) => req.tasks.map((task) => task.id);

/**
 * The agent is busy elsewhere: it changes the state without having handled the page's event.
 * Resolves once the page has polled that, which is what used to undo the user's edit.
 */
async function pollReachesPage(ui, message = "还在忙别的，稍后处理你的修改") {
  await runPatch(ui.cwd, { agent: { message } });
  await ui.page.waitForFunction((text) => document.querySelector("#agent-status-msg")?.textContent === text, message, { timeout: 8000 });
}

// ---- 并入什么 ----

test("页面的编辑：任务清单的调整，Agent 镜像之前读取时已经在状态里", async (t) => {
  const { cwd, server } = await project(t);

  await syncTasks(server, WITHOUT_T3);

  assert.deepEqual(taskIds(await show(cwd, "req-1")), ["t-1", "t-2"]);
});

test("页面的编辑：页面上新加的任务，Agent 镜像之前读取时已经在状态里", async (t) => {
  const { cwd, server } = await project(t);

  await syncTasks(server, [...TASKS, { id: "t-4", title: "新加的任务", status: "todo" }]);

  assert.deepEqual(taskIds(await show(cwd, "req-1")), ["t-1", "t-2", "t-3", "t-4"]);
});

test("页面的编辑：文档的修改，Agent 处理之前已经在状态里", async (t) => {
  const { cwd, server } = await project(t);

  await postEvent(server.url, { kind: "stage.send", id: "req-1", stage: "prd", text: "目标再聚焦一点", content: EDITED_PRD });

  assert.equal((await show(cwd, "req-1")).prd, EDITED_PRD);
});

test("页面的编辑：批准文档的事件带的内容，同样并进去", async (t) => {
  const { cwd, server } = await project(t);

  await postEvent(server.url, { kind: "stage.approve", id: "req-1", stage: "prd", text: "", content: EDITED_PRD });

  assert.equal((await show(cwd, "req-1")).prd, EDITED_PRD);
});

test("页面的编辑：只有文档阶段的内容会并进去，别的阶段带上 content 也不并", async (t) => {
  const { cwd, server } = await project(t);
  // The thread grows with every event; nothing else about the requirement may change.
  const { thread: _before, ...before } = await show(cwd, "req-1");

  await postEvent(server.url, { kind: "stage.send", id: "req-1", stage: "grill", text: "顺便说一句", content: "不是文档的内容" });
  await postEvent(server.url, { kind: "stage.send", id: "req-1", stage: "stage", text: "", content: "这样改不了阶段" });

  const { thread: _after, ...after } = await show(cwd, "req-1");
  assert.deepEqual(after, before);
});

test("页面的编辑：批准任务清单的事件带的清单，同样并进去", async (t) => {
  const { cwd, server } = await project(t);

  await taskEvent(server, "stage.approve", WITHOUT_T3);

  assert.deepEqual(taskIds(await show(cwd, "req-1")), ["t-1", "t-2"]);
});

test("页面的编辑：否决「不适用」的事件带的清单，同样并进去", async (t) => {
  const { cwd, server } = await project(t);

  await postEvent(server.url, { kind: "task.veto", id: "req-1", stage: "build", taskId: "t-1", text: "请按 TDD 先写测试", tasks: WITHOUT_T3, removedTaskIds: ["t-3"] });

  assert.deepEqual(taskIds(await show(cwd, "req-1")), ["t-1", "t-2"]);
});

test("页面的编辑：Plan 上改的描述、验收标准、验证步骤、文件与规模并进去", async (t) => {
  const { cwd, server } = await project(t);

  await syncTasks(server, [{ ...TASKS[0], detail: "页面上写的描述", acceptance: ["能存下一条打卡"], verify: ["node --test test/store.test.mjs"], files: ["src/store.mjs"], size: "M" }, ...TASKS.slice(1)]);

  const task = (await show(cwd, "req-1")).tasks[0];
  assert.deepEqual({ detail: task.detail, acceptance: task.acceptance, verify: task.verify, files: task.files, size: task.size }, {
    detail: "页面上写的描述", acceptance: ["能存下一条打卡"], verify: ["node --test test/store.test.mjs"], files: ["src/store.mjs"], size: "M",
  });
});

test("页面的编辑：页面上改出 XL 的规模不并进去", async (t) => {
  const { cwd, server } = await project(t);

  await syncTasks(server, [{ ...TASKS[0], size: "XL" }, ...TASKS.slice(1)]);

  assert.equal("size" in (await show(cwd, "req-1")).tasks[0], false);
});

test("页面的编辑：页面上新建的需求，Agent 记录之前就能读到", async (t) => {
  const { cwd, server } = await project(t);

  await postEvent(server.url, { kind: "req.create", id: "req-2", title: "周报邮件" });

  const created = await show(cwd, "req-2");
  assert.deepEqual({ title: created.title, stage: created.stage, tasks: created.tasks }, { title: "周报邮件", stage: "grill", tasks: [] });
});

test("页面的编辑：页面上改过的标题，Agent 处理之前读取时已经是新的", async (t) => {
  const { cwd, server } = await project(t);

  await postEvent(server.url, { kind: "req.rename", id: "req-1", title: "每日习惯打卡（改）" });

  assert.equal((await show(cwd, "req-1")).title, "每日习惯打卡（改）");
});

test("页面的编辑：页面上删掉的需求，Agent 处理之前读取时已经不在，当前需求顺延", async (t) => {
  const { cwd, server } = await project(t);
  await runPatch(cwd, { requirements: [{ id: "req-2", title: "另一条需求" }] });

  await postEvent(server.url, { kind: "req.delete", id: "req-1" });

  assert.deepEqual({ ids: (await fetchState(server.url)).requirements.map((req) => req.id), activeId: (await fetchState(server.url)).activeId }, { ids: ["req-2"], activeId: "req-2" });
});

test("页面的编辑：事件没处理时，同一个状态读两次得到一样的结果", async (t) => {
  const { cwd, server } = await project(t);
  await syncTasks(server, WITHOUT_T3);
  await postEvent(server.url, { kind: "req.create", id: "req-2", title: "周报邮件" });

  assert.deepEqual(await show(cwd, "req-1"), await show(cwd, "req-1"));
});

test("页面的编辑：几个事件都没处理时按先后并入，后面的为准", async (t) => {
  const { cwd, server } = await project(t);

  await syncTasks(server, WITHOUT_T3);
  await syncTasks(server, TASKS);

  assert.deepEqual(taskIds(await show(cwd, "req-1")), ["t-1", "t-2", "t-3"]);
});

// ---- 处理之后 ----

test("页面的编辑：Agent 标记处理过之后，调整留在状态里", async (t) => {
  const { cwd, server } = await project(t);
  const { body } = await syncTasks(server, WITHOUT_T3);
  await runPatch(cwd, { agent: { handled: body.event.seq } });

  assert.deepEqual(taskIds(await show(cwd, "req-1")), ["t-1", "t-2"]);
});

test("页面的编辑：处理过的事件不再覆盖 Agent 后来的改动", async (t) => {
  const { cwd, server } = await project(t);
  const { body } = await syncTasks(server, TASKS.map((task, index) => (index === 0 ? { ...task, title: "页面上改的标题" } : task)));
  await runPatch(cwd, { agent: { handled: body.event.seq } });
  await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-1", title: "Agent 后来改的" }] }] });

  assert.equal((await show(cwd, "req-1")).tasks[0].title, "Agent 后来改的");
});

// ---- 门禁与进度：并入不能绕过它们 ----

test("页面的编辑：不合法的清单不并进去，状态照常可读、可写", async (t) => {
  const { cwd, server } = await project(t);

  await syncTasks(server, [...TASKS, { id: "t-4", title: "   ", status: "todo" }]);
  await runPatch(cwd, { agent: { message: "状态还在，照常可写" } });

  assert.deepEqual(taskIds(await show(cwd, "req-1")), ["t-1", "t-2", "t-3"]);
});

test("页面的编辑：测试没通过的「已完成」不并进去", async (t) => {
  const { cwd, server } = await project(t);

  await syncTasks(server, [...TASKS, { id: "t-4", title: "没写测试就说完成了", status: "done" }]);

  assert.deepEqual(taskIds(await show(cwd, "req-1")), ["t-1", "t-2", "t-3"]);
});

test("页面的编辑：页面上改的任务状态留给 Agent 处理，不并进去", async (t) => {
  const { cwd, server } = await project(t);

  await syncTasks(server, [{ ...TASKS[0], status: "doing" }, ...TASKS.slice(1)]);

  assert.deepEqual((await show(cwd, "req-1")).tasks.map((task) => task.status), ["todo", "todo", "todo"]);
});

test("页面的编辑：等待用户开始时，页面上新加的进行中任务不并进去", async (t) => {
  const { cwd, server } = await waitingForStart(t);

  await syncTasks(server, [...TASKS, { id: "t-4", title: "新加的任务", status: "doing" }]);

  assert.deepEqual(taskIds(await show(cwd, "req-1")), ["t-1", "t-2", "t-3"]);
});

test("页面的编辑：事件没处理时，Agent 后来记录的进度不会被页面的快照盖回去", async (t) => {
  const { cwd, server } = await project(t);
  await syncTasks(server, TASKS);
  await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-1", status: "done", tdd: "green" }] }] });

  const task = (await show(cwd, "req-1")).tasks[0];
  assert.deepEqual({ status: task.status, tdd: task.tdd }, { status: "done", tdd: "green" });
});

test("页面的编辑：事件没处理时，Agent 后来写的同一份文档在读取时以页面的为准", async (t) => {
  const { cwd, server } = await project(t);
  await postEvent(server.url, { kind: "stage.send", id: "req-1", stage: "prd", text: "", content: EDITED_PRD });
  await runPatch(cwd, { requirements: [{ id: "req-1", prd: "Agent 后来写的" }] });

  assert.equal((await show(cwd, "req-1")).prd, EDITED_PRD);
});

test("页面的编辑：页面上改不了的字段（测试缝、说明）不从页面的快照并入", async (t) => {
  const { cwd, server } = await project(t);
  await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-1", seam: "Agent 定的测试缝", note: "Agent 写的说明" }] }] });

  await syncTasks(server, [{ ...TASKS[0], seam: "旧快照里的缝", note: "旧快照里的说明" }, ...TASKS.slice(1)]);

  const task = (await show(cwd, "req-1")).tasks[0];
  assert.deepEqual({ seam: task.seam, note: task.note }, { seam: "Agent 定的测试缝", note: "Agent 写的说明" });
});

test("页面的编辑：早于 Agent 最后一次写入的编辑，不会让需求看起来更旧", async (t) => {
  const { cwd, server } = await project(t);
  await syncTasks(server, WITHOUT_T3);
  await runPatch(cwd, { requirements: [{ id: "req-1", title: "Agent 后来写的" }] });
  const saved = JSON.parse(await readFile(join(cwd, ".happy-coding", "state.json"), "utf8")).requirements[0];

  assert.equal((await show(cwd, "req-1")).updatedAt, saved.updatedAt);
});

// ---- 页面缝 ----

/** A page on the requirement's Plan tab, where the user deletes a task and syncs; the event is not handled. */
async function pageAfterSync(t) {
  const ui = await openPage(t, { prefix: "happy-coding-page-edits-ui-", activeId: "req-1", requirements: [
    { id: "req-1", title: "每日习惯打卡", stage: "plan", tasks: TASKS },
  ] });
  await ui.tabSelected("plan");
  const synced = ui.startWait("同步任务调整");
  await ui.page.click('[data-delete-task="t-3"]');
  await ui.page.click("#doc-send");
  await synced;
  await pollReachesPage(ui);
  return ui;
}

test("页面 · 页面的编辑：删掉任务并同步后，Agent 处理之前经过一次轮询，被删的任务不会回来", async (t) => {
  const ui = await pageAfterSync(t);

  assert.deepEqual(
    await ui.page.locator("#plan-tasks .task-row").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-task-id"))),
    ["t-1", "t-2"],
  );
});

test("页面 · 页面的编辑：那之后发出的事件，带的仍是编辑后的清单", async (t) => {
  const ui = await pageAfterSync(t);

  const sent = await ui.expectPageEvent("再次同步", () => ui.page.click("#doc-send"));

  assert.deepEqual({ tasks: sent.tasks.map((task) => task.id), removed: sent.removedTaskIds }, { tasks: ["t-1", "t-2"], removed: [] });
});

test("页面 · 页面的编辑：新建的需求在 Agent 记录之前不会从列表里消失", async (t) => {
  const ui = await openPage(t, { prefix: "happy-coding-page-edits-ui-", requirements: [] });
  ui.promptText = "周报邮件";
  const created = ui.startWait("新建需求");
  await ui.page.click("#add-req");
  await created;
  await pollReachesPage(ui);

  assert.deepEqual(await ui.page.locator("#req-list .req-item .req-title").allTextContents(), ["周报邮件"]);
});

test("页面 · 页面的编辑：重命名的需求，Agent 处理之前经过一次轮询，名字还是新的", async (t) => {
  const ui = await openPage(t, { prefix: "happy-coding-page-edits-ui-", activeId: "req-1", requirements: [
    { id: "req-1", title: "每日习惯打卡", stage: "plan", tasks: TASKS },
  ] });
  ui.promptText = "每日习惯打卡（改）";
  const renamed = ui.startWait("重命名");
  await ui.page.click('[data-rename-req="req-1"]');
  await renamed;
  await pollReachesPage(ui);

  assert.deepEqual(await ui.page.locator("#req-list .req-item .req-title").allTextContents(), ["每日习惯打卡（改）"]);
});

test("页面 · 页面的编辑：删掉的需求，Agent 处理之前经过一次轮询，不会回来", async (t) => {
  const ui = await openPage(t, { prefix: "happy-coding-page-edits-ui-", activeId: "req-1", requirements: [
    { id: "req-1", title: "每日习惯打卡", stage: "plan", tasks: TASKS },
  ] });
  const deleted = ui.startWait("删除");
  await ui.page.click('[data-delete-req="req-1"]');
  await deleted;
  await pollReachesPage(ui);

  assert.equal(await ui.page.locator("#req-list .req-item").count(), 0);
});

test("页面 · 页面的编辑：提交文档修改后，Agent 处理之前经过一次轮询，编辑器里还是改过的内容", async (t) => {
  const ui = await openPage(t, { prefix: "happy-coding-page-edits-ui-", activeId: "req-1", requirements: [
    { id: "req-1", title: "每日习惯打卡", stage: "prd", tasks: [], prd: PRD },
  ] });
  await ui.tabSelected("prd");
  await ui.page.click("#toggle-edit-mode");
  const sent = ui.startWait("提交编辑");
  await ui.page.fill("#doc-editor", EDITED_PRD);
  await ui.page.click("#doc-send");
  await sent;
  await pollReachesPage(ui);

  assert.equal(await ui.page.locator("#doc-editor").inputValue(), EDITED_PRD);
});
