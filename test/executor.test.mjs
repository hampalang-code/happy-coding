import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fetchState, openPage, postEvent, runCli, runPatch, show, startProjectServer, tempProject } from "./harness.mjs";

/** A project with one requirement whose task list is ready to be approved. */
async function projectWithOneRequirement(t) {
  const cwd = await tempProject(t, "happy-code-executor-");
  await runPatch(cwd, {
    requirements: [{ id: "req-1", title: "每日习惯打卡", stage: "tasks", tasks: [{ id: "t-1", title: "搭建列表", status: "todo" }] }],
  });
  return cwd;
}

/** The user approves a task list on the page, choosing an executor for that requirement. */
const approveWith = (server, executor, id = "req-1") =>
  postEvent(server.url, { kind: "stage.approve", id, stage: "tasks", executor, tasks: [] });

/** The user creates a requirement in the page, and the agent records it, as it does on `req.create`. */
async function createRequirement(cwd, server, id, title) {
  await postEvent(server.url, { kind: "req.create", id, title });
  await runPatch(cwd, { requirements: [{ id, title }] });
}

const executorOf = async (cwd, id) => (await show(cwd, id)).implement.executor;

test("执行者：没人选过之前，默认执行者是主 agent", async (t) => {
  const cwd = await projectWithOneRequirement(t);
  const server = await startProjectServer(cwd, t);

  assert.deepEqual({ requirement: await executorOf(cwd, "req-1"), remembered: (await fetchState(server.url)).defaults.executor }, { requirement: "main", remembered: "main" });
});

test("执行者：批准事件里选的执行者成为这条需求的默认执行者", async (t) => {
  const cwd = await projectWithOneRequirement(t);
  const server = await startProjectServer(cwd, t);

  await approveWith(server, "subagent");

  assert.equal(await executorOf(cwd, "req-1"), "subagent");
});

test("执行者：一条需求取自己最近一次的选择", async (t) => {
  const cwd = await projectWithOneRequirement(t);
  const server = await startProjectServer(cwd, t);
  await approveWith(server, "subagent");

  await approveWith(server, "main");

  assert.equal(await executorOf(cwd, "req-1"), "main");
});

test("执行者：新需求沿用它创建之前上一次选择的执行者", async (t) => {
  const cwd = await projectWithOneRequirement(t);
  const server = await startProjectServer(cwd, t);
  await approveWith(server, "subagent");

  await createRequirement(cwd, server, "req-2", "周报邮件");

  assert.equal(await executorOf(cwd, "req-2"), "subagent");
});

test("执行者：已经存在的需求不跟随别处后来的选择", async (t) => {
  const cwd = await tempProject(t, "happy-code-executor-");
  await runPatch(cwd, {
    requirements: [
      { id: "req-1", title: "每日习惯打卡", stage: "tasks", tasks: [{ id: "t-1", title: "搭建列表", status: "todo" }] },
      { id: "req-2", title: "周报邮件", stage: "tasks", tasks: [{ id: "t-1", title: "抓取周报", status: "todo" }] },
    ],
  });
  const server = await startProjectServer(cwd, t);

  await approveWith(server, "subagent", "req-1");

  assert.equal(await executorOf(cwd, "req-2"), "main");
});

test("执行者：自己的选择优先于别处后来的选择", async (t) => {
  const cwd = await projectWithOneRequirement(t);
  const server = await startProjectServer(cwd, t);
  await approveWith(server, "subagent", "req-1");
  await createRequirement(cwd, server, "req-2", "周报邮件");

  await approveWith(server, "main", "req-2");

  assert.deepEqual([await executorOf(cwd, "req-1"), await executorOf(cwd, "req-2"), (await fetchState(server.url)).defaults.executor], ["subagent", "main", "main"]);
});

test("执行者：不是任务清单的批准，不带来执行者的选择", async (t) => {
  const cwd = await projectWithOneRequirement(t);
  const server = await startProjectServer(cwd, t);

  await postEvent(server.url, { kind: "stage.approve", id: "req-1", stage: "prd", executor: "subagent", tasks: [] });

  assert.deepEqual([await executorOf(cwd, "req-1"), (await show(cwd, "req-1")).defaults.executor], ["main", "main"]);
});

test("执行者：Agent 的 patch 写 implement 被整条拒绝，同一条里的其它改动也不落盘", async (t) => {
  const cwd = await projectWithOneRequirement(t);

  await assert.rejects(
    runPatch(cwd, { requirements: [{ id: "req-1", title: "改个名字", implement: { executor: "subagent" } }] }),
    /implement is derived/,
  );

  assert.equal((await show(cwd, "req-1")).title, "每日习惯打卡");
});

test("执行者：Agent 的 patch 写 defaults 被整条拒绝，且不落盘", async (t) => {
  const cwd = await projectWithOneRequirement(t);

  await assert.rejects(
    runPatch(cwd, { defaults: { executor: "subagent" }, requirements: [{ id: "req-1", title: "改个名字" }] }),
    /defaults is derived/,
  );

  assert.equal((await show(cwd, "req-1")).title, "每日习惯打卡");
});

test("执行者：任务上的 assignee 随任务按 id 合并保存", async (t) => {
  const cwd = await projectWithOneRequirement(t);

  await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-1", assignee: "subagent" }] }] });

  assert.equal((await show(cwd, "req-1")).tasks[0].assignee, "subagent");
});

test("执行者：新建任务时就可以带上 assignee", async (t) => {
  const cwd = await projectWithOneRequirement(t);

  await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-2", title: "记录打卡", assignee: "subagent" }] }] });

  assert.equal((await show(cwd, "req-1")).tasks[1].assignee, "subagent");
});

test("执行者：不带 assignee 的局部更新不会丢掉指派", async (t) => {
  const cwd = await projectWithOneRequirement(t);
  await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-1", assignee: "subagent" }] }] });

  await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-1", status: "doing" }] }] });

  assert.equal((await show(cwd, "req-1")).tasks[0].assignee, "subagent");
});

test("执行者：assignee 写 null 取消这一条的单独指派，回到跟随默认", async (t) => {
  const cwd = await projectWithOneRequirement(t);
  await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-1", assignee: "subagent" }] }] });

  await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-1", assignee: null }] }] });

  assert.equal("assignee" in (await show(cwd, "req-1")).tasks[0], false);
});

test("执行者：assignee 不是 main 或 subagent 的 patch 被拒绝，且不落盘", async (t) => {
  const cwd = await projectWithOneRequirement(t);

  await assert.rejects(runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-1", assignee: "robot" }] }] }), /t-1: assignee must be/);

  assert.equal("assignee" in (await show(cwd, "req-1")).tasks[0], false);
});

test("执行者：事件里的 executor 不合法时，事件接口返回 400，什么也不记", async (t) => {
  const cwd = await projectWithOneRequirement(t);
  const server = await startProjectServer(cwd, t);

  const sent = await postEvent(server.url, { kind: "stage.approve", id: "req-1", stage: "tasks", executor: "robot", tasks: [] });

  assert.deepEqual({ status: sent.status, events: JSON.parse(await runCli(cwd, ["poll"])).events.length }, { status: 400, events: 0 });
});

test("执行者：旧状态文件读取时补上主 agent，并在下一次写入时落盘", async (t) => {
  const cwd = await tempProject(t, "happy-code-executor-");
  const stateFile = join(cwd, ".happy-code", "state.json");
  await mkdir(join(cwd, ".happy-code"), { recursive: true });
  await writeFile(stateFile, JSON.stringify({
    project: "旧项目",
    agent: { status: "idle", message: "", handled: 0, since: "2026-01-01T00:00:00.000Z" },
    activeId: "req-1",
    requirements: [{
      id: "req-1",
      title: "旧需求",
      stage: "tasks",
      prd: "## 目标",
      design: "",
      spec: "",
      plan: "",
      questions: [],
      checklist: [],
      tasks: [{ id: "t-1", title: "旧任务", status: "todo" }],
      reviews: [],
      convergeReports: [],
      thread: [],
    }],
  }), "utf8");

  assert.equal(await executorOf(cwd, "req-1"), "main");

  await runPatch(cwd, { agent: { handled: 0 } });
  const saved = JSON.parse(await readFile(stateFile, "utf8"));
  assert.deepEqual({ remembered: saved.defaults.executor, requirement: saved.requirements[0].implement.executor }, { remembered: "main", requirement: "main" });
});

// ---- 页面缝 ----

const TASKS = [
  { id: "t-1", title: "搭建列表", status: "todo" },
  { id: "t-2", title: "记录打卡", status: "todo", dependsOn: ["t-1"] },
];

/** A page on a project with these requirements, on the first one's Task tab. */
async function openTaskPage(t, requirements = [{ id: "req-1", title: "每日习惯打卡", stage: "tasks", tasks: TASKS }]) {
  const ui = await openPage(t, { prefix: "happy-code-executor-ui-", requirements, activeId: "req-1" });
  await ui.tabSelected("tasks");
  return ui;
}

/** Approves the task list on the page with the executor chosen in the option above the button. */
async function approveOnPage(ui, executor) {
  await ui.page.selectOption("#tasks-executor", executor);
  return ui.expectPageEvent("批准任务清单", () => ui.page.click("#tasks-approve"));
}

test("页面 · 执行者：Task 面板在批准按钮上方给出执行者选项", async (t) => {
  const ui = await openTaskPage(t);

  const option = await ui.page.locator("#tasks-executor").boundingBox();
  const approve = await ui.page.locator("#tasks-approve").boundingBox();

  assert.equal(option.y + option.height <= approve.y, true);
});

test("页面 · 执行者：没人选过时，执行者选项是主 agent", async (t) => {
  const ui = await openTaskPage(t);

  assert.equal(await ui.page.locator("#tasks-executor").inputValue(), "main");
});

test("页面 · 执行者：每个任务行有执行者下拉，三个选择，默认跟随默认", async (t) => {
  const ui = await openTaskPage(t);

  const select = ui.page.locator('[data-task-id="t-1"] [data-assignee-task]');

  assert.deepEqual({ options: await select.locator("option").allTextContents(), value: await select.inputValue() }, {
    options: ["跟随默认（主 agent）", "主 agent", "subagent"],
    value: "",
  });
});

test("页面 · 执行者：批准事件带上执行者选项和每个任务的 assignee", async (t) => {
  const ui = await openTaskPage(t);
  await ui.page.selectOption('[data-assignee-task="t-2"]', "main");

  const approved = await approveOnPage(ui, "subagent");

  assert.deepEqual(
    { executor: approved.executor, assignees: approved.tasks.map((task) => task.assignee ?? null) },
    { executor: "subagent", assignees: [null, "main"] },
  );
});

test("页面 · 执行者：同步任务调整的事件同样带上执行者和 assignee", async (t) => {
  const ui = await openTaskPage(t);
  await ui.page.selectOption('[data-assignee-task="t-1"]', "subagent");
  await ui.page.selectOption("#tasks-executor", "main");

  const sent = await ui.expectPageEvent("同步任务调整", () => ui.page.click("#tasks-send"));

  assert.deepEqual(
    { kind: sent.kind, executor: sent.executor, assignees: sent.tasks.map((task) => task.assignee ?? null) },
    { kind: "stage.send", executor: "main", assignees: ["subagent", null] },
  );
});

test("页面 · 执行者：Implement 面板顶栏显示这条需求的默认执行者", async (t) => {
  const ui = await openTaskPage(t);
  await approveOnPage(ui, "subagent");
  await runPatch(ui.cwd, { requirements: [{ id: "req-1", stage: "implement" }] });
  await ui.tabSelected("implement");

  assert.equal(await ui.page.locator("#implement-executor").textContent(), "默认执行者：subagent（并行，最多 3 个）");
});

test("页面 · 执行者：Implement 面板每个任务显示将由谁执行", async (t) => {
  const ui = await openTaskPage(t, [{ id: "req-1", title: "每日习惯打卡", stage: "tasks", tasks: [{ ...TASKS[0], assignee: "main" }, TASKS[1]] }]);
  await approveOnPage(ui, "subagent");
  await runPatch(ui.cwd, { requirements: [{ id: "req-1", stage: "implement" }] });
  await ui.tabSelected("implement");

  const rows = await ui.page.locator("#implement-list [data-impl-task]").allTextContents();

  assert.deepEqual(rows.map((text) => text.match(/执行者：[^·]+/)?.[0].trim()), ["执行者：主 agent", "执行者：subagent"]);
});

test("页面 · 执行者：用 subagent 批准之后新建的需求，执行者初值是 subagent", async (t) => {
  const ui = await openTaskPage(t);
  await approveOnPage(ui, "subagent");

  // The user creates the next requirement in the page; the agent records it.
  ui.promptText = "周报邮件";
  const created = await ui.expectPageEvent("新建需求", () => ui.page.click("#add-req"));
  await runPatch(ui.cwd, { requirements: [{ id: created.id, title: created.title }] });
  await ui.page.click(`[data-req-id="${created.id}"]`);
  await ui.page.click('[data-tab="tasks"]');
  await ui.page.waitForFunction(() => document.querySelector("#tasks-executor")?.value === "subagent", null, { timeout: 8000 });

  assert.deepEqual(
    { title: await ui.page.locator("#detail-title").textContent(), executor: await ui.page.locator("#tasks-executor").inputValue() },
    { title: "周报邮件", executor: "subagent" },
  );
});
