import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { openPage, postEvent, runPatch, show, startProjectServer, tempProject } from "./harness.mjs";

/** A project with one requirement whose Plan holds two tasks, the second after the first. */
async function projectWithOneRequirement(t) {
  const cwd = await tempProject(t, "happy-code-start-");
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

/** The user asked for a manual start; the agent then opened Implement, which now waits for the user. */
async function manualAndNotStarted(t) {
  const cwd = await projectWithOneRequirement(t);
  const server = await startProjectServer(cwd, t);
  await postEvent(server.url, { kind: "settings.change", start: "manual" });
  await runPatch(cwd, { requirements: [{ id: "req-1", stage: "implement" }] });
  return { cwd, server };
}

const clickStart = (server) => postEvent(server.url, { kind: "implement.start", id: "req-1", stage: "implement" });
const startMode = (server, start) => postEvent(server.url, { kind: "settings.change", start });
const implementOf = async (cwd) => (await show(cwd, "req-1")).implement;

test("启动方式：全局设为手动后进入 Implement，这一轮是手动且未开始", async (t) => {
  const { cwd } = await manualAndNotStarted(t);

  assert.deepEqual(await implementOf(cwd), { started: false, enteredAfter: 1 });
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
  await startMode(server, "manual");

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
  await runPatch(cwd, { requirements: [{ id: "req-1", stage: "implement" }] });

  await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-1", status: "doing" }] }] });

  const req = await show(cwd, "req-1");
  assert.deepEqual({ started: req.implement.started, status: req.tasks[0].status }, { started: true, status: "doing" });
});

test("启动方式：重新进入 implement 后再次要求开始，直到新的一次开始事件", async (t) => {
  const { cwd, server } = await manualAndNotStarted(t);
  await clickStart(server);
  await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-1", status: "doing" }] }] });
  // The review asks for a change: the requirement comes back to Implement.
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

test("启动方式：patch 不能直接写 implement", async (t) => {
  const { cwd } = await manualAndNotStarted(t);

  await assert.rejects(
    () => runPatch(cwd, { requirements: [{ id: "req-1", implement: { started: true, enteredAfter: 0 } }] }),
    /derived by the server/,
  );
  assert.equal((await implementOf(cwd)).started, false);
});

test("启动方式：等你开始时把全局设置切回自动，视同开始", async (t) => {
  const { cwd, server } = await manualAndNotStarted(t);

  await startMode(server, "auto");
  await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-1", status: "doing" }] }] });

  assert.deepEqual({ started: (await implementOf(cwd)).started, status: (await show(cwd, "req-1")).tasks[0].status }, { started: true, status: "doing" });
});

test("启动方式：等你开始时切回自动视同开始，之后再切回手动不打断这一轮，下次进入 Implement 才生效", async (t) => {
  const { cwd, server } = await manualAndNotStarted(t);
  await startMode(server, "auto");

  await startMode(server, "manual");
  await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-1", status: "doing" }] }] });

  assert.deepEqual({ started: (await implementOf(cwd)).started, status: (await show(cwd, "req-1")).tasks[0].status }, { started: true, status: "doing" });

  await runPatch(cwd, { requirements: [{ id: "req-1", stage: "review" }] });
  await runPatch(cwd, { requirements: [{ id: "req-1", stage: "implement" }] });
  assert.equal((await implementOf(cwd)).started, false);
});

test("启动方式：运行中把全局设置切到手动，不打断这一轮", async (t) => {
  const cwd = await projectWithOneRequirement(t);
  const server = await startProjectServer(cwd, t);
  await runPatch(cwd, { requirements: [{ id: "req-1", stage: "implement", tasks: [{ id: "t-1", status: "doing" }] }] });

  await startMode(server, "manual");
  await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-1", status: "done", tdd: "green" }, { id: "t-2", status: "doing" }] }] });

  assert.deepEqual({ started: (await implementOf(cwd)).started, status: (await show(cwd, "req-1")).tasks[1].status }, { started: true, status: "doing" });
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

  assert.deepEqual(await implementOf(cwd), { started: true, enteredAfter: 0 });
  await runPatch(cwd, { agent: { message: "迁移后写入" } });
  const saved = JSON.parse(await readFile(join(cwd, ".happy-code", "state.json"), "utf8"));
  assert.deepEqual(saved.requirements[0].implement, { started: true, enteredAfter: 0 });
});

// ---- 页面缝 ----

const TASKS = [
  { id: "t-1", title: "搭建列表", status: "todo" },
  { id: "t-2", title: "记录打卡", status: "todo", dependsOn: ["t-1"] },
];

/** A page on a project with these requirements, on the first one's Plan tab. */
async function openPlanPage(t, requirements = [{ id: "req-1", title: "每日习惯打卡", stage: "plan", tasks: TASKS }]) {
  const ui = await openPage(t, { prefix: "happy-code-start-ui-", requirements, activeId: "req-1" });
  await ui.tabSelected("plan");
  return ui;
}

/** The user picks a manual start in the top bar; the agent acknowledges the change. */
const chooseManual = (ui) => ui.expectPageEvent("改实现启动", () => ui.page.selectOption("#setting-start", "manual"));

/** Waits until the page shows the task list it was opened with. */
const pageHasTasks = (ui) => ui.page.waitForFunction(() => document.querySelector("#implement-progress")?.textContent?.includes("共 2 项"), null, { timeout: 8000 });

test("页面 · 启动方式：手动且未开始时，Implement 面板显示“等你开始”和「开始实现」，横幅里没有执行者下拉", async (t) => {
  const ui = await openPlanPage(t);
  await chooseManual(ui);
  await runPatch(ui.cwd, { requirements: [{ id: "req-1", stage: "implement" }] });
  await ui.tabSelected("implement");

  const banner = ui.page.locator("#implement-wait");

  assert.equal(await banner.isVisible(), true);
  assert.match(await banner.textContent(), /等你开始/);
  assert.equal(await ui.page.locator("#implement-begin").textContent(), "开始实现");
  assert.equal(await banner.locator("select").count(), 0);
});

test("页面 · 启动方式：自动开始时不显示该横幅", async (t) => {
  const ui = await openPlanPage(t);
  await runPatch(ui.cwd, { requirements: [{ id: "req-1", stage: "implement" }] });
  await ui.tabSelected("implement");
  await pageHasTasks(ui);

  assert.equal(await ui.page.locator("#implement-wait").isVisible(), false);
});

test("页面 · 启动方式：点「开始实现」发出 implement.start，之后横幅消失", async (t) => {
  const ui = await openPlanPage(t);
  await chooseManual(ui);
  await runPatch(ui.cwd, { requirements: [{ id: "req-1", stage: "implement" }] });
  await ui.tabSelected("implement");

  const started = await ui.expectPageEvent("开始实现", () => ui.page.click("#implement-begin"));

  assert.deepEqual({ kind: started.kind, hasExecutor: "executor" in started, bannerVisible: await ui.page.locator("#implement-wait").isVisible() }, { kind: "implement.start", hasExecutor: false, bannerVisible: false });
});

test("页面 · 启动方式：Agent 尚未进入 Implement 之前，切到 Implement 标签不显示“等你开始”", async (t) => {
  const ui = await openPlanPage(t);
  await chooseManual(ui);
  await ui.page.click('.tab[data-tab="implement"]');
  await pageHasTasks(ui);

  assert.equal(await ui.page.locator("#implement-wait").isVisible(), false);
});

test("页面 · 启动方式：审查要改回到 Implement 后，再次显示“等你开始”", async (t) => {
  const ui = await openPlanPage(t);
  await chooseManual(ui);
  await runPatch(ui.cwd, { requirements: [{ id: "req-1", stage: "implement" }] });
  await ui.tabSelected("implement");
  await ui.expectPageEvent("开始实现", () => ui.page.click("#implement-begin"));
  await runPatch(ui.cwd, { requirements: [{ id: "req-1", stage: "review" }] });
  await runPatch(ui.cwd, { requirements: [{ id: "req-1", stage: "implement" }] });

  // The page learns of the re-entry with its next poll.
  await ui.page.locator("#implement-wait").waitFor({ state: "visible", timeout: 8000 });

  assert.equal(await ui.page.locator("#implement-wait").isVisible(), true);
});
