import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fetchState, openPage, postEvent, runCli, runPatch, show, startProjectServer, tempProject } from "./harness.mjs";

/** A project with one requirement whose Plan holds a task list. */
async function projectWithOneRequirement(t) {
  const cwd = await tempProject(t, "happy-coding-settings-");
  await runPatch(cwd, {
    requirements: [{ id: "req-1", title: "每日习惯打卡", stage: "plan", tasks: [{ id: "t-1", title: "搭建列表", status: "todo" }] }],
  });
  return cwd;
}

/** The user changes a setting in the top bar. */
const change = (server, choice) => postEvent(server.url, { kind: "settings.change", ...choice });

// ---- 命令行缝 ----

test("设置：没人改过之前，执行者是主 agent，实现自动开始，subagent 在独立 worktree 里做", async (t) => {
  const cwd = await projectWithOneRequirement(t);
  const server = await startProjectServer(cwd, t);

  assert.deepEqual([(await show(cwd, "req-1")).settings, (await fetchState(server.url)).settings], [
    { executor: "main", start: "auto", isolation: "worktree" },
    { executor: "main", start: "auto", isolation: "worktree" },
  ]);
});

test("设置：页面上改了执行者，设置立刻是新值", async (t) => {
  const cwd = await projectWithOneRequirement(t);
  const server = await startProjectServer(cwd, t);

  await change(server, { executor: "subagent" });

  assert.equal((await show(cwd, "req-1")).settings.executor, "subagent");
});

test("设置：页面上改了隔离方式，设置立刻是新值", async (t) => {
  const cwd = await projectWithOneRequirement(t);
  const server = await startProjectServer(cwd, t);

  await change(server, { isolation: "current-branch" });

  assert.equal((await show(cwd, "req-1")).settings.isolation, "current-branch");
});

test("设置：取最近一次的选择", async (t) => {
  const cwd = await projectWithOneRequirement(t);
  const server = await startProjectServer(cwd, t);
  await change(server, { executor: "subagent", start: "manual", isolation: "current-branch" });

  await change(server, { executor: "main" });
  await change(server, { start: "auto" });
  await change(server, { isolation: "worktree" });

  assert.deepEqual((await show(cwd, "req-1")).settings, { executor: "main", start: "auto", isolation: "worktree" });
});

test("设置：是全局的，对所有需求生效", async (t) => {
  const cwd = await projectWithOneRequirement(t);
  await runPatch(cwd, { requirements: [{ id: "req-2", title: "周报邮件" }] });
  const server = await startProjectServer(cwd, t);

  await change(server, { executor: "subagent" });

  assert.deepEqual([(await show(cwd, "req-1")).settings.executor, (await show(cwd, "req-2")).settings.executor], ["subagent", "subagent"]);
});

test("设置：改动交给 Agent，但不进任何需求的对话", async (t) => {
  const cwd = await projectWithOneRequirement(t);
  const server = await startProjectServer(cwd, t);

  await change(server, { start: "manual" });

  assert.deepEqual(
    JSON.parse(await runCli(cwd, ["poll"])).events.map((/** @type {{kind: string, start: string}} */ e) => [e.kind, e.start]),
    [["settings.change", "manual"]],
  );
  assert.deepEqual((await show(cwd, "req-1")).thread, []);
});

test("设置：Agent 的 patch 写 settings 被整条拒绝，且不落盘", async (t) => {
  const cwd = await projectWithOneRequirement(t);

  await assert.rejects(
    runPatch(cwd, { settings: { executor: "subagent" }, requirements: [{ id: "req-1", title: "改个名字" }] }),
    /settings is derived/,
  );

  assert.equal((await show(cwd, "req-1")).title, "每日习惯打卡");
});

test("设置：Agent 的 patch 写 build 被整条拒绝，同一条里的其它改动也不落盘", async (t) => {
  const cwd = await projectWithOneRequirement(t);

  await assert.rejects(
    runPatch(cwd, { requirements: [{ id: "req-1", title: "改个名字", build: { started: true } }] }),
    /build is derived/,
  );

  assert.equal((await show(cwd, "req-1")).title, "每日习惯打卡");
});

test("设置：事件里的 executor、start 或 isolation 不合法时，事件接口返回 400，什么也不记", async (t) => {
  const cwd = await projectWithOneRequirement(t);
  const server = await startProjectServer(cwd, t);

  const badExecutor = await change(server, { executor: "robot" });
  const badStart = await change(server, { start: "someday" });
  const badIsolation = await change(server, { isolation: "anywhere" });

  assert.deepEqual([badExecutor.status, badStart.status, badIsolation.status, JSON.parse(await runCli(cwd, ["poll"])).events.length], [400, 400, 400, 0]);
});

test("设置：什么都没带的 settings.change 返回 400，什么也不记", async (t) => {
  const cwd = await projectWithOneRequirement(t);
  const server = await startProjectServer(cwd, t);

  const sent = await change(server, {});

  assert.deepEqual([sent.status, JSON.parse(await runCli(cwd, ["poll"])).events.length], [400, 0]);
});

test("设置：旧版页面在批准任务清单或开始实现时选的执行者和启动方式，成为全局设置", async (t) => {
  const cwd = await projectWithOneRequirement(t);
  const server = await startProjectServer(cwd, t);

  await postEvent(server.url, { kind: "stage.approve", id: "req-1", stage: "tasks", executor: "subagent", start: "manual", tasks: [] });

  assert.deepEqual((await show(cwd, "req-1")).settings, { executor: "subagent", start: "manual", isolation: "worktree" });
});

test("设置：新版的设置改在旧版的选择之后，以新版为准", async (t) => {
  const cwd = await projectWithOneRequirement(t);
  const server = await startProjectServer(cwd, t);
  await postEvent(server.url, { kind: "stage.approve", id: "req-1", stage: "tasks", executor: "subagent", tasks: [] });

  await change(server, { executor: "main" });

  assert.equal((await show(cwd, "req-1")).settings.executor, "main");
});

test("设置：文档的批准不带来设置，哪怕带了 executor、start 与 isolation", async (t) => {
  const cwd = await projectWithOneRequirement(t);
  const server = await startProjectServer(cwd, t);

  await postEvent(server.url, { kind: "stage.approve", id: "req-1", stage: "plan", executor: "subagent", start: "manual", isolation: "current-branch", tasks: [] });

  assert.deepEqual((await show(cwd, "req-1")).settings, { executor: "main", start: "auto", isolation: "worktree" });
});

test("设置：旧状态文件里的 defaults 与任务上的 assignee 读取时丢弃，下一次写入落盘", async (t) => {
  const cwd = await tempProject(t, "happy-coding-settings-");
  const stateFile = join(cwd, ".happy-coding", "state.json");
  await mkdir(join(cwd, ".happy-coding"), { recursive: true });
  await writeFile(stateFile, JSON.stringify({
    project: "旧项目",
    agent: { status: "idle", message: "", handled: 0, since: "2026-01-01T00:00:00.000Z" },
    activeId: "req-1",
    defaults: { executor: "subagent" },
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
      tasks: [{ id: "t-1", title: "旧任务", status: "todo", assignee: "subagent" }],
      reviews: [],
      convergeReports: [],
      thread: [],
      implement: { executor: "subagent", start: "manual", started: false, enteredAfter: 0 },
    }],
  }), "utf8");

  const req = await show(cwd, "req-1");

  assert.deepEqual([req.settings, "assignee" in req.tasks[0]], [{ executor: "main", start: "auto", isolation: "worktree" }, false]);

  await runPatch(cwd, { agent: { handled: 0 } });
  const saved = JSON.parse(await readFile(stateFile, "utf8"));
  assert.deepEqual(
    ["defaults" in saved, "assignee" in saved.requirements[0].tasks[0], "implement" in saved.requirements[0], saved.requirements[0].build],
    [false, false, false, { started: true, enteredAfter: 0 }],
  );
});

// ---- 页面缝 ----

const TASKS = [{ id: "t-1", title: "搭建列表", status: "todo" }];

/** A page on a project with these requirements, on the first one's Plan tab. */
async function openPlanPage(t, requirements = [{ id: "req-1", title: "每日习惯打卡", stage: "plan", tasks: TASKS }]) {
  const ui = await openPage(t, { prefix: "happy-coding-settings-ui-", requirements, activeId: "req-1" });
  await ui.tabSelected("plan");
  return ui;
}

/** What the top bar's dropdowns hold, in the order they come. */
const topBar = (ui) => ui.page.locator(".settings select").evaluateAll((selects) => selects.map((select) => select.value));

test("页面 · 设置：顶栏依次是执行者、隔离方式和实现启动，默认主 agent、独立 worktree 与自动", async (t) => {
  const ui = await openPlanPage(t);

  assert.deepEqual(await topBar(ui), ["main", "worktree", "auto"]);
});

test("页面 · 设置：隔离方式的标签与两个选项", async (t) => {
  const ui = await openPlanPage(t);

  assert.deepEqual(
    { label: await ui.page.locator('label[for="setting-isolation"]').textContent(), options: await ui.page.locator("#setting-isolation option").allTextContents() },
    { label: "隔离方式", options: ["独立 worktree", "当前分支"] },
  );
});

test("页面 · 设置：改隔离方式发出带 isolation 的 settings.change", async (t) => {
  const ui = await openPlanPage(t);

  const changed = await ui.expectPageEvent("改隔离方式", () => ui.page.selectOption("#setting-isolation", "current-branch"));

  assert.deepEqual({ kind: changed.kind, isolation: changed.isolation }, { kind: "settings.change", isolation: "current-branch" });
});

test("页面 · 设置：窄窗口下顶栏整块换行，文字不被挤得折行", async (t) => {
  const ui = await openPlanPage(t);
  await ui.page.setViewportSize({ width: 700, height: 700 });

  const lines = await ui.page.evaluate(() => [...document.querySelectorAll(".topbar label, .topbar .btn, .brand > span")].map((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return range.getClientRects().length;
  }));

  assert.deepEqual(lines, lines.map(() => 1));
});

test("页面 · 设置：改执行者发出 settings.change，下拉立刻是新值，轮询之后也还是", async (t) => {
  const ui = await openPlanPage(t);

  const changed = await ui.expectPageEvent("改执行者", () => ui.page.selectOption("#setting-executor", "subagent"));

  assert.deepEqual({ kind: changed.kind, executor: changed.executor }, { kind: "settings.change", executor: "subagent" });
  // The page has polled since the change: the agent's status moved on when the wait returned.
  await ui.page.waitForFunction(() => document.querySelector("#agent-card")?.getAttribute("data-status") === "working", null, { timeout: 8000 });
  assert.equal(await ui.page.locator("#setting-executor").inputValue(), "subagent");
});

test("页面 · 设置：改实现启动发出带 start 的 settings.change", async (t) => {
  const ui = await openPlanPage(t);

  const changed = await ui.expectPageEvent("改实现启动", () => ui.page.selectOption("#setting-start", "manual"));

  assert.deepEqual({ kind: changed.kind, start: changed.start }, { kind: "settings.change", start: "manual" });
});

test("页面 · 设置：设置是全局的，换一条需求下拉不变", async (t) => {
  const ui = await openPlanPage(t, [{ id: "req-1", title: "每日习惯打卡", stage: "plan", tasks: TASKS }, { id: "req-2", title: "周报邮件", stage: "plan", tasks: TASKS }]);
  await ui.expectPageEvent("改执行者", () => ui.page.selectOption("#setting-executor", "subagent"));

  await ui.page.click('[data-req-id="req-2"]');

  assert.equal(await ui.page.locator("#setting-executor").inputValue(), "subagent");
});

test("页面 · 设置：发送失败时提示，下拉回到原值", async (t) => {
  const ui = await openPlanPage(t);
  await ui.page.route("**/api/event", (route) => route.abort());

  await ui.page.selectOption("#setting-executor", "subagent");
  await ui.page.waitForFunction(() => document.querySelector("#toast")?.textContent === "发送失败，请重试", null, { timeout: 8000 });
  await ui.page.unroute("**/api/event");

  assert.equal(await ui.page.locator("#setting-executor").inputValue(), "main");
});
