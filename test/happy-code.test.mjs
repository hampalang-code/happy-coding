import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { appendFile, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const serverScript = fileURLToPath(new URL("../skills/happy-code/server.mjs", import.meta.url));

/** Runs the skill's CLI in `cwd`; settles with stdout, or rejects with stderr. */
function runCli(cwd, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [serverScript, ...args], { cwd, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (c) => { out += String(c); });
    child.stderr.on("data", (c) => { err += String(c); });
    child.once("error", reject);
    child.once("close", (code) => (code === 0 ? resolve(out) : reject(new Error(err || `exit ${code}`))));
    child.stdin.end(input ?? "");
  });
}

const runPatch = (cwd, patch) => runCli(cwd, ["patch"], JSON.stringify(patch)).then(JSON.parse);

/** The requirement as the page sees it: the user's messages merged into the thread. */
const show = async (cwd, id) => JSON.parse(await runCli(cwd, ["show", id]));

async function startProjectServer(cwd) {
  const child = spawn(process.execPath, [serverScript, "serve", "--port", "0"], { cwd, stdio: ["ignore", "pipe", "pipe"] });
  const info = await new Promise((resolve, reject) => {
    let out = "";
    child.stdout.on("data", (c) => {
      out += String(c);
      const nl = out.indexOf("\n");
      if (nl !== -1) resolve(JSON.parse(out.slice(0, nl)));
    });
    child.once("error", reject);
  });
  return { ...info, stop: () => child.kill("SIGKILL") };
}

/** What the page writes to events.jsonl. */
async function postEvent(url, payload) {
  const res = await fetch(`${url}/api/event`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  return { status: res.status, body: await res.json() };
}

const fetchState = async (url) => (await (await fetch(`${url}/api/state`)).json()).state;

test("九阶段工作台：访谈逐轮发送、收敛后生成 PRD；清单勾选直达状态；任务依赖；Implement 门禁问答；Review 决定；Converge 循环上限与最终确认", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "happy-code-ui-"));
  const waitProcs = [];
  let server;
  let browser;
  let page;
  // The page polls inside a try/catch, so a script error would otherwise fail silently.
  const pageErrors = [];
  // confirm() on approval is only a warning: dismissed unless a step says otherwise.
  const dialogs = [];
  let acceptDialogs = false;
  try {
    const patched = await runPatch(cwd, {
      project: "个人成长系统",
      activeId: "req-1",
      requirements: [
        {
          id: "req-1",
          title: "每日习惯打卡",
          stage: "grill",
          questions: [
            {
              id: "q1",
              round: 1,
              title: "首版聚焦哪个核心模块？",
              body: "选择最优先落地的场景。",
              options: [
                { k: "A", text: "每日习惯打卡 + 复盘" },
                { k: "B", text: "长期知识库管理" },
              ],
              rec: { option: "A", why: "每日反馈闭环最快。" },
            },
          ],
          prd: "## 目标\n每天记录 **习惯打卡** 与 `复盘` <script>window.__xss=1</script>\n\n| 模块 | 状态 |\n| --- | --- |\n| 打卡 | **完成** |\n| 复盘 | `计划中` |",
          checklist: [{ id: "c-prd-1", stage: "prd", text: "成功指标是「连续打卡 7 天」" }],
          thread: [{ who: "agent", stage: "prd", text: "PRD 初稿已写好，请审阅。" }],
        },
      ],
    });
    assert.equal(patched.ok, true);
    assert.equal(patched.requirements, 1);

    server = await startProjectServer(cwd);
    // The agent blocks in `wait`; the promise settles with what the page sent.
    const startWait = (label) => {
      const proc = spawn(process.execPath, [serverScript, "wait", "--message", "等待你在页面操作", "--timeout", "20000"], {
        cwd,
        stdio: ["ignore", "pipe", "pipe"],
      });
      waitProcs.push(proc);
      let out = "";
      let err = "";
      proc.stdout.on("data", (c) => { out += String(c); });
      proc.stderr.on("data", (c) => { err += String(c); });
      const done = new Promise((resolve, reject) => {
        proc.once("close", (code) => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error(`${label}: ${err || `wait exited with ${code}`}`))));
      });
      // A wait still pending when the test fails is killed in cleanup; that must not mask the real error.
      done.catch(() => {});
      return done;
    };
    // One page action, one event back, marked handled the way an agent answers.
    const expectPageEvent = async (label, action) => {
      const pending = startWait(label);
      await action();
      const result = await pending;
      await runPatch(cwd, { agent: { handled: result.handledThrough } });
      return { ...result.latest, seq: result.handledThrough, count: result.events.length };
    };
    const stateEventually = async (predicate, what) => {
      for (let i = 0; i < 50; i += 1) {
        const state = await fetchState(server.url);
        if (predicate(state)) return state;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return assert.fail(`state never reached: ${what}`);
    };

    browser = await chromium.launch();
    page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("dialog", async (dialog) => {
      dialogs.push(dialog.message());
      if (acceptDialogs) await dialog.accept();
      else await dialog.dismiss();
    });
    const tabSelected = (tab) => page.waitForFunction(
      (name) => document.querySelector(`[data-tab="${name}"]`)?.getAttribute("aria-selected") === "true",
      tab,
      { timeout: 8000 },
    );

    const round1Pending = startWait("第 1 轮发送");
    await page.goto(server.url, { waitUntil: "networkidle" });
    await page.waitForFunction(() => document.querySelector("#agent-card")?.getAttribute("data-status") === "waiting", null, { timeout: 8000 });
    assert.deepEqual(pageErrors, []);
    assert.match(await page.locator("#agent-status-text").textContent(), /等待你的反馈/);

    await page.click("#toggle-theme");
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "light");

    await page.click('[data-tab="grill"]');
    // Nine tabs in one row; the requirement's own stage is underlined
    assert.equal(await page.locator("[data-tab]").count(), 9);
    assert.equal(await page.locator('[data-tab="grill"]').getAttribute("data-is-stage"), "true");
    assert.equal(await page.locator('[data-tab="prd"]').getAttribute("data-is-stage"), "false");
    assert.equal(await page.locator(".tabs").evaluate((node) => node.scrollWidth <= node.clientWidth), true);
    // 访谈只有一个主提交按钮；收敛前“生成 PRD”只是低调的次要按钮
    assert.equal(await page.locator("#grill-send").getAttribute("class"), "btn primary");
    assert.match(await page.locator("#grill-send").textContent(), /已作答 0 题/);
    assert.equal(await page.locator("#grill-finish").textContent(), "提前生成 PRD");
    assert.equal(await page.locator("#grill-finish").getAttribute("class"), "btn ghost");

    // 第 1 轮：作答后用主按钮发送
    await page.click('[data-q-option="q1:A"]');
    assert.match(await page.locator("#grill-send").textContent(), /已作答 1 题/);
    // 验证聚焦补充输入框并跨过 1 秒轮询后，光标不会丢失且可正常输入
    await page.locator('[data-q-note="q1"]').click();
    await page.waitForTimeout(1200);
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-q-note")), "q1");
    await page.keyboard.type("加上每周复盘");
    await page.click("#grill-send");

    const round1 = await round1Pending;
    assert.equal(round1.latest.kind, "grill.send");
    assert.deepEqual(round1.latest.answers, [{ id: "q1", option: "A", text: "加上每周复盘" }]);
    assert.equal(round1.handledThrough, 1);
    await runPatch(cwd, { agent: { handled: round1.handledThrough } });
    // 发送后回答留在卡片上并标为“已发送”，而不是立刻清空
    await page.waitForFunction(() => document.querySelector('[data-question-id="q1"]')?.textContent?.includes("已发送"));
    assert.equal(await page.locator('[data-q-option="q1:A"]').getAttribute("class"), "q-opt selected");

    // Agent 处理第 1 轮：标记已答，并展开第 2 轮问题，而不是直接进入下一个流程
    await runPatch(cwd, {
      agent: { status: "waiting", message: "请回答第 2 轮问题", handled: round1.handledThrough },
      requirements: [{
        id: "req-1",
        questions: [
          { id: "q1", status: "answered", answer: { option: "A", text: "加上每周复盘" } },
          {
            id: "q2",
            round: 2,
            title: "复盘按什么周期触发？",
            body: "决定提醒节奏。",
            options: [{ k: "A", text: "每周日晚上" }, { k: "B", text: "每月 1 号" }],
            rec: { option: "A", why: "周期短，反馈更及时。" },
          },
        ],
      }],
    });
    await page.waitForSelector('[data-question-id="q2"]');
    assert.match(await page.locator("#grill-progress").textContent(), /第 2 轮 · 已答 1 \/ 共 2 题/);
    assert.match(await page.locator(".round-divider").nth(1).textContent(), /第 2 轮/);
    assert.match(await page.locator('[data-question-id="q1"]').textContent(), /已确认/);
    // 第 1 轮的回答只存在于 events.jsonl，由服务端合并进对话后仍留在右侧
    assert.equal(await page.locator("#thread-list .msg.user").count(), 1);
    assert.match(await page.locator("#thread-list .msg.user").textContent(), /Q1 A：加上每周复盘/);

    // 第 2 轮
    await page.click('[data-q-option="q2:A"]');
    const round2 = await expectPageEvent("#grill-send", () => page.click("#grill-send"));
    assert.equal(round2.kind, "grill.send");
    assert.equal(round2.seq, 2);
    assert.deepEqual(round2.answers.map((/** @type {{id: string, option?: string}} */ a) => [a.id, a.option]), [["q2", "A"]]);

    // 设计树问完后 Agent 标记收敛，页面才高亮“确认并生成 PRD”
    await runPatch(cwd, {
      agent: { status: "waiting", message: "所有关键问题已收敛，可以生成 PRD", handled: round2.seq },
      requirements: [{ id: "req-1", grillReady: true, questions: [{ id: "q2", status: "answered", answer: { option: "A" } }] }],
    });
    await page.waitForFunction(() => document.querySelector("#grill-finish")?.textContent === "确认并生成 PRD");
    assert.equal(await page.locator("#grill-finish").getAttribute("class"), "btn ok");
    const finished = await expectPageEvent("#grill-finish", () => page.click("#grill-finish"));
    assert.equal(finished.kind, "grill.finish");
    await page.waitForFunction(() => document.querySelectorAll("#thread-list .msg.user").length === 3);

    // Agent 写好 PRD：阶段一变，页面自己切到 1. PRD
    await runPatch(cwd, {
      agent: { status: "waiting", handled: finished.seq, message: "PRD 已写好，请审阅" },
      requirements: [{ id: "req-1", stage: "prd", thread: [{ who: "agent", stage: "prd", text: "PRD 初稿已写好，请审阅并勾选清单。" }] }],
    });
    await tabSelected("prd");
    assert.equal(await page.locator("#detail-stage").textContent(), "当前阶段：1. PRD");
    assert.equal(await page.locator('[data-tab="prd"]').getAttribute("data-is-stage"), "true");
    assert.equal(await page.locator("#doc-approve").textContent(), "批准 PRD 并进入设计");
    // Markdown 渲染预览且防 XSS
    assert.equal(await page.locator("#doc-preview h2").textContent(), "目标");
    assert.equal(await page.locator("#doc-preview strong").first().textContent(), "习惯打卡");
    assert.equal(await page.locator("#doc-preview code").first().textContent(), "复盘");
    assert.equal(await page.locator("#doc-preview table th").count(), 2);
    assert.equal(await page.locator("#doc-preview table tbody tr").count(), 2);
    assert.equal(await page.evaluate(() => Boolean(/** @type {any} */ (window).__xss)), false);
    await page.click("#toggle-edit-mode");
    assert.equal(await page.locator("#doc-editor").isVisible(), true);
    await page.click("#toggle-edit-mode");
    assert.equal(await page.locator("#doc-preview").isVisible(), true);

    // 审阅清单是用户自己的：勾选直达状态，不占用 Agent 的事件，也不进对话
    assert.equal(await page.locator('[data-check-item="c-prd-1"]').getAttribute("class"), "check-item open");
    const tickPending = startWait("清单勾选后发送修改意见");
    await page.click('[data-check-item="c-prd-1"] input[type="checkbox"]');
    await page.waitForFunction(() => {
      const row = document.querySelector('[data-check-item="c-prd-1"]');
      return row && !row.classList.contains("open") && row.textContent?.includes("已勾选");
    });
    const ticked = await stateEventually((s) => s.requirements[0].checklist[0].checked === true, "tick folded into state");
    assert.equal(ticked.requirements[0].thread.some((/** @type {{who: string}} */ m) => m.who === "user" && m.text === "已提交编辑"), false);
    assert.deepEqual(JSON.parse(await runCli(cwd, ["poll"])).events, []);
    let tickSettled = false;
    tickPending.then(() => { tickSettled = true; }, () => { tickSettled = true; });
    await new Promise((resolve) => setTimeout(resolve, 1200));
    assert.equal(tickSettled, false, "a tick must not wake the agent's wait");

    await page.fill("#doc-reply", "目标再聚焦一点");
    await page.click("#doc-send");
    const docSent = await tickPending;
    await runPatch(cwd, { agent: { handled: docSent.handledThrough } });
    assert.equal(docSent.latest.kind, "stage.send");
    assert.equal(docSent.latest.stage, "prd");
    assert.equal(docSent.latest.text, "目标再聚焦一点");
    assert.equal(docSent.events.length, 1, "only the send reaches the agent, not the tick before it");

    // 文档面板用自己的按钮批准当前阶段；清单已勾选，所以不弹提醒
    const approvedPrd = await expectPageEvent("#doc-approve", () => page.click("#doc-approve"));
    assert.equal(approvedPrd.kind, "stage.approve");
    assert.equal(approvedPrd.stage, "prd");
    assert.deepEqual(dialogs, []);

    // 2. 设计
    await runPatch(cwd, {
      agent: { status: "waiting", handled: approvedPrd.seq },
      requirements: [{ id: "req-1", stage: "design", design: "## 信息架构\n- 列表页\n- 复盘页" }],
    });
    await tabSelected("design");
    assert.equal(await page.locator("#doc-approve").textContent(), "批准设计并进入 Spec");
    assert.equal(await page.locator("#doc-preview li").count(), 2);
    const approvedDesign = await expectPageEvent("#doc-approve", () => page.click("#doc-approve"));
    assert.equal(approvedDesign.stage, "design");

    // 3. Spec：带着一条未勾选的清单项照样可以批准，只是提醒
    await runPatch(cwd, {
      agent: { status: "waiting", handled: approvedDesign.seq },
      requirements: [{
        id: "req-1",
        stage: "spec",
        spec: "## 验收标准\n1. 可以打卡\n2. 离线也能打卡",
        checklist: [{ id: "c-spec-1", stage: "spec", text: "验收标准 2 要求离线也能打卡，这是你要的吗？" }],
      }],
    });
    await tabSelected("spec");
    await page.waitForSelector('[data-check-item="c-spec-1"]');
    assert.equal(await page.locator("#doc-approve").textContent(), "批准 Spec 并进入 Plan");
    acceptDialogs = true;
    const approvedSpec = await expectPageEvent("#doc-approve", () => page.click("#doc-approve"));
    acceptDialogs = false;
    assert.equal(approvedSpec.stage, "spec");
    assert.equal(dialogs.length, 1);
    assert.match(dialogs[0], /1 项未勾选/);

    // 4. Plan
    await runPatch(cwd, {
      agent: { status: "waiting", handled: approvedSpec.seq },
      requirements: [{ id: "req-1", stage: "plan", plan: "## 架构\n## 测试缝\n- **打卡** `checkin(habit)`：测打卡结果；测不到提醒。运行：`node --test test/checkin.test.mjs`" }],
    });
    await tabSelected("plan");
    assert.equal(await page.locator("#doc-approve").textContent(), "批准计划并进入任务");
    const approvedPlan = await expectPageEvent("#doc-approve", () => page.click("#doc-approve"));
    assert.equal(approvedPlan.stage, "plan");

    // 5. Task：每个任务显示测试缝、TDD 状态和依赖
    await runPatch(cwd, {
      agent: { status: "waiting", handled: approvedPlan.seq, message: "任务清单已生成，请确认顺序与依赖" },
      requirements: [{
        id: "req-1",
        stage: "tasks",
        tasks: [
          { id: "t-1", title: "搭建列表", status: "done", seam: "列表接口", tdd: "green" },
          { id: "t-2", title: "本地存储", status: "doing", seam: "存储接口", tdd: "red", dependsOn: ["t-1"] },
          { id: "t-3", title: "首页样式", status: "todo", tdd: "not-applicable", tddReason: "纯样式调整", dependsOn: ["t-2"] },
        ],
        checklist: [{ id: "c-tasks-1", stage: "tasks", text: "t-3 依赖 t-2，t-2 依赖 t-1，这个顺序符合你的预期" }],
      }],
    });
    await tabSelected("tasks");
    await page.waitForSelector('[data-task-id="t-3"]');
    assert.equal(await page.locator('[data-tdd="red"]').count(), 1);
    assert.equal(await page.locator('[data-tdd="green"]').count(), 1);
    assert.equal(await page.locator('[data-tdd="not-applicable"]').count(), 1);
    assert.match(await page.locator('[data-task-id="t-2"] .task-meta').textContent(), /测试缝：存储接口/);
    assert.equal(await page.locator('[data-task-id="t-2"] .dep-input').inputValue(), "t-1");
    assert.equal(await page.locator('[data-task-id="t-1"] .dep-input').inputValue(), "");
    assert.equal(await page.locator("#tasks-approve").textContent(), "批准任务清单并进入 Implement");
    // 添加任务并声明依赖，再用任务面板自己的按钮同步
    await page.fill("#task-new-title", "补充复盘统计");
    await page.click("#task-add-form button[type='submit']");
    assert.equal(await page.locator(".task-row").count(), 4);
    const addedRow = page.locator(".task-row").nth(3);
    const addedId = await addedRow.getAttribute("data-task-id");
    await addedRow.locator(".dep-input").fill("t-3");
    await addedRow.locator(".dep-input").press("Tab");
    const tasksSent = await expectPageEvent("#tasks-send", () => page.click("#tasks-send"));
    assert.equal(tasksSent.kind, "stage.send");
    assert.equal(tasksSent.stage, "tasks");
    assert.equal(tasksSent.tasks.length, 4);
    assert.equal(tasksSent.tasks[3].id, addedId);
    assert.deepEqual(tasksSent.tasks[3].dependsOn, ["t-3"]);
    assert.deepEqual(tasksSent.removedTaskIds, []);
    // Agent 按 SKILL.md 原样镜像页面发来的清单
    await runPatch(cwd, { requirements: [{ id: "req-1", tasks: tasksSent.tasks }] });
    assert.deepEqual((await show(cwd, "req-1")).tasks.map((/** @type {{id: string}} */ t) => t.id), ["t-1", "t-2", "t-3", addedId]);

    // 在页面上删除任务：事件带上被删的 id
    await page.click(`[data-delete-task="${addedId}"]`);
    assert.equal(await page.locator(".task-row").count(), 3);
    const removalSent = await expectPageEvent("#tasks-send", () => page.click("#tasks-send"));
    assert.equal(removalSent.tasks.length, 3);
    assert.deepEqual(removalSent.removedTaskIds, [addedId]);
    await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [...removalSent.tasks, ...removalSent.removedTaskIds.map((id) => ({ id, delete: true }))] }] });
    assert.deepEqual((await show(cwd, "req-1")).tasks.map((/** @type {{id: string}} */ t) => t.id), ["t-1", "t-2", "t-3"]);

    // “不适用”可以在页面上被否决
    const vetoed = await expectPageEvent('[data-veto-task="t-3"]', () => page.click('[data-veto-task="t-3"]'));
    assert.equal(vetoed.kind, "task.veto");
    assert.equal(vetoed.taskId, "t-3");
    assert.equal(vetoed.tasks.length, 3);

    acceptDialogs = true;
    const approvedTasks = await expectPageEvent("#tasks-approve", () => page.click("#tasks-approve"));
    acceptDialogs = false;
    assert.equal(approvedTasks.kind, "stage.approve");
    assert.equal(approvedTasks.stage, "tasks");
    assert.equal(dialogs.length, 2);

    // 清单还有未确认项：服务端拦住 Implement
    await assert.rejects(
      runPatch(cwd, { agent: { handled: approvedTasks.seq }, requirements: [{ id: "req-1", stage: "implement" }] }),
      /Checklist not confirmed yet \(c-spec-1, c-tasks-1\)/,
    );
    // Agent 改为询问；用户在 6. Implement 里勾选或回答
    await runPatch(cwd, {
      agent: { status: "waiting", handled: approvedTasks.seq, message: "审阅清单还有 2 项未确认（c-spec-1、c-tasks-1），请在 6. Implement 中勾选或回答" },
      requirements: [{ id: "req-1", thread: [{ who: "agent", stage: "tasks", text: "进入实现前，请先确认清单里剩下的 2 项。" }] }],
    });
    await page.click('[data-tab="implement"]');
    await page.waitForSelector('#gate-checklist [data-check-item="c-spec-1"] .check-answer');
    assert.match(await page.locator('#gate-checklist [data-check-item="c-prd-1"]').textContent(), /已勾选/);
    assert.equal(await page.locator("#gate-checklist .check-item.open").count(), 2);
    // 执行顺序按依赖排列：当前任务高亮，后面 waiting 的任务写明在等谁
    assert.deepEqual(
      await page.evaluate(() => [...document.querySelectorAll("[data-impl-task]")].map((/** @type {Element} */ n) => n.getAttribute("data-impl-task"))),
      ["t-1", "t-2", "t-3"],
    );
    assert.equal(await page.locator('[data-impl-task="t-1"]').getAttribute("class"), "impl-row done");
    assert.equal(await page.locator('[data-impl-task="t-2"]').getAttribute("class"), "impl-row current");
    assert.match(await page.locator('[data-impl-task="t-2"]').textContent(), /正在执行/);
    assert.match(await page.locator('[data-impl-task="t-2"] .impl-meta').textContent(), /依赖：t-1/);
    assert.match(await page.locator('[data-impl-task="t-3"] .impl-meta').textContent(), /等待：t-2/);
    await page.click('#gate-checklist [data-check-item="c-tasks-1"] input[type="checkbox"]');
    await page.waitForFunction(() => document.querySelector('#gate-checklist [data-check-item="c-tasks-1"]')?.textContent?.includes("已勾选"));
    await page.fill('[data-check-answer="c-spec-1"]', "要，离线也要能打卡");
    // 输入期间状态变了（Agent 推进了一个任务）：面板不重建，焦点和草稿都在
    await runPatch(cwd, {
      agent: { message: "仍在等待你的确认" },
      requirements: [{ id: "req-1", tasks: [{ id: "t-2", status: "done", tdd: "green" }] }],
    });
    await page.waitForFunction(() => document.querySelector("#agent-status-msg")?.textContent === "仍在等待你的确认");
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-check-answer")), "c-spec-1");
    assert.equal(await page.locator('[data-check-answer="c-spec-1"]').inputValue(), "要，离线也要能打卡");
    assert.equal(await page.locator('[data-impl-task="t-2"]').getAttribute("class"), "impl-row current");
    // 焦点离开后，补上跳过的那次重绘；草稿仍在
    await page.click("#implement-progress");
    await page.waitForFunction(() => document.querySelector('[data-impl-task="t-2"]')?.classList.contains("done"));
    assert.equal(await page.locator('[data-impl-task="t-3"]').getAttribute("class"), "impl-row current");
    assert.equal(await page.locator('[data-check-answer="c-spec-1"]').inputValue(), "要，离线也要能打卡");
    const answered = await expectPageEvent('[data-check-answer-btn="c-spec-1"]', () => page.click('[data-check-answer-btn="c-spec-1"]'));
    assert.equal(answered.kind, "checklist.answer");
    assert.equal(answered.itemId, "c-spec-1");
    assert.match(answered.text, /离线也要能打卡/);

    // Agent 记下用户的回答后进入 Implement
    await runPatch(cwd, {
      agent: { status: "working", handled: answered.seq },
      requirements: [{
        id: "req-1",
        stage: "implement",
        suite: { command: "npm test", passed: 12, failed: 0 },
        checklist: [{ id: "c-spec-1", resolved: "要，离线也要能打卡" }],
        thread: [{ who: "agent", stage: "implement", text: "清单已全部确认，开始实现。" }],
      }],
    });
    await page.waitForFunction(() => document.querySelector('#gate-checklist [data-check-item="c-spec-1"]')?.textContent?.includes("已回答：要，离线也要能打卡"));
    assert.equal(await page.locator("#gate-checklist .check-item.open").count(), 0);
    assert.equal(await page.locator('#gate-checklist [data-check-item="c-spec-1"] .check-answer').count(), 0);
    assert.equal(await page.locator("#implement-suite").textContent(), "完整测试（npm test）：12 通过 / 0 失败");
    assert.match(await page.locator("#implement-progress").textContent(), /已完成 2 \/ 共 3 项/);
    assert.equal(await page.locator('[data-tab="implement"]').getAttribute("data-is-stage"), "true");
    const implementing = await show(cwd, "req-1");
    assert.equal(implementing.stage, "implement");
    assert.equal(implementing.checklist.find((/** @type {{id: string}} */ c) => c.id === "c-tasks-1").checked, true);
    assert.equal(implementing.checklist.find((/** @type {{id: string}} */ c) => c.id === "c-spec-1").resolved, "要，离线也要能打卡");
    // 用户在执行期间留言
    await page.fill("#implement-reply", "存储先做导出");
    const implNote = await expectPageEvent("#implement-send", () => page.click("#implement-send"));
    assert.equal(implNote.kind, "stage.send");
    assert.equal(implNote.stage, "implement");
    assert.equal(implNote.text, "存储先做导出");

    // 7. Review：Agent 提交报告，用户逐条勾选认可的发现在
    await runPatch(cwd, {
      agent: { status: "waiting", handled: implNote.seq, message: "审查报告已提交，请在 7. Review 决定" },
      requirements: [{
        id: "req-1",
        stage: "review",
        suite: { command: "npm test", passed: 41, failed: 0 },
        reviews: [{
          summary: "对照 Spec 与 Plan：验收标准 1 已实现，2 未实现。",
          findings: [
            { severity: "high", title: "离线打卡未实现", detail: "Spec 验收标准 2 要求离线也能打卡。" },
            { severity: "low", title: "打卡接口没有重复打卡的测试", detail: "同一天重复打卡应被拒绝。", taskIds: ["t-2"] },
          ],
        }],
      }],
    });
    await tabSelected("review");
    await page.waitForSelector('[data-report-id="R-001"]');
    assert.equal(await page.locator("#review-list input[data-finding]").count(), 2);
    assert.equal(await page.locator("#review-list input[data-finding]:checked").count(), 2);
    assert.equal(await page.locator("#review-list .severity.sev-high").count(), 1);
    assert.match(await page.locator('[data-finding-id="R-001-2"]').textContent(), /涉及任务：t-2/);
    // 用户只认可第一条
    await page.click('#review-list input[data-finding="R-001-2"]');
    await page.fill("#review-note", "先把离线打卡补上");
    const rework = await expectPageEvent("#review-rework", () => page.click("#review-rework"));
    assert.equal(rework.kind, "review.decide");
    assert.equal(rework.action, "rework");
    assert.deepEqual(rework.findingIds, ["R-001-1"]);
    assert.equal(rework.text, "先把离线打卡补上");

    // Agent 记下决定、追加任务回 Implement，做完后再交一份新报告
    await runPatch(cwd, {
      agent: { status: "working", handled: rework.seq },
      requirements: [{
        id: "req-1",
        stage: "implement",
        reviews: [{ id: "R-001", decision: { action: "rework", findingIds: rework.findingIds } }],
        tasks: [{ id: "t-4", title: "离线打卡", seam: "打卡", dependsOn: ["t-2"] }],
      }],
    });
    await runPatch(cwd, {
      agent: { status: "waiting", message: "补充实现完成，请再审一次" },
      requirements: [{
        id: "req-1",
        stage: "review",
        tasks: [
          { id: "t-2", status: "done", tdd: "green" },
          { id: "t-3", status: "done" },
          { id: "t-4", status: "done", tdd: "green" },
        ],
        reviews: [{ summary: "离线打卡已补上，没有新问题。", findings: [] }],
      }],
    });
    await page.waitForSelector('[data-report-id="R-002"]');
    // 已决定的报告不能再改；新报告等待决定
    assert.match(await page.locator('[data-report-id="R-001"]').textContent(), /你的决定：要改/);
    assert.equal(await page.locator("#review-list input[data-finding]").count(), 0);
    const passed = await expectPageEvent("#review-pass", () => page.click("#review-pass"));
    assert.equal(passed.kind, "review.decide");
    assert.equal(passed.action, "pass");
    assert.deepEqual(passed.findingIds, []);

    // 8. Converge：未收敛的报告带出缺口任务，再回 Implement
    await runPatch(cwd, {
      agent: { status: "working", handled: passed.seq },
      requirements: [{
        id: "req-1",
        stage: "converge",
        reviews: [{ id: "R-002", decision: { action: "pass", findingIds: [] } }],
        convergeReports: [{
          verdict: "Not converged",
          summary: "Spec 验收标准 1–2、Plan 的模块都已核对；导出有缺口。",
          gaps: [{ title: "导出 CSV 未实现", detail: "Plan §API 列出了导出。", taskIds: ["t-5"] }],
        }],
        tasks: [{ id: "t-5", title: "导出 CSV", seam: "导出" }],
      }],
    });
    await tabSelected("converge");
    await page.waitForSelector('[data-converge-report="C-001"]');
    assert.equal(await page.locator('[data-converge-report="C-001"] .verdict').textContent(), "Not converged · 未收敛");
    assert.match(await page.locator('[data-converge-report="C-001"] .gap').textContent(), /已追加为任务：t-5/);
    assert.equal(await page.locator("#converge-continue").isVisible(), false);
    assert.equal(await page.locator("#converge-confirm").isVisible(), false);

    // 仍未收敛：第 3 份未收敛报告后，Agent 被循环上限拦住，页面才给出“继续循环”
    await runPatch(cwd, { requirements: [{ id: "req-1", stage: "implement" }] });
    await runPatch(cwd, {
      agent: { status: "waiting", message: "排序规则仍与 Spec 相反，已暂停，等你决定" },
      requirements: [{
        id: "req-1",
        stage: "converge",
        convergeReports: [
          { verdict: "Not converged", summary: "导出已实现，分页缺失。", gaps: [{ title: "分页缺失" }] },
          { verdict: "Not converged", summary: "分页已实现，排序方向仍与 Spec 相反。", gaps: [{ title: "排序方向相反" }] },
        ],
      }],
    });
    await page.waitForFunction(() => document.querySelectorAll("[data-converge-report]").length === 3);
    assert.match(await page.locator("#converge-progress").textContent(), /未收敛 3 次/);
    assert.match(await page.locator(".capped").textContent(), /已连续 3 轮未收敛/);
    assert.equal(await page.locator("#converge-continue").isVisible(), true);
    assert.equal(await page.locator("#converge-confirm").isVisible(), false);
    await page.fill("#converge-reply", "继续，这次先对齐排序规则");
    const continued = await expectPageEvent("#converge-continue", () => page.click("#converge-continue"));
    assert.equal(continued.kind, "converge.continue");
    assert.equal(continued.rounds, 3);
    assert.equal(continued.text, "继续，这次先对齐排序规则");

    // 用户的明确同意让 Agent 再走一轮；收敛后等用户确认完成
    await runPatch(cwd, {
      agent: { status: "working", handled: continued.seq },
      requirements: [{
        id: "req-1",
        stage: "implement",
        loopApproval: { note: continued.text, afterReport: continued.rounds },
        tasks: [{ id: "t-6", title: "排序方向", seam: "列表接口" }],
      }],
    });
    await runPatch(cwd, {
      agent: { status: "waiting", message: "收敛报告：已收敛，请确认完成" },
      requirements: [{ id: "req-1", stage: "converge", convergeReports: [{ verdict: "Converged", summary: "全部对齐。", gaps: [] }] }],
    });
    await page.waitForSelector('[data-converge-report="C-004"]');
    assert.equal(await page.locator('[data-converge-report="C-004"] .verdict').textContent(), "Converged · 已收敛");
    assert.equal(await page.locator("#converge-continue").isVisible(), false);
    assert.equal(await page.locator("#converge-confirm").isVisible(), true);
    const confirmed = await expectPageEvent("#converge-confirm", () => page.click("#converge-confirm"));
    assert.equal(confirmed.kind, "stage.approve");
    assert.equal(confirmed.stage, "converge");
    await runPatch(cwd, { agent: { status: "idle", handled: confirmed.seq }, requirements: [{ id: "req-1", stage: "done" }] });
    await page.waitForFunction(() => document.querySelector("#detail-stage")?.textContent === "当前阶段：已完成");
    assert.equal(await page.locator("#req-list .req-item.active .req-stage").textContent(), "已完成");
    assert.equal(await page.locator("#converge-confirm").isVisible(), false);

    assert.equal(dialogs.length, 2);
    assert.deepEqual(pageErrors, []);
  } catch (err) {
    // What the page showed when it went wrong: the failing step is otherwise invisible.
    if (page) {
      await page.screenshot({ path: join(tmpdir(), "happy-code-fail.png") }).catch(() => {});
      console.error("toast:", await page.locator("#toast").textContent().catch(() => "?"), "| stage:", await page.locator("#detail-stage").textContent().catch(() => "?"));
      console.error("agent:", await page.locator("#agent-status-msg").textContent().catch(() => "?"), "| pageErrors:", pageErrors);
      console.error("dialogs:", JSON.stringify(dialogs));
    }
    throw err;
  } finally {
    if (browser) await browser.close();
    for (const proc of waitProcs) proc.kill("SIGKILL");
    if (server) server.stop();
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("任务只有在测试通过，或写明原因的“不适用”后才能标记已完成；被拒绝的 patch 不落盘", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "happy-code-gate-"));
  const stateFile = join(cwd, ".happy-code", "state.json");
  const task = { id: "T-001", title: "结算接口", status: "done" };
  try {
    await assert.rejects(
      runPatch(cwd, { requirements: [{ id: "req-1", title: "门禁", tasks: [task] }] }),
      /T-001 is done but its tests have not passed/,
    );
    await assert.rejects(readFile(stateFile, "utf8"));

    await assert.rejects(
      runPatch(cwd, { requirements: [{ id: "req-1", title: "门禁", tasks: [{ ...task, tdd: "not-applicable" }] }] }),
      /T-001: tddReason is required/,
    );

    const accepted = await runPatch(cwd, {
      requirements: [{
        id: "req-1",
        title: "门禁",
        tasks: [
          { ...task, tdd: "green", seam: "结算" },
          { id: "T-002", title: "样式", status: "done", tdd: "not-applicable", tddReason: "纯样式调整" },
          { id: "T-003", title: "导出", status: "doing", tdd: "red" },
        ],
        suite: { command: "npm test", passed: 3, failed: 0 },
      }],
    });
    assert.equal(accepted.ok, true);

    // 之后同样受约束：把已完成的任务改回红会被拒绝，已保存的数据原样保留
    await assert.rejects(
      runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "T-001", title: "结算接口", status: "done", tdd: "red" }] }] }),
      /T-001 is done/,
    );
    const saved = JSON.parse(await readFile(stateFile, "utf8"));
    assert.equal(saved.requirements[0].tasks.length, 3);
    assert.equal(saved.requirements[0].suite.failed, 0);
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("任务按 id 合并：局部更新不丢字段，可追加、可删除；依赖不存在或成环的 patch 被拒绝且不落盘", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "happy-code-deps-"));
  const stateFile = join(cwd, ".happy-code", "state.json");
  try {
    await runPatch(cwd, {
      requirements: [{
        id: "req-1",
        title: "依赖",
        tasks: [
          { id: "T-001", title: "存储", status: "done", seam: "存储", tdd: "green" },
          { id: "T-002", title: "打卡", status: "todo", seam: "打卡", dependsOn: ["T-001"] },
        ],
      }],
    });

    await assert.rejects(
      runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "T-003", title: "今日列表", dependsOn: ["T-009"] }] }] }),
      /T-003: dependsOn must list ids of tasks in this requirement/,
    );
    await assert.rejects(
      runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "T-001", dependsOn: ["T-002"] }] }] }),
      /Task dependency cycle: T-001 → T-002 → T-001/,
    );
    await assert.rejects(
      runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "T-002", status: "finished" }] }] }),
      /T-002: status must be "todo", "doing" or "done"/,
    );
    const savedAfterRejects = JSON.parse(await readFile(stateFile, "utf8"));
    assert.deepEqual(savedAfterRejects.requirements[0].tasks.map((/** @type {{id: string}} */ t) => t.id), ["T-001", "T-002"]);
    assert.equal(savedAfterRejects.requirements[0].tasks[0].dependsOn, undefined);

    // 局部更新只改它点名的字段
    await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "T-002", status: "doing", tdd: "red" }] }] });
    const progressed = await show(cwd, "req-1");
    assert.deepEqual(
      progressed.tasks.map((/** @type {object} */ t) => t),
      [
        { id: "T-001", title: "存储", status: "done", seam: "存储", tdd: "green" },
        { id: "T-002", title: "打卡", status: "doing", seam: "打卡", dependsOn: ["T-001"], tdd: "red" },
      ],
    );

    // 追加：新任务默认 todo；没有标题的新任务被拒绝
    await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "T-003", title: "今日列表", seam: "今日列表", dependsOn: ["T-002"] }] }] });
    await assert.rejects(
      runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "T-004" }] }] }),
      /New task T-004 needs a title/,
    );
    assert.deepEqual(
      (await show(cwd, "req-1")).tasks.map((/** @type {{id: string, status: string}} */ t) => [t.id, t.status]),
      [["T-001", "done"], ["T-002", "doing"], ["T-003", "todo"]],
    );

    // 删除：还有任务依赖它时被拒绝；同一个 patch 里先改依赖再删除
    await assert.rejects(
      runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "T-002", delete: true }] }] }),
      /T-003: dependsOn must list ids of tasks in this requirement/,
    );
    await runPatch(cwd, {
      requirements: [{ id: "req-1", tasks: [{ id: "T-003", dependsOn: ["T-001"] }, { id: "T-002", delete: true }] }],
    });
    const removed = await show(cwd, "req-1");
    assert.deepEqual(removed.tasks.map((/** @type {{id: string}} */ t) => t.id), ["T-001", "T-003"]);
    assert.deepEqual(removed.tasks[1].dependsOn, ["T-001"]);
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("审阅清单只能由用户勾选，且不占用 Agent 的事件；Implement 被清单门禁与收敛循环上限拦住，审查与收敛报告是只增的历史", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "happy-code-checklist-"));
  let server;
  try {
    await runPatch(cwd, {
      requirements: [{
        id: "req-1",
        title: "门禁",
        stage: "tasks",
        prd: "## 目标",
        checklist: [
          { id: "c-prd-1", stage: "prd", text: "成功指标是「连续打卡 7 天」" },
          { id: "c-tasks-1", stage: "tasks", text: "T-002 在 T-001 之后" },
        ],
        tasks: [
          { id: "T-001", title: "存储", status: "todo" },
          { id: "T-002", title: "打卡", status: "todo", dependsOn: ["T-001"] },
        ],
      }],
    });

    // Agent 不能替用户勾选，也不能凭空造出不完整的清单项或旧阶段名
    await assert.rejects(
      runPatch(cwd, { requirements: [{ id: "req-1", checklist: [{ id: "c-prd-1", checked: true }] }] }),
      /c-prd-1: only the user can tick it/,
    );
    await assert.rejects(
      runPatch(cwd, { requirements: [{ id: "req-1", checklist: [{ id: "c-x", text: "没有阶段" }] }] }),
      /New checklist item c-x needs a stage and text/,
    );
    await assert.rejects(
      runPatch(cwd, { requirements: [{ id: "req-1", stage: "requirement" }] }),
      /unknown stage "requirement"/,
    );
    await assert.rejects(
      runPatch(cwd, { requirements: [{ id: "req-1", stage: "implement" }] }),
      /Checklist not confirmed yet \(c-prd-1, c-tasks-1\): ask the user/,
    );

    server = await startProjectServer(cwd);
    // 用户在页面勾选：只进 events.jsonl，由服务端折入 state
    assert.equal((await postEvent(server.url, { kind: "checklist.toggle", id: "req-1", stage: "prd", itemId: "c-prd-1", checked: "maybe" })).status, 400);
    assert.equal((await postEvent(server.url, { kind: "checklist.toggle", id: "req-1", stage: "prd", itemId: "c-prd-1", checked: true })).status, 201);
    assert.equal((await fetchState(server.url)).requirements[0].checklist[0].checked, true);
    // 勾选不交给 Agent：poll 为空，wait 等不到它，对话里也没有它
    assert.deepEqual(JSON.parse(await runCli(cwd, ["poll"])).events, []);
    await assert.rejects(runCli(cwd, ["wait", "--timeout", "800"]), /WAIT_TIMEOUT/);
    assert.equal((await fetchState(server.url)).requirements[0].thread.length, 0);
    // 再勾一次取消
    await postEvent(server.url, { kind: "checklist.toggle", id: "req-1", stage: "prd", itemId: "c-prd-1", checked: false });
    assert.equal((await fetchState(server.url)).requirements[0].checklist[0].checked, false);
    await postEvent(server.url, { kind: "checklist.toggle", id: "req-1", stage: "prd", itemId: "c-prd-1", checked: true });

    // 还差一项：记下用户的回答后放行，勾选结果随下一次写入落盘
    await assert.rejects(
      runPatch(cwd, { requirements: [{ id: "req-1", stage: "implement" }] }),
      /Checklist not confirmed yet \(c-tasks-1\)/,
    );
    await runPatch(cwd, {
      requirements: [{ id: "req-1", stage: "implement", checklist: [{ id: "c-tasks-1", resolved: "用户：是的" }], tasks: [{ id: "T-001", status: "doing" }] }],
    });
    const saved = JSON.parse(await readFile(join(cwd, ".happy-code", "state.json"), "utf8"));
    assert.equal(saved.requirements[0].checklist[0].checked, true);
    assert.equal(saved.requirements[0].checklist[1].resolved, "用户：是的");
    // 进入 Implement 后，Agent 新增的未确认项同样拦住后续 patch
    await assert.rejects(
      runPatch(cwd, { requirements: [{ id: "req-1", checklist: [{ id: "c-impl-1", stage: "implement", text: "导出用 CSV 还是 JSON？" }] }] }),
      /Checklist not confirmed yet \(c-impl-1\)/,
    );

    // 收敛循环上限：3 轮未收敛后，回到 Implement 被拒绝
    const notConverged = (title) => ({ verdict: "Not converged", summary: `${title} 仍缺失`, gaps: [{ title }] });
    await runPatch(cwd, { requirements: [{ id: "req-1", stage: "converge", convergeReports: [notConverged("A")] }] });
    await runPatch(cwd, { requirements: [{ id: "req-1", stage: "implement" }] });
    await runPatch(cwd, { requirements: [{ id: "req-1", stage: "converge", convergeReports: [notConverged("B")] }] });
    await runPatch(cwd, { requirements: [{ id: "req-1", stage: "implement" }] });
    await runPatch(cwd, { requirements: [{ id: "req-1", stage: "converge", convergeReports: [notConverged("C")] }] });
    assert.deepEqual((await show(cwd, "req-1")).convergeReports.map((/** @type {{id: string}} */ r) => r.id), ["C-001", "C-002", "C-003"]);
    await assert.rejects(
      runPatch(cwd, { requirements: [{ id: "req-1", stage: "implement" }] }),
      /converge loop has run 3 rounds without converging/,
    );
    // 其它阶段不受影响；同意必须对得上轮数
    await runPatch(cwd, { requirements: [{ id: "req-1", stage: "review" }] });
    await assert.rejects(
      runPatch(cwd, { requirements: [{ id: "req-1", stage: "implement", loopApproval: { note: "继续", afterReport: 2 } }] }),
      /converge loop has run 3 rounds/,
    );
    await runPatch(cwd, { requirements: [{ id: "req-1", stage: "implement", loopApproval: { note: "继续，重点看 C", afterReport: 3 } }] });
    // 再走一轮仍未收敛：需要新的同意
    await runPatch(cwd, { requirements: [{ id: "req-1", stage: "converge", convergeReports: [notConverged("D")] }] });
    await assert.rejects(
      runPatch(cwd, { requirements: [{ id: "req-1", stage: "implement" }] }),
      /converge loop has run 4 rounds/,
    );

    // 审查报告只能追加；已有报告只接受用户的决定
    await assert.rejects(
      runPatch(cwd, { requirements: [{ id: "req-1", stage: "review", reviews: [{ summary: "没有 findings" }] }] }),
      /Review R-001 needs a findings array/,
    );
    await assert.rejects(
      runPatch(cwd, { requirements: [{ id: "req-1", stage: "review", reviews: [{ findings: [{ severity: "huge", title: "x" }] }] }] }),
      /R-001: finding 1 severity must be high, medium or low/,
    );
    await runPatch(cwd, {
      requirements: [{
        id: "req-1",
        stage: "review",
        reviews: [{ summary: "两处", findings: [{ severity: "high", title: "空状态缺失", detail: "首次打开没有引导。" }, { title: "缺少测试" }] }],
      }],
    });
    const reviewed = await show(cwd, "req-1");
    assert.equal(reviewed.reviews[0].id, "R-001");
    assert.deepEqual(reviewed.reviews[0].findings.map((/** @type {{id: string, severity: string}} */ f) => [f.id, f.severity]), [["R-001-1", "high"], ["R-001-2", "medium"]]);
    await assert.rejects(
      runPatch(cwd, { requirements: [{ id: "req-1", reviews: [{ id: "R-001", summary: "改写报告" }] }] }),
      /Only a decision \{ action: "rework" \| "pass", findingIds: \[\.\.\.] \} may be merged into report R-001/,
    );
    await runPatch(cwd, { requirements: [{ id: "req-1", reviews: [{ id: "R-001", decision: { action: "rework", findingIds: ["R-001-1"] } }] }] });
    const decided = await show(cwd, "req-1");
    assert.equal(decided.reviews[0].summary, "两处");
    assert.deepEqual(decided.reviews[0].decision.findingIds, ["R-001-1"]);
    await assert.rejects(
      runPatch(cwd, { requirements: [{ id: "req-1", convergeReports: [{ summary: "没有结论" }] }] }),
      /Converge report C-005: verdict must be "Converged" or "Not converged"/,
    );
    await runPatch(cwd, { requirements: [{ id: "req-1", stage: "converge", convergeReports: [{ verdict: "Converged", summary: "全部对齐", gaps: [] }] }] });
    const converged = await show(cwd, "req-1");
    assert.equal(converged.convergeReports.length, 5);
    assert.deepEqual(converged.convergeReports.map((/** @type {{verdict: string}} */ r) => r.verdict), ["Not converged", "Not converged", "Not converged", "Not converged", "Converged"]);

    // 对话里用户的发言由服务端从事件生成
    for (const event of [
      { kind: "stage.approve", id: "req-1", stage: "tasks", tasks: [] },
      { kind: "checklist.answer", id: "req-1", stage: "implement", itemId: "c-prd-1" },
      { kind: "review.decide", id: "req-1", stage: "review", action: "pass", findingIds: [] },
      { kind: "converge.continue", id: "req-1", stage: "converge", rounds: 4 },
    ]) {
      assert.equal((await postEvent(server.url, event)).status, 201);
    }
    const thread = (await fetchState(server.url)).requirements[0].thread;
    assert.deepEqual(
      thread.filter((/** @type {{who: string}} */ m) => m.who === "user").map((/** @type {{text: string}} */ m) => m.text),
      ["已批准「任务清单」", "确认清单项「c-prd-1」", "审查结论：通过，进入收敛", "要求继续收敛循环"],
    );
  } finally {
    if (server) server.stop();
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("旧版数据（requirement 字段与 requirement 阶段）读取时自动迁移为 PRD", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "happy-code-legacy-"));
  const stateFile = join(cwd, ".happy-code", "state.json");
  try {
    await mkdir(join(cwd, ".happy-code"), { recursive: true });
    await writeFile(stateFile, JSON.stringify({
      project: "旧项目",
      agent: { status: "idle", message: "", handled: 0, since: "2026-01-01T00:00:00.000Z" },
      activeId: "req-1",
      requirements: [{
        id: "req-1",
        title: "旧需求",
        stage: "requirement",
        requirement: "## 目标\n旧文档",
        design: "## 设计",
        questions: [],
        tasks: [{ id: "t-1", title: "旧任务", status: "todo" }],
        thread: [],
      }],
    }), "utf8");

    const migrated = await show(cwd, "req-1");
    assert.equal(migrated.stage, "prd");
    assert.equal(migrated.prd, "## 目标\n旧文档");
    assert.equal("requirement" in migrated, false);
    assert.equal(migrated.design, "## 设计");
    assert.deepEqual([migrated.spec, migrated.plan], ["", ""]);
    assert.deepEqual([migrated.checklist, migrated.reviews, migrated.convergeReports], [[], [], []]);

    // 下一次写入把迁移结果落盘
    await runPatch(cwd, { agent: { handled: 0 } });
    const saved = JSON.parse(await readFile(stateFile, "utf8"));
    assert.equal(saved.requirements[0].stage, "prd");
    assert.equal(saved.requirements[0].prd, "## 目标\n旧文档");
    assert.equal("requirement" in saved.requirements[0], false);
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("ensure 复用同一版本的服务；server.mjs 更新后替换旧进程，而不是继续运行旧代码", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "happy-code-project-"));
  const skillDir = await mkdtemp(join(tmpdir(), "happy-code-skill-"));
  const skillRoot = dirname(serverScript);
  const script = join(skillDir, "server.mjs");
  const spawned = [];
  try {
    // A private copy of the skill, so "updating server.mjs" does not touch the real one.
    await copyFile(join(skillRoot, "server.mjs"), script);
    await copyFile(join(skillRoot, "index.html"), join(skillDir, "index.html"));
    const ensure = async () => {
      const out = await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [script, "ensure"], { cwd, stdio: ["ignore", "pipe", "pipe"] });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (c) => { stdout += String(c); });
        child.stderr.on("data", (c) => { stderr += String(c); });
        child.once("close", (code) => (code === 0 ? resolve(stdout) : reject(new Error(stderr || `ensure exited with ${code}`))));
      });
      const info = JSON.parse(out);
      if (info.pid) spawned.push(info.pid);
      return info;
    };
    const health = async (url) => (await fetch(`${url}/api/health`)).json();

    const first = await ensure();
    assert.equal(first.started, true);
    const healthBefore = await health(first.url);

    const second = await ensure();
    assert.equal(second.started, false);
    assert.equal(second.pid, first.pid);

    await appendFile(script, "\n// a newer version of the skill\n");
    const third = await ensure();
    assert.equal(third.started, true);
    assert.equal(third.restarted, true);
    assert.notEqual(third.pid, first.pid);
    assert.notEqual((await health(third.url)).build, healthBefore.build);
    assert.throws(() => process.kill(first.pid, 0));
  } finally {
    for (const pid of spawned) {
      try { process.kill(pid); } catch { /* already gone */ }
    }
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    await rm(skillDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
