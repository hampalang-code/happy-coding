import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { openPage, postEvent, runPatch, show, startProjectServer, tempProject } from "./harness.mjs";

/** A project with one requirement whose Plan holds two tasks, the second after the first. */
async function projectWithOneRequirement(t) {
  const cwd = await tempProject(t, "happy-coding-start-");
  await runPatch(cwd, {
    requirements: [{
      id: "req-1",
      title: "每日习惯打卡",
      stage: "plan",
      tasks: [
        { id: "t-1", title: "搭建列表", status: "todo" },
        { id: "t-2", title: "记录打卡", status: "todo", dependsOn: ["t-1"] },
      ],
    }],
  });
  return cwd;
}

/** The user asked for a manual start; the agent then opened Build, which now waits for the user. */
async function manualAndNotStarted(t) {
  const cwd = await projectWithOneRequirement(t);
  const server = await startProjectServer(cwd, t);
  await postEvent(server.url, { kind: "settings.change", start: "manual" });
  await runPatch(cwd, { requirements: [{ id: "req-1", stage: "build" }] });
  return { cwd, server };
}

const clickStart = (server) => postEvent(server.url, { kind: "build.start", id: "req-1", stage: "build" });
const startMode = (server, start) => postEvent(server.url, { kind: "settings.change", start });
const buildOf = async (cwd) => (await show(cwd, "req-1")).build;

test("启动方式：全局设为手动后进入 Build，这一轮是手动且未开始", async (t) => {
  const { cwd } = await manualAndNotStarted(t);

  assert.deepEqual(await buildOf(cwd), { started: false, enteredAfter: 1 });
});

test("启动方式：手动且未开始时，把任务置为进行中的 patch 被拒绝，且不落盘", async (t) => {
  const { cwd } = await manualAndNotStarted(t);

  await assert.rejects(
    runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-1", status: "doing" }] }] }),
    /waiting for the user to start/,
  );

  assert.equal((await show(cwd, "req-1")).tasks[0].status, "todo");
});

test("启动方式：手动且未开始时，设 stage: build 不受限制", async (t) => {
  const cwd = await projectWithOneRequirement(t);
  const server = await startProjectServer(cwd, t);
  await startMode(server, "manual");

  await runPatch(cwd, { requirements: [{ id: "req-1", stage: "build" }] });

  assert.equal((await show(cwd, "req-1")).stage, "build");
});

test("启动方式：用户点了开始之后，把任务置为进行中的 patch 放行", async (t) => {
  const { cwd, server } = await manualAndNotStarted(t);
  await clickStart(server);

  await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-1", status: "doing" }] }] });

  const req = await show(cwd, "req-1");
  assert.deepEqual({ started: req.build.started, status: req.tasks[0].status }, { started: true, status: "doing" });
});

test("启动方式：旧版页面发出的 implement.start 仍算作开始", async (t) => {
  const { cwd, server } = await manualAndNotStarted(t);

  await postEvent(server.url, { kind: "implement.start", id: "req-1", stage: "implement" });
  await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-1", status: "doing" }] }] });

  assert.equal((await buildOf(cwd)).started, true);
});

test("启动方式：自动开始不受门禁影响", async (t) => {
  const cwd = await projectWithOneRequirement(t);
  await runPatch(cwd, { requirements: [{ id: "req-1", stage: "build" }] });

  await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-1", status: "doing" }] }] });

  const req = await show(cwd, "req-1");
  assert.deepEqual({ started: req.build.started, status: req.tasks[0].status }, { started: true, status: "doing" });
});

test("启动方式：重新进入 Build 后再次要求开始，直到新的一次开始事件", async (t) => {
  const { cwd, server } = await manualAndNotStarted(t);
  await clickStart(server);
  await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-1", status: "doing" }] }] });
  // The review asks for a change: the requirement comes back to Build.
  await runPatch(cwd, { requirements: [{ id: "req-1", stage: "review" }] });
  await runPatch(cwd, { requirements: [{ id: "req-1", stage: "build" }] });
  await assert.rejects(
    runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-2", status: "doing" }] }] }),
    /waiting for the user to start/,
  );

  await clickStart(server);
  await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-2", status: "doing" }] }] });

  assert.equal((await show(cwd, "req-1")).tasks[1].status, "doing");
});

test("启动方式：同一个 patch 里重入 Build 并把任务置为进行中，同样被拒", async (t) => {
  const { cwd, server } = await manualAndNotStarted(t);
  await clickStart(server);
  await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-1", status: "done", tdd: "green" }] }] });
  await runPatch(cwd, { requirements: [{ id: "req-1", stage: "review" }] });

  await assert.rejects(
    () => runPatch(cwd, { requirements: [{ id: "req-1", stage: "build", tasks: [{ id: "t-2", status: "doing" }] }] }),
    /waiting for the user to start Build/,
  );
  assert.equal((await show(cwd, "req-1")).stage, "review");
});

test("启动方式：patch 不能直接写 build", async (t) => {
  const { cwd } = await manualAndNotStarted(t);

  await assert.rejects(
    () => runPatch(cwd, { requirements: [{ id: "req-1", build: { started: true, enteredAfter: 0 } }] }),
    /derived by the server/,
  );
  assert.equal((await buildOf(cwd)).started, false);
});

test("启动方式：等你开始时把全局设置切回自动，视同开始", async (t) => {
  const { cwd, server } = await manualAndNotStarted(t);

  await startMode(server, "auto");
  await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-1", status: "doing" }] }] });

  assert.deepEqual({ started: (await buildOf(cwd)).started, status: (await show(cwd, "req-1")).tasks[0].status }, { started: true, status: "doing" });
});

test("启动方式：等你开始时切回自动视同开始，之后再切回手动不打断这一轮，下次进入 Build 才生效", async (t) => {
  const { cwd, server } = await manualAndNotStarted(t);
  await startMode(server, "auto");

  await startMode(server, "manual");
  await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-1", status: "doing" }] }] });

  assert.deepEqual({ started: (await buildOf(cwd)).started, status: (await show(cwd, "req-1")).tasks[0].status }, { started: true, status: "doing" });

  await runPatch(cwd, { requirements: [{ id: "req-1", stage: "review" }] });
  await runPatch(cwd, { requirements: [{ id: "req-1", stage: "build" }] });
  assert.equal((await buildOf(cwd)).started, false);
});

test("启动方式：运行中把全局设置切到手动，不打断这一轮", async (t) => {
  const cwd = await projectWithOneRequirement(t);
  const server = await startProjectServer(cwd, t);
  await runPatch(cwd, { requirements: [{ id: "req-1", stage: "build", tasks: [{ id: "t-1", status: "doing" }] }] });

  await startMode(server, "manual");
  await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-1", status: "done", tdd: "green" }, { id: "t-2", status: "doing" }] }] });

  assert.deepEqual({ started: (await buildOf(cwd)).started, status: (await show(cwd, "req-1")).tasks[1].status }, { started: true, status: "doing" });
});

test("启动方式：旧状态文件读取时默认为自动开始", async (t) => {
  const cwd = await tempProject(t, "happy-coding-start-");
  await mkdir(join(cwd, ".happy-coding"), { recursive: true });
  await writeFile(join(cwd, ".happy-coding", "state.json"), JSON.stringify({
    project: "旧项目",
    agent: { status: "idle", message: "", handled: 0, since: "2026-01-01T00:00:00.000Z" },
    activeId: "req-1",
    requirements: [{
      id: "req-1",
      title: "旧需求",
      stage: "build",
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

  assert.deepEqual(await buildOf(cwd), { started: true, enteredAfter: 0 });
  await runPatch(cwd, { agent: { message: "迁移后写入" } });
  const saved = JSON.parse(await readFile(join(cwd, ".happy-coding", "state.json"), "utf8"));
  assert.deepEqual(saved.requirements[0].build, { started: true, enteredAfter: 0 });
});

test("启动方式：旧状态文件里的 implement 阶段与字段读取时改名为 Build，下一次写入落盘", async (t) => {
  const cwd = await tempProject(t, "happy-coding-start-");
  await mkdir(join(cwd, ".happy-coding"), { recursive: true });
  await writeFile(join(cwd, ".happy-coding", "state.json"), JSON.stringify({
    project: "旧项目",
    agent: { status: "idle", message: "", handled: 1, since: "2026-01-01T00:00:00.000Z" },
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
      tasks: [{ id: "t-1", title: "旧任务", status: "todo" }],
      reviews: [],
      convergeReports: [],
      thread: [{ who: "agent", stage: "implement", text: "进入实现" }],
      implement: { started: false, enteredAfter: 1 },
    }],
  }), "utf8");
  // The entry came after one event, a manual start: that is what the old field remembers.
  await writeFile(join(cwd, ".happy-coding", "events.jsonl"), `${JSON.stringify({ seq: 1, at: "2026-01-01T00:00:00.000Z", kind: "settings.change", start: "manual" })}\n`, "utf8");

  const req = await show(cwd, "req-1");

  assert.deepEqual([req.stage, req.build, req.thread.map((/** @type {{stage: string}} */ item) => item.stage)], ["build", { started: false, enteredAfter: 1 }, ["build"]]);

  await runPatch(cwd, { agent: { message: "迁移后写入" } });
  const saved = JSON.parse(await readFile(join(cwd, ".happy-coding", "state.json"), "utf8"));
  assert.deepEqual([saved.requirements[0].stage, saved.requirements[0].build, "implement" in saved.requirements[0], saved.requirements[0].thread[0].stage], ["build", { started: false, enteredAfter: 1 }, false, "build"]);
});

// ---- 页面缝 ----

const TASKS = [
  { id: "t-1", title: "搭建列表", status: "todo" },
  { id: "t-2", title: "记录打卡", status: "todo", dependsOn: ["t-1"] },
];

/** A page on a project with these requirements, on the first one's Plan tab. */
async function openPlanPage(t, requirements = [{ id: "req-1", title: "每日习惯打卡", stage: "plan", tasks: TASKS }]) {
  const ui = await openPage(t, { prefix: "happy-coding-start-ui-", requirements, activeId: "req-1" });
  await ui.tabSelected("plan");
  return ui;
}

/** The user picks a manual start in the top bar; the agent acknowledges the change. */
const chooseManual = (ui) => ui.expectPageEvent("改实现启动", () => ui.page.selectOption("#setting-start", "manual"));

/** Waits until the page shows the task list it was opened with. */
const pageHasTasks = (ui) => ui.page.waitForFunction(() => document.querySelector("#build-progress")?.textContent?.includes("共 2 项"), null, { timeout: 8000 });

test("页面 · 启动方式：手动且未开始时，Build 面板显示“等你开始”和「开始实现」，横幅里没有执行者下拉", async (t) => {
  const ui = await openPlanPage(t);
  await chooseManual(ui);
  await runPatch(ui.cwd, { requirements: [{ id: "req-1", stage: "build" }] });
  await ui.tabSelected("build");

  const banner = ui.page.locator("#build-wait");

  assert.equal(await banner.isVisible(), true);
  assert.match(await banner.textContent(), /等你开始/);
  assert.equal(await ui.page.locator("#build-begin").textContent(), "开始实现");
  assert.equal(await banner.locator("select").count(), 0);
});

test("页面 · 启动方式：自动开始时不显示该横幅", async (t) => {
  const ui = await openPlanPage(t);
  await runPatch(ui.cwd, { requirements: [{ id: "req-1", stage: "build" }] });
  await ui.tabSelected("build");
  await pageHasTasks(ui);

  assert.equal(await ui.page.locator("#build-wait").isVisible(), false);
});

test("页面 · 启动方式：点「开始实现」发出 build.start，之后横幅消失", async (t) => {
  const ui = await openPlanPage(t);
  await chooseManual(ui);
  await runPatch(ui.cwd, { requirements: [{ id: "req-1", stage: "build" }] });
  await ui.tabSelected("build");

  const started = await ui.expectPageEvent("开始实现", () => ui.page.click("#build-begin"));

  assert.deepEqual({ kind: started.kind, hasExecutor: "executor" in started, bannerVisible: await ui.page.locator("#build-wait").isVisible() }, { kind: "build.start", hasExecutor: false, bannerVisible: false });
});

test("页面 · 启动方式：Agent 尚未进入 Build 之前，切到 Build 标签不显示“等你开始”", async (t) => {
  const ui = await openPlanPage(t);
  await chooseManual(ui);
  await ui.page.click('.tab[data-tab="build"]');
  await pageHasTasks(ui);

  assert.equal(await ui.page.locator("#build-wait").isVisible(), false);
});

test("页面 · 启动方式：审查要改回到 Build 后，再次显示“等你开始”", async (t) => {
  const ui = await openPlanPage(t);
  await chooseManual(ui);
  await runPatch(ui.cwd, { requirements: [{ id: "req-1", stage: "build" }] });
  await ui.tabSelected("build");
  await ui.expectPageEvent("开始实现", () => ui.page.click("#build-begin"));
  await runPatch(ui.cwd, { requirements: [{ id: "req-1", stage: "review" }] });
  await runPatch(ui.cwd, { requirements: [{ id: "req-1", stage: "build" }] });

  // The page learns of the re-entry with its next poll.
  await ui.page.locator("#build-wait").waitFor({ state: "visible", timeout: 8000 });

  assert.equal(await ui.page.locator("#build-wait").isVisible(), true);
});

test("页面 · 启动方式：旧版页面发出的 implement.start，在对话里读作 Build · 开始实现", async (t) => {
  const ui = await openPlanPage(t);

  await postEvent(new URL(ui.page.url()).origin, { kind: "implement.start", id: "req-1", stage: "implement" });
  await ui.page.waitForFunction(() => document.querySelector("#thread-list .msg-head")?.textContent?.includes("开始实现"), null, { timeout: 8000 });

  assert.deepEqual(await ui.page.locator("#thread-list .msg-head").allTextContents(), ["你 · Build · 开始实现"]);
});
