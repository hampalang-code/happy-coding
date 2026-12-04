import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { openPage, postEvent, runCli, runPatch, show, startProjectServer, tempProject } from "./harness.mjs";

/** A project with one requirement whose task list is ready to be approved: two tasks, the second after the first. */
async function projectWithOneRequirement(t) {
  const cwd = await tempProject(t, "happy-code-start-");
  await runPatch(cwd, {
    requirements: [{
      id: "req-1",
      title: "每日习惯打卡",
      stage: "tasks",
      tasks: [
        { id: "t-1", title: "搭建列表", status: "todo" },
        { id: "t-2", title: "记录打卡", status: "todo", dependsOn: ["t-1"] },
      ],
    }],
  });
  return cwd;
}

/** The user approved the task list asking to start Implement by hand; the agent then opened Implement. */
async function manualAndNotStarted(t) {
  const cwd = await projectWithOneRequirement(t);
  const server = await startProjectServer(cwd, t);
  await postEvent(server.url, { kind: "stage.approve", id: "req-1", stage: "tasks", start: "manual", tasks: [] });
  await runPatch(cwd, { requirements: [{ id: "req-1", stage: "implement" }] });
  return { cwd, server };
}

const clickStart = (server, executor) => postEvent(server.url, { kind: "implement.start", id: "req-1", stage: "implement", ...(executor ? { executor } : {}) });

test("启动方式：批准事件要求手动开始后，这条需求是手动且未开始", async (t) => {
  const cwd = await projectWithOneRequirement(t);
  const server = await startProjectServer(cwd, t);

  await postEvent(server.url, { kind: "stage.approve", id: "req-1", stage: "tasks", start: "manual", tasks: [] });

  assert.deepEqual((await show(cwd, "req-1")).implement, { executor: "main", start: "manual", started: false, enteredAfter: 0 });
});

test("启动方式：手动且未开始时，把任务置为进行中的 patch 被拒绝，且不落盘", async (t) => {
  const { cwd } = await manualAndNotStarted(t);

  await assert.rejects(
    runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-1", status: "doing" }] }] }),
    /waiting for the user to start/,
  );

  assert.equal((await show(cwd, "req-1")).tasks[0].status, "todo");
});

test("启动方式：手动且未开始时，设 stage: implement 不受限制", async (t) => {
  const cwd = await projectWithOneRequirement(t);
  const server = await startProjectServer(cwd, t);
  await postEvent(server.url, { kind: "stage.approve", id: "req-1", stage: "tasks", start: "manual", tasks: [] });

  await runPatch(cwd, { requirements: [{ id: "req-1", stage: "implement" }] });

  assert.equal((await show(cwd, "req-1")).stage, "implement");
});

test("启动方式：用户点了开始之后，把任务置为进行中的 patch 放行", async (t) => {
  const { cwd, server } = await manualAndNotStarted(t);
  await clickStart(server);

  await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-1", status: "doing" }] }] });

  const req = await show(cwd, "req-1");
  assert.deepEqual({ started: req.implement.started, status: req.tasks[0].status }, { started: true, status: "doing" });
});

test("启动方式：自动开始不受门禁影响", async (t) => {
  const cwd = await projectWithOneRequirement(t);
  const server = await startProjectServer(cwd, t);
  await postEvent(server.url, { kind: "stage.approve", id: "req-1", stage: "tasks", start: "auto", tasks: [] });
  await runPatch(cwd, { requirements: [{ id: "req-1", stage: "implement" }] });

  await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-1", status: "doing" }] }] });

  const req = await show(cwd, "req-1");
  assert.deepEqual({ started: req.implement.started, status: req.tasks[0].status }, { started: true, status: "doing" });
});

test("启动方式：重新进入 implement 后再次要求开始，直到新的一次开始事件", async (t) => {
  const { cwd, server } = await manualAndNotStarted(t);
  await clickStart(server);
  await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-1", status: "doing" }] }] });
  // The review asks for a change, or a converge gap adds a task: the requirement comes back to Implement.
  await runPatch(cwd, { requirements: [{ id: "req-1", stage: "review" }] });
  await runPatch(cwd, { requirements: [{ id: "req-1", stage: "implement" }] });
  await assert.rejects(
    runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-2", status: "doing" }] }] }),
    /waiting for the user to start/,
  );

  await clickStart(server);
  await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-2", status: "doing" }] }] });

  assert.equal((await show(cwd, "req-1")).tasks[1].status, "doing");
});

test("启动方式：同一个 patch 里重入 Implement 并把任务置为进行中，同样被拒", async (t) => {
  const { cwd, server } = await manualAndNotStarted(t);
  await clickStart(server);
  await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-1", status: "done", tdd: "green" }] }] });
  await runPatch(cwd, { requirements: [{ id: "req-1", stage: "review" }] });

  await assert.rejects(
    () => runPatch(cwd, { requirements: [{ id: "req-1", stage: "implement", tasks: [{ id: "t-2", status: "doing" }] }] }),
    /waiting for the user to start Implement/,
  );
  assert.equal((await show(cwd, "req-1")).stage, "review");
});

test("启动方式：patch 不能直接写 implement.start / started / enteredAfter", async (t) => {
  const { cwd } = await manualAndNotStarted(t);

  await assert.rejects(
    () => runPatch(cwd, { requirements: [{ id: "req-1", implement: { start: "auto", started: true, enteredAfter: 0 } }] }),
    /derived by the server/,
  );
  assert.equal((await show(cwd, "req-1")).implement.started, false);
});

test("启动方式：开始事件带执行者时，覆盖这条需求的默认执行者", async (t) => {
  const { cwd, server } = await manualAndNotStarted(t);

  await clickStart(server, "subagent");

  const implement = (await show(cwd, "req-1")).implement;
  assert.deepEqual({ executor: implement.executor, started: implement.started }, { executor: "subagent", started: true });
});

test("启动方式：事件里的 start 不合法时，事件接口返回 400，什么也不记", async (t) => {
  const cwd = await projectWithOneRequirement(t);
  const server = await startProjectServer(cwd, t);

  const sent = await postEvent(server.url, { kind: "stage.approve", id: "req-1", stage: "tasks", start: "someday", tasks: [] });

  assert.equal(sent.status, 400);
  assert.deepEqual(JSON.parse(await runCli(cwd, ["poll"])).events, []);
});

test("启动方式：旧状态文件读取时默认为自动开始", async (t) => {
  const cwd = await tempProject(t, "happy-code-start-");
  await mkdir(join(cwd, ".happy-code"), { recursive: true });
  await writeFile(join(cwd, ".happy-code", "state.json"), JSON.stringify({
    project: "旧项目",
    agent: { status: "idle", message: "", handled: 0, since: "2026-01-01T00:00:00.000Z" },
    activeId: "req-1",
    requirements: [{
      id: "req-1",
      title: "旧需求",
      stage: "implement",
      prd: "## 目标",
      design: "",
      spec: "",
      plan: "",
      questions: [],
      checklist: [],
      tasks: [{ id: "t-1", title: "旧任务", status: "doing" }],
      reviews: [],
      convergeReports: [],
      thread: [],
    }],
  }), "utf8");

  const implement = (await show(cwd, "req-1")).implement;

  assert.deepEqual({ start: implement.start, started: implement.started }, { start: "auto", started: true });
  await runPatch(cwd, { agent: { message: "迁移后写入" } });
  const saved = JSON.parse(await readFile(join(cwd, ".happy-code", "state.json"), "utf8"));
  assert.deepEqual({ start: saved.requirements[0].implement.start, started: saved.requirements[0].implement.started }, { start: "auto", started: true });
});

// ---- 页面缝 ----

const TASKS = [
  { id: "t-1", title: "搭建列表", status: "todo" },
  { id: "t-2", title: "记录打卡", status: "todo", dependsOn: ["t-1"] },
];

/** A page on a project with these requirements, on the first one's Task tab. */
async function openTaskPage(t, requirements = [{ id: "req-1", title: "每日习惯打卡", stage: "tasks", tasks: TASKS }]) {
  const ui = await openPage(t, { prefix: "happy-code-start-ui-", requirements, activeId: "req-1" });
  await ui.tabSelected("tasks");
  return ui;
}

/** Approves the task list on the page with the start mode chosen above the button. */
async function approveWith(ui, start) {
  await ui.page.selectOption("#tasks-start", start);
  return ui.expectPageEvent("批准任务清单", () => ui.page.click("#tasks-approve"));
}

test("页面 · 启动方式：Task 面板在批准按钮上方给出「批准后」选项，默认自动开始", async (t) => {
  const ui = await openTaskPage(t);

  const option = await ui.page.locator("#tasks-start").boundingBox();
  const approve = await ui.page.locator("#tasks-approve").boundingBox();

  assert.deepEqual(
    { above: option.y + option.height <= approve.y, value: await ui.page.locator("#tasks-start").inputValue() },
    { above: true, value: "auto" },
  );
});

test("页面 · 启动方式：批准事件带上「批准后」的选择", async (t) => {
  const ui = await openTaskPage(t);

  const approved = await approveWith(ui, "manual");

  assert.equal(approved.start, "manual");
});

test("页面 · 启动方式：同步任务调整的事件同样带上 start", async (t) => {
  const ui = await openTaskPage(t);
  await ui.page.selectOption("#tasks-start", "manual");

  const sent = await ui.expectPageEvent("同步任务调整", () => ui.page.click("#tasks-send"));

  assert.equal(sent.start, "manual");
});

test("页面 · 启动方式：手动且未开始时，Implement 面板显示“等你开始”和「开始实现」", async (t) => {
  const ui = await openTaskPage(t);
  await approveWith(ui, "manual");
  await runPatch(ui.cwd, { requirements: [{ id: "req-1", stage: "implement" }] });
  await ui.tabSelected("implement");

  const banner = ui.page.locator("#implement-wait");

  assert.equal(await banner.isVisible(), true);
  assert.match(await banner.textContent(), /等你开始/);
  assert.equal(await ui.page.locator("#implement-begin").textContent(), "开始实现");
});

test("页面 · 启动方式：自动开始时不显示该横幅", async (t) => {
  const ui = await openTaskPage(t);
  await approveWith(ui, "auto");
  await runPatch(ui.cwd, { requirements: [{ id: "req-1", stage: "implement" }] });

  // Only meaningful once the page has the approved requirement: until then the banner is hidden by default.
  await ui.page.waitForFunction(() => document.querySelector("#implement-start")?.textContent === "启动方式：自动", null, { timeout: 8000 });

  assert.equal(await ui.page.locator("#implement-wait").isVisible(), false);
});

test("页面 · 启动方式：点「开始实现」发出 implement.start，之后横幅消失", async (t) => {
  const ui = await openTaskPage(t);
  await approveWith(ui, "manual");
  await runPatch(ui.cwd, { requirements: [{ id: "req-1", stage: "implement" }] });
  await ui.tabSelected("implement");

  const started = await ui.expectPageEvent("开始实现", () => ui.page.click("#implement-begin"));

  assert.deepEqual({ kind: started.kind, hasExecutor: "executor" in started, bannerVisible: await ui.page.locator("#implement-wait").isVisible() }, { kind: "implement.start", hasExecutor: false, bannerVisible: false });
});

test("页面 · 启动方式：Agent 尚未进入 Implement 之前，切到 Implement 标签不显示“等你开始”", async (t) => {
  const ui = await openTaskPage(t);
  await approveWith(ui, "manual");
  await ui.page.click('.tab[data-tab="implement"]');

  await ui.page.waitForFunction(() => document.querySelector("#implement-start")?.textContent === "启动方式：手动", null, { timeout: 8000 });

  assert.equal(await ui.page.locator("#implement-wait").isVisible(), false);
});

test("页面 · 启动方式：横幅里改过执行者后，失焦并经历一次轮询再点「开始实现」仍带上 executor", async (t) => {
  const ui = await openTaskPage(t);
  await approveWith(ui, "manual");
  await runPatch(ui.cwd, { requirements: [{ id: "req-1", stage: "implement" }] });
  await ui.tabSelected("implement");
  await ui.page.selectOption("#implement-start-executor", "subagent");
  await ui.page.locator("#implement-start-executor").blur();
  // Trigger a remote state change so the next poll re-renders the banner.
  await runPatch(ui.cwd, { agent: { status: "waiting", message: "等你开始实现" } });
  await ui.page.waitForFunction(() => document.querySelector("#agent-status-msg")?.textContent === "等你开始实现", null, { timeout: 8000 });

  const started = await ui.expectPageEvent("开始实现", () => ui.page.click("#implement-begin"));

  assert.equal(started.executor, "subagent");
});

test("页面 · 启动方式：Implement 面板顶栏显示启动方式", async (t) => {
  const ui = await openTaskPage(t);
  await approveWith(ui, "manual");
  await runPatch(ui.cwd, { requirements: [{ id: "req-1", stage: "implement" }] });
  await ui.tabSelected("implement");

  assert.equal(await ui.page.locator("#implement-start").textContent(), "启动方式：手动");
});

test("页面 · 启动方式：审查要改回到 Implement 后，再次显示“等你开始”", async (t) => {
  const ui = await openTaskPage(t);
  await approveWith(ui, "manual");
  await runPatch(ui.cwd, { requirements: [{ id: "req-1", stage: "implement" }] });
  await ui.tabSelected("implement");
  await ui.expectPageEvent("开始实现", () => ui.page.click("#implement-begin"));
  await runPatch(ui.cwd, { requirements: [{ id: "req-1", stage: "review" }] });
  await runPatch(ui.cwd, { requirements: [{ id: "req-1", stage: "implement" }] });

  // The page learns of the re-entry with its next poll.
  await ui.page.locator("#implement-wait").waitFor({ state: "visible", timeout: 8000 });

  assert.equal(await ui.page.locator("#implement-wait").isVisible(), true);
});
