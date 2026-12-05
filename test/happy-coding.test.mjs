import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fetchState, postEvent, runCli, runPatch, serverScript, show, startBrowser, startProjectServer, tempProject } from "./harness.mjs";

/** A page on an empty project: the left pane starts with nothing in it. */
async function emptyProjectPage(t) {
  const ui = await startBrowser(t, "happy-coding-left-pane-");
  await runPatch(ui.cwd, { project: "个人成长系统", requirements: [] });
  await ui.open();
  return ui;
}

/** The user creates a requirement in the left pane; the agent then records it, as it does on `req.create`. */
async function newRequirement(ui, title) {
  ui.promptText = title;
  const created = await ui.expectPageEvent("新建需求", () => ui.page.click("#add-req"));
  await runPatch(ui.cwd, { requirements: [{ id: created.id, title: created.title }] });
  return created;
}

test("左栏：新建需求会通知 Agent", async (t) => {
  const ui = await emptyProjectPage(t);

  const created = await newRequirement(ui, "周报邮件");

  assert.equal(created.kind, "req.create");
  assert.equal(created.title, "周报邮件");
});

test("左栏：新建的需求出现在需求列表里", async (t) => {
  const ui = await emptyProjectPage(t);

  await newRequirement(ui, "周报邮件");
  await ui.page.waitForSelector("#req-list .req-item");

  assert.equal(await ui.page.locator("#req-list .req-item .req-title").textContent(), "周报邮件");
});

test("左栏：新建的需求成为当前需求，停在 Grilling 阶段", async (t) => {
  const ui = await emptyProjectPage(t);

  await newRequirement(ui, "周报邮件");
  await ui.page.waitForFunction(() => document.querySelector("#detail-title")?.textContent === "周报邮件", null, { timeout: 8000 });

  assert.deepEqual(
    [await ui.page.locator("#detail-title").textContent(), await ui.page.locator("#detail-stage").textContent()],
    ["周报邮件", "当前阶段：0. Grilling"],
  );
});

test("七阶段工作台：Grilling 逐轮作答与采纳推荐、共识后生成 PRD；Design 访谈确认后才生成技术设计；PRD、Design、Spec 批准；Plan 的文档与任务清单；Build 的顺序与否决；Review 的五维度报告、返工与通过即完成", async (t) => {
  const ui = await startBrowser(t, "happy-coding-ui-");
  const { cwd, page, pageErrors, startWait, expectPageEvent, tabSelected } = ui;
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
              body: "决定首版聚焦的模块。\n\n- 每日打卡\n- 知识库",
              options: [
                { k: "A", text: "每日习惯打卡 + 复盘" },
                { k: "B", text: "长期知识库管理" },
              ],
              rec: { option: "A", text: "每日习惯打卡 + 复盘", why: "每日反馈闭环最快。" },
              deps: [],
            },
          ],
          prd: "## 目标\n每天记录 **习惯打卡** 与 `复盘` <script>window.__xss=1</script>\n\n| 模块 | 状态 |\n| --- | --- |\n| 打卡 | **完成** |\n| 复盘 | `计划中` |",
          thread: [{ who: "agent", stage: "grill", text: "第一轮问题已提出，请在 0. Grilling 中作答。" }],
        },
      ],
    });
    assert.equal(patched.ok, true);
    assert.equal(patched.requirements, 1);

    const round1Pending = startWait("第 1 轮发送");
    await ui.open();
    await page.waitForFunction(() => document.querySelector("#agent-card")?.getAttribute("data-status") === "waiting", null, { timeout: 8000 });
    assert.deepEqual(pageErrors, []);
    assert.match(await page.locator("#agent-status-text").textContent(), /等待你的反馈/);

    await page.click("#toggle-theme");
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "light");

    await page.click('[data-tab="grill"]');
    // Seven tabs in one row; the requirement's own stage is underlined
    assert.equal(await page.locator("[data-tab]").count(), 7);
    assert.equal(await page.locator('[data-tab="grill"]').getAttribute("data-is-stage"), "true");
    assert.equal(await page.locator('[data-tab="prd"]').getAttribute("data-is-stage"), "false");
    assert.equal(await page.locator(".tabs").evaluate((node) => node.scrollWidth <= node.clientWidth), true);
    // Grilling 只有一个主提交按钮；共识之前“生成 PRD”只是低调的次要按钮
    assert.equal(await page.locator("#grill-send").getAttribute("class"), "btn primary");
    assert.match(await page.locator("#grill-send").textContent(), /已作答 0 题/);
    assert.equal(await page.locator("#grill-finish").textContent(), "提前生成 PRD");
    assert.equal(await page.locator("#grill-finish").getAttribute("class"), "btn ghost");

    // 卡片按 grilling 的形态：编号与标题、多段正文、一条推荐答案
    assert.equal(await page.locator('[data-question-id="q1"] .q-title').textContent(), "Q1 · 首版聚焦哪个核心模块？");
    assert.equal(await page.locator('[data-question-id="q1"] .q-body li').count(), 2);
    assert.match(await page.locator('[data-question-id="q1"] .q-answer').textContent(), /推荐答案[\s\S]*A\. 每日习惯打卡 \+ 复盘[\s\S]*每日反馈闭环最快。/);
    assert.equal(await page.locator('[data-q-accept="q1"]').textContent(), "采纳推荐");

    // 第 1 轮：选一个选项并补充后，用主按钮发送
    await page.click('[data-q-option="q1:A"]');
    assert.match(await page.locator("#grill-send").textContent(), /已作答 1 题/);
    // 聚焦补充输入框并跨过 1 秒轮询后，光标不会丢失且可正常输入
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
          { id: "q2", round: 2, title: "复盘按什么周期触发？", body: "决定提醒节奏。", rec: { text: "每周日晚上", why: "周期短，反馈更及时。" }, deps: ["q1"] },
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

    // 第 2 轮：这道题没有选项，一键采纳推荐答案
    assert.equal(await page.locator('[data-question-id="q2"] [data-q-option]').count(), 0);
    assert.match(await page.locator('[data-question-id="q2"] .q-answer').textContent(), /每周日晚上/);
    await page.click('[data-q-accept="q2"]');
    assert.match(await page.locator("#grill-send").textContent(), /已作答 1 题/);
    const round2 = await expectPageEvent("#grill-send", () => page.click("#grill-send"));
    assert.equal(round2.kind, "grill.send");
    assert.equal(round2.seq, 2);
    assert.deepEqual(round2.answers, [{ id: "q2", accept: true }]);

    // 设计树走完后 Agent 标记共识，页面才高亮“确认共识，生成 PRD”
    await runPatch(cwd, {
      agent: { status: "waiting", message: "设计树已走完，请确认我们达成了共识", handled: round2.seq },
      requirements: [{ id: "req-1", grillReady: true, questions: [{ id: "q2", status: "answered", answer: { accept: true } }] }],
    });
    await page.waitForFunction(() => document.querySelector("#grill-finish")?.textContent === "确认共识，生成 PRD");
    assert.equal(await page.locator("#grill-finish").getAttribute("class"), "btn ok");
    assert.match(await page.locator('[data-question-id="q2"]').textContent(), /已确认 · 采纳推荐/);
    const finished = await expectPageEvent("#grill-finish", () => page.click("#grill-finish"));
    assert.equal(finished.kind, "grill.finish");
    await page.waitForFunction(() => document.querySelectorAll("#thread-list .msg.user").length === 3);

    // Agent 写好 PRD：阶段一变，页面自己切到 1. PRD
    await runPatch(cwd, {
      agent: { status: "waiting", handled: finished.seq, message: "PRD 已写好，请审阅" },
      requirements: [{ id: "req-1", stage: "prd", thread: [{ who: "agent", stage: "prd", text: "PRD 初稿已写好，请审阅。" }] }],
    });
    await tabSelected("prd");
    assert.equal(await page.locator("#detail-stage").textContent(), "当前阶段：1. PRD");
    assert.equal(await page.locator('[data-tab="prd"]').getAttribute("data-is-stage"), "true");
    assert.equal(await page.locator("#doc-approve").textContent(), "批准 PRD 并进入 Design");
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
    // 批准就是确认：文档下面不再有另一份审阅清单
    assert.equal(await page.locator("[data-check-item]").count(), 0);

    await page.fill("#doc-reply", "目标再聚焦一点");
    const docSent = await expectPageEvent("#doc-send", () => page.click("#doc-send"));
    assert.equal(docSent.kind, "stage.send");
    assert.equal(docSent.stage, "prd");
    assert.equal(docSent.text, "目标再聚焦一点");

    const approvedPrd = await expectPageEvent("#doc-approve", () => page.click("#doc-approve"));
    assert.equal(approvedPrd.kind, "stage.approve");
    assert.equal(approvedPrd.stage, "prd");
    assert.deepEqual(ui.dialogs, []);

    // 2. Design：先基于 PRD 做 Design 访谈（同一套卡片，问题接着第一棵树编号），确认后才生成技术设计
    await runPatch(cwd, {
      agent: { status: "waiting", handled: approvedPrd.seq, message: "Design 访谈第一轮问题已提出" },
      requirements: [{ id: "req-1", stage: "design", questions: [
        { id: "q3", scope: "design", round: 1, title: "测试缝只选 checkin(habit)，可以吗？", deps: ["q1"], rec: { text: "只选打卡", why: "最高的可观察边界。" } },
      ] }],
    });
    await tabSelected("design");
    assert.equal(await page.locator("#panel-grill").isVisible(), true);
    assert.match(await page.locator("#grill-progress").textContent(), /Design 访谈进度：第 1 轮 · 已答 0 \/ 共 1 题/);
    await page.click('[data-q-accept="q3"]');
    const designRound = await expectPageEvent("#grill-send", () => page.click("#grill-send"));
    assert.deepEqual({ kind: designRound.kind, stage: designRound.stage, answers: designRound.answers }, { kind: "grill.send", stage: "design", answers: [{ id: "q3", accept: true }] });
    // 没有这一次确认，服务端不让写 Design
    await assert.rejects(
      runPatch(cwd, { requirements: [{ id: "req-1", design: "## 技术栈" }] }),
      /waiting for the user to confirm the design interview/,
    );
    // 设计树走完后 Agent 置 designReady，页面才亮出「确认共识，生成 Design」
    await runPatch(cwd, {
      agent: { status: "waiting", message: "设计树已走完，请确认共识", handled: designRound.seq },
      requirements: [{ id: "req-1", designReady: true, questions: [{ id: "q3", status: "answered", answer: { accept: true } }] }],
    });
    await page.waitForFunction(() => document.querySelector("#grill-finish")?.textContent === "确认共识，生成 Design", null, { timeout: 8000 });
    const designConfirmed = await expectPageEvent("#grill-finish", () => page.click("#grill-finish"));
    assert.deepEqual({ kind: designConfirmed.kind, stage: designConfirmed.stage }, { kind: "grill.finish", stage: "design" });
    // 确认之后 Design 才生成：标签页从访谈切回文档，访谈记录折叠在文档上方
    await runPatch(cwd, {
      agent: { status: "waiting", handled: designConfirmed.seq, message: "Design 已写好，请审阅" },
      requirements: [{ id: "req-1", design: "## 技术栈\n- Node.js 22\n\n## 测试缝\n- **打卡** `checkin(habit)`：测打卡结果；测不到提醒。运行：`node --test test/checkin.test.mjs`" }],
    });
    await page.locator("#panel-doc").waitFor({ state: "visible", timeout: 8000 });
    assert.equal(await page.locator("#doc-approve").textContent(), "批准 Design 并进入 Spec");
    assert.equal(await page.locator("#doc-preview li").count(), 2);
    assert.match(await page.locator("#design-interview-record summary").textContent(), /生成前的 Design 访谈（1 题 · 1 轮）/);
    const approvedDesign = await expectPageEvent("#doc-approve", () => page.click("#doc-approve"));
    assert.equal(approvedDesign.stage, "design");

    // 3. Spec：to-spec 的七个标题
    await runPatch(cwd, {
      agent: { status: "waiting", handled: approvedDesign.seq },
      requirements: [{ id: "req-1", stage: "spec", spec: "## Problem Statement\n坚持不下来。\n\n## Solution\n每日打卡。" }],
    });
    await tabSelected("spec");
    assert.equal(await page.locator("#doc-approve").textContent(), "批准 Spec 并进入 Plan");
    assert.equal(await page.locator("#doc-preview h2").first().textContent(), "Problem Statement");
    const approvedSpec = await expectPageEvent("#doc-approve", () => page.click("#doc-approve"));
    assert.equal(approvedSpec.stage, "spec");

    // 4. Plan：上半是计划文档，下半是结构化的任务清单
    await runPatch(cwd, {
      agent: { status: "waiting", handled: approvedSpec.seq, message: "计划与任务清单已写好，请审阅" },
      requirements: [{
        id: "req-1",
        stage: "plan",
        plan: "## 概览\n做出每日打卡。\n\n## 阶段与检查点\n- 第 1 阶段：t-1、t-2",
        tasks: [
          { id: "t-1", title: "打卡存储", detail: "读写 habits.json。", acceptance: ["能存下一条打卡", "能读回当天的打卡"], verify: ["node --test test/store.test.mjs"], files: ["src/store.mjs"], size: "S", seam: "存储", dependsOn: [] },
          { id: "t-2", title: "打卡", detail: "记录一次完成。", acceptance: ["同一天重复打卡被拒绝"], verify: ["node --test test/checkin.test.mjs"], files: ["src/checkin.mjs"], size: "S", seam: "打卡", dependsOn: ["t-1"] },
          { id: "t-3", title: "首页样式", size: "XS", dependsOn: ["t-2"] },
        ],
      }],
    });
    await tabSelected("plan");
    assert.equal(await page.locator("#doc-approve").textContent(), "批准 Plan 并进入 Build");
    assert.equal(await page.locator("#doc-preview h2").first().textContent(), "概览");
    assert.equal(await page.locator("#plan-tasks [data-task-id]").count(), 3);
    assert.equal(await page.locator('#plan-tasks [data-task-id="t-1"] [data-task-field="acceptance"]').inputValue(), "能存下一条打卡\n能读回当天的打卡");
    assert.equal(await page.locator('#plan-tasks [data-task-id="t-1"] [data-task-size]').inputValue(), "S");
    assert.equal(await page.locator('#plan-tasks [data-task-id="t-2"] .dep-input').inputValue(), "t-1");
    assert.match(await page.locator('#plan-tasks [data-task-id="t-3"]').textContent(), /缺验收标准/);
    assert.doesNotMatch(await page.locator('#plan-tasks [data-task-id="t-1"]').textContent(), /缺验收标准/);
    // 状态由 Build 推进：每行只有规模一个下拉
    assert.equal(await page.locator('#plan-tasks [data-task-id="t-1"] select').count(), 1);

    // 输入期间状态变了（Agent 改了别处）：清单不重建，焦点和输入都在
    const detail = page.locator('#plan-tasks [data-task-id="t-1"] [data-task-field="detail"]');
    await detail.fill("改过的描述");
    await runPatch(cwd, { agent: { message: "还在写别的" } });
    await page.waitForFunction(() => document.querySelector("#agent-status-msg")?.textContent === "还在写别的", null, { timeout: 8000 });
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-task-field")), "detail");
    assert.equal(await detail.inputValue(), "改过的描述");
    // 焦点离开后补上跳过的那次重绘，输入还在
    await page.click("#doc-bar-label");
    await page.waitForFunction(() => !document.querySelector('[data-stale="true"]'));
    assert.equal(await detail.inputValue(), "改过的描述");

    // 添加任务并声明依赖，再和文档一起同步
    await page.fill("#task-new-title", "补充复盘统计");
    await page.click("#task-add-form button[type='submit']");
    assert.equal(await page.locator("#plan-tasks [data-task-id]").count(), 4);
    const addedId = await page.locator("#plan-tasks [data-task-id]").nth(3).getAttribute("data-task-id");
    await page.locator(`#plan-tasks [data-task-id="${addedId}"] .dep-input`).fill("t-3");
    await page.locator(`#plan-tasks [data-task-id="${addedId}"] .dep-input`).press("Tab");
    const planSent = await expectPageEvent("#doc-send", () => page.click("#doc-send"));
    assert.equal(planSent.kind, "stage.send");
    assert.equal(planSent.stage, "plan");
    assert.equal(planSent.tasks.length, 4);
    assert.equal(planSent.tasks[3].id, addedId);
    assert.deepEqual(planSent.tasks[3].dependsOn, ["t-3"]);
    assert.deepEqual(planSent.removedTaskIds, []);
    assert.equal(planSent.tasks[0].detail, "改过的描述");
    assert.match(planSent.content, /## 概览/);
    // Agent 按 SKILL.md 原样镜像页面发来的清单
    await runPatch(cwd, { requirements: [{ id: "req-1", tasks: planSent.tasks }] });
    assert.deepEqual((await show(cwd, "req-1")).tasks.map((/** @type {{id: string}} */ task) => task.id), ["t-1", "t-2", "t-3", addedId]);

    // 在页面上删除任务：事件带上被删的 id
    await page.click(`[data-delete-task="${addedId}"]`);
    assert.equal(await page.locator("#plan-tasks [data-task-id]").count(), 3);
    const removalSent = await expectPageEvent("#doc-send", () => page.click("#doc-send"));
    assert.equal(removalSent.tasks.length, 3);
    assert.deepEqual(removalSent.removedTaskIds, [addedId]);
    await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [...removalSent.tasks, ...removalSent.removedTaskIds.map((id) => ({ id, delete: true }))] }] });
    assert.deepEqual((await show(cwd, "req-1")).tasks.map((/** @type {{id: string}} */ task) => task.id), ["t-1", "t-2", "t-3"]);

    const approvedPlan = await expectPageEvent("#doc-approve", () => page.click("#doc-approve"));
    assert.deepEqual(
      { kind: approvedPlan.kind, stage: approvedPlan.stage, tasks: approvedPlan.tasks.length, content: typeof approvedPlan.content },
      { kind: "stage.approve", stage: "plan", tasks: 3, content: "string" },
    );

    // 5. Build：执行顺序按依赖排列，当前任务高亮，后面 waiting 的任务写明在等谁
    await runPatch(cwd, {
      agent: { status: "working", handled: approvedPlan.seq, message: "正在按依赖顺序实现" },
      requirements: [{
        id: "req-1",
        stage: "build",
        tasks: [
          { id: "t-1", status: "done", tdd: "green" },
          { id: "t-2", status: "doing", tdd: "red" },
          { id: "t-3", status: "todo", tdd: "not-applicable", tddReason: "纯样式调整" },
        ],
        suite: { command: "npm test", passed: 12, failed: 0 },
      }],
    });
    await tabSelected("build");
    assert.deepEqual(
      await page.evaluate(() => [...document.querySelectorAll("[data-build-task]")].map((/** @type {Element} */ node) => node.getAttribute("data-build-task"))),
      ["t-1", "t-2", "t-3"],
    );
    assert.equal(await page.locator('[data-build-task="t-1"]').getAttribute("class"), "build-row done");
    assert.equal(await page.locator('[data-build-task="t-2"]').getAttribute("class"), "build-row current");
    assert.match(await page.locator('[data-build-task="t-2"]').textContent(), /正在执行/);
    assert.match(await page.locator('[data-build-task="t-2"] .build-meta').textContent(), /依赖：t-1/);
    assert.match(await page.locator('[data-build-task="t-3"] .build-meta').textContent(), /等待：t-2/);
    // 进 Build 不再过审阅清单的门禁
    assert.equal(await page.locator("#gate-checklist").count(), 0);
    assert.equal(await page.locator("#build-suite").textContent(), "完整测试（npm test）：12 通过 / 0 失败");
    assert.match(await page.locator("#build-progress").textContent(), /已完成 1 \/ 共 3 项/);
    assert.equal(await page.locator('[data-tab="build"]').getAttribute("data-is-stage"), "true");
    assert.equal((await show(cwd, "req-1")).stage, "build");

    // “不适用”可以在 Build 里被否决
    const vetoed = await expectPageEvent('[data-veto-task="t-3"]', () => page.click('[data-veto-task="t-3"]'));
    assert.deepEqual({ kind: vetoed.kind, taskId: vetoed.taskId, stage: vetoed.stage }, { kind: "task.veto", taskId: "t-3", stage: "build" });

    // 用户在执行期间留言
    await page.fill("#build-reply", "存储先做导出");
    const buildNote = await expectPageEvent("#build-send", () => page.click("#build-send"));
    assert.equal(buildNote.kind, "stage.send");
    assert.equal(buildNote.stage, "build");
    assert.equal(buildNote.text, "存储先做导出");

    // 6. Review：按 code-reviewer 写的报告，有结论、概述与按严重程度的分区；用户逐条勾选认可的发现在
    await runPatch(cwd, {
      agent: { status: "waiting", handled: buildNote.seq, message: "审查报告已提交，请在 6. Review 决定" },
      requirements: [{
        id: "req-1",
        stage: "review",
        suite: { command: "npm test", passed: 41, failed: 0 },
        reviews: [{
          reviewer: "subagent",
          fixedPoint: "9d2f4a1",
          verdict: "REQUEST CHANGES",
          overview: "离线打卡缺失，其余实现清晰。",
          findings: [
            { severity: "critical", dimension: "correctness", title: "离线打卡未实现", detail: "Spec：As a user, I want to check in offline.", file: "src/checkin.mjs:41", taskIds: ["t-2"], agentNote: { stance: "agree", text: "已复现：离线时没有任何反馈。" } },
            { severity: "suggestion", dimension: "readability", title: "存储函数名不达意", detail: "可能的 Mysterious Name：`do(x)`。", file: "src/store.mjs", agentNote: { stance: "disputed", text: "GLOSSARY.md 里有这个名字。" } },
          ],
          wellDone: ["每个任务都有对应的行为测试。"],
          verification: { testsReviewed: true, buildVerified: true, securityChecked: true, notes: "全量套件 41/41。" },
        }],
      }],
    });
    await tabSelected("review");
    await page.waitForSelector('[data-report-id="R-001"]');
    assert.equal(await page.locator("#review-list input[data-finding]").count(), 2);
    assert.equal(await page.locator("#review-list input[data-finding]:checked").count(), 2);
    assert.deepEqual(
      await page.locator("#review-list .level").evaluateAll((levels) => levels.map((/** @type {HTMLElement} */ level) => level.dataset.severity)),
      ["critical", "important", "suggestion"],
    );
    assert.match(await page.locator('[data-finding-id="R-001-1"]').textContent(), /涉及任务：t-2/);
    // 用户只认可严重（critical）分区里的那条
    await page.click('#review-list input[data-finding="R-001-2"]');
    await page.fill("#review-note", "先把离线打卡补上");
    const rework = await expectPageEvent("#review-rework", () => page.click("#review-rework"));
    assert.equal(rework.kind, "review.decide");
    assert.equal(rework.action, "rework");
    assert.deepEqual(rework.findingIds, ["R-001-1"]);
    assert.equal(rework.text, "先把离线打卡补上");

    // Agent 记下决定、追加任务回 Build，做完后再交一份新报告
    await runPatch(cwd, {
      agent: { status: "working", handled: rework.seq },
      requirements: [{
        id: "req-1",
        stage: "build",
        reviews: [{ id: "R-001", decision: { action: "rework", findingIds: rework.findingIds } }],
        tasks: [{ id: "t-4", title: "离线打卡", detail: "离线时也能记下打卡。", acceptance: ["断网后打卡成功"], verify: ["node --test test/checkin.test.mjs"], size: "S", seam: "打卡", dependsOn: ["t-2"], note: "来自审查 R-001-1" }],
      }],
    });
    await runPatch(cwd, {
      agent: { status: "waiting", message: "补充实现完成，请再审一次" },
      requirements: [{
        id: "req-1",
        stage: "review",
        tasks: [{ id: "t-2", status: "done", tdd: "green" }, { id: "t-3", status: "done", tdd: "green" }, { id: "t-4", status: "done", tdd: "green" }],
        reviews: [{ verdict: "APPROVE", overview: "离线打卡补上了。", findings: [] }],
      }],
    });
    await page.waitForSelector('[data-report-id="R-002"]');
    // 已决定的报告不能再改；新报告等待决定
    assert.match(await page.locator('[data-report-id="R-001"]').textContent(), /你的决定：要改/);
    assert.equal(await page.locator("#review-list input[data-finding]").count(), 0);
    assert.equal(await page.locator("#review-pass").textContent(), "通过并完成");
    const passed = await expectPageEvent("#review-pass", () => page.click("#review-pass"));
    assert.equal(passed.kind, "review.decide");
    assert.equal(passed.action, "pass");
    assert.deepEqual(passed.findingIds, []);

    // Review 是最后一个阶段：通过即完成
    await runPatch(cwd, {
      agent: { status: "idle", handled: passed.seq },
      requirements: [{ id: "req-1", stage: "done", reviews: [{ id: "R-002", decision: { action: "pass", findingIds: [] } }] }],
    });
    await page.waitForFunction(() => document.querySelector("#detail-stage")?.textContent === "当前阶段：已完成");
    assert.equal(await page.locator("#req-list .req-item.active .req-stage").textContent(), "已完成");
    assert.equal(await page.locator("#review-rework").isEnabled(), false);

    assert.deepEqual(ui.dialogs, []);
    assert.deepEqual(pageErrors, []);
  } catch (err) {
    await ui.diagnose();
    throw err;
  }
});

test("任务只有在测试通过，或写明原因的“不适用”后才能标记已完成；被拒绝的 patch 不落盘", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "happy-coding-gate-"));
  const stateFile = join(cwd, ".happy-coding", "state.json");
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
  const cwd = await mkdtemp(join(tmpdir(), "happy-coding-deps-"));
  const stateFile = join(cwd, ".happy-coding", "state.json");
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
    assert.deepEqual(savedAfterRejects.requirements[0].tasks.map((/** @type {{id: string}} */ task) => task.id), ["T-001", "T-002"]);
    assert.equal(savedAfterRejects.requirements[0].tasks[0].dependsOn, undefined);

    // 局部更新只改它点名的字段
    await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "T-002", status: "doing", tdd: "red" }] }] });
    const progressed = await show(cwd, "req-1");
    assert.deepEqual(
      progressed.tasks.map((/** @type {object} */ task) => task),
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
      (await show(cwd, "req-1")).tasks.map((/** @type {{id: string, status: string}} */ task) => [task.id, task.status]),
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
    assert.deepEqual(removed.tasks.map((/** @type {{id: string}} */ task) => task.id), ["T-001", "T-003"]);
    assert.deepEqual(removed.tasks[1].dependsOn, ["T-001"]);
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("任务带着计划模板的字段按 id 合并；规模只能是 XS、S、M 或 L，更大的任务要继续拆", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "happy-coding-plan-fields-"));
  const stateFile = join(cwd, ".happy-coding", "state.json");
  const planned = {
    id: "T-001",
    title: "用户可以注册",
    detail: "注册的表单、接口与存储。",
    acceptance: ["提交合法邮箱与密码后创建账号", "重复邮箱被拒绝"],
    verify: ["node --test test/signup.test.mjs", "手动：填表提交后跳到首页"],
    files: ["src/signup.ts", "test/signup.test.mjs"],
    size: "M",
    seam: "注册",
    dependsOn: [],
  };
  try {
    await runPatch(cwd, { requirements: [{ id: "req-1", title: "计划", stage: "plan", tasks: [planned] }] });

    // 局部更新只改它点名的字段：推进状态不动计划写下的一切
    await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "T-001", status: "doing", size: "L" }] }] });
    const task = (await show(cwd, "req-1")).tasks[0];
    assert.deepEqual(
      { status: task.status, size: task.size, detail: task.detail, acceptance: task.acceptance, verify: task.verify, files: task.files, seam: task.seam },
      { status: "doing", size: "L", detail: planned.detail, acceptance: planned.acceptance, verify: planned.verify, files: planned.files, seam: "注册" },
    );

    // XL 不是合法的规模：那样的任务要拆小
    for (const size of ["XL", "XXL", "medium", 3]) {
      await assert.rejects(
        runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "T-001", size }] }] }),
        /T-001: size must be "XS", "S", "M" or "L": a bigger task is split further/,
      );
    }
    await assert.rejects(
      runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "T-002", title: "验收标准不是列表", acceptance: "通过" }] }] }),
      /T-002: acceptance must be a list of lines/,
    );
    await assert.rejects(
      runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "T-002", title: "文件不是列表", files: [1] }] }] }),
      /T-002: files must be a list of lines/,
    );
    await assert.rejects(
      runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "T-002", title: "描述不是文字", detail: ["一段话"] }] }] }),
      /T-002: detail must be text/,
    );
    const saved = JSON.parse(await readFile(stateFile, "utf8"));
    assert.deepEqual(saved.requirements[0].tasks.map((/** @type {{id: string}} */ item) => item.id), ["T-001"]);
    assert.equal(saved.requirements[0].tasks[0].size, "L");
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("审查报告只能追加；已有报告只接受用户的决定；阶段由 Agent 来推进", async (t) => {
  const cwd = await tempProject(t, "happy-coding-review-history-");
  await runPatch(cwd, { requirements: [{ id: "req-1", title: "每日习惯打卡", stage: "plan", tasks: [{ id: "T-001", title: "打卡", status: "done", tdd: "green" }] }] });

  await assert.rejects(
    runPatch(cwd, { requirements: [{ id: "req-1", stage: "review", reviews: [{ summary: "没有发现" }] }] }),
    /Review R-001 needs a findings array/,
  );
  await runPatch(cwd, {
    requirements: [{
      id: "req-1",
      stage: "review",
      reviews: [{
        fixedPoint: "a1b2c3",
        verdict: "REQUEST CHANGES",
        findings: [
          { severity: "critical", dimension: "correctness", title: "没有测试", detail: "CONTRIBUTING.md：每个任务先写测试。" },
          { severity: "important", dimension: "readability", title: "函数太长", detail: "可能的 Long Function。" },
          { severity: "suggestion", dimension: "correctness", title: "多了导出", detail: "Spec 的 Out of Scope 列了导出。" },
        ],
      }],
    }],
  });
  const reviewed = await show(cwd, "req-1");
  assert.equal(reviewed.reviews[0].id, "R-001");
  assert.deepEqual(reviewed.reviews[0].findings.map((/** @type {{id: string, severity: string}} */ f) => [f.id, f.severity]), [["R-001-1", "critical"], ["R-001-2", "important"], ["R-001-3", "suggestion"]]);
  await assert.rejects(
    runPatch(cwd, { requirements: [{ id: "req-1", reviews: [{ id: "R-001", summary: "改写报告" }] }] }),
    /Only a decision \{ action: "rework" \| "pass", findingIds: \[\.\.\.] \} may be merged into report R-001/,
  );
  await runPatch(cwd, { requirements: [{ id: "req-1", reviews: [{ id: "R-001", decision: { action: "pass", findingIds: [] } }] }] });
  const decided = await show(cwd, "req-1");
  assert.deepEqual([decided.reviews[0].decision.action, decided.reviews[0].findings.length, decided.reviews[0].findings[2].dimension], ["pass", 3, "correctness"]);
  // 记下的只是决定：通过之后进入 done 是 Agent 的事
  assert.equal(decided.stage, "review");

  // Retired stages are no longer a place a requirement can be.
  await assert.rejects(runPatch(cwd, { requirements: [{ id: "req-1", stage: "tasks" }] }), /unknown stage "tasks". Stages: grill, prd, design, spec, plan, build, review, done/);
  await assert.rejects(runPatch(cwd, { requirements: [{ id: "req-1", stage: "converge" }] }), /unknown stage "converge"/);
  await assert.rejects(runPatch(cwd, { requirements: [{ id: "req-1", questions: [{ id: "q1", title: "依赖不存在的问题", deps: ["q9"] }] }] }), /Question q1: deps must list ids of questions in this requirement/);
});

test("对话里用户的发言由服务端从事件生成", async (t) => {
  const cwd = await tempProject(t, "happy-coding-thread-");
  await runPatch(cwd, { requirements: [{ id: "req-1", title: "每日习惯打卡", stage: "plan", tasks: [{ id: "t-1", title: "打卡", status: "todo" }] }] });
  const server = await startProjectServer(cwd, t);

  for (const event of [
    { kind: "grill.send", id: "req-1", stage: "grill", answers: [{ id: "q1", option: "A", text: "加上每周复盘" }, { id: "q2", accept: true }] },
    { kind: "grill.finish", id: "req-1", stage: "grill", answers: [] },
    { kind: "stage.approve", id: "req-1", stage: "plan", tasks: [], text: "" },
    { kind: "task.veto", id: "req-1", stage: "build", taskId: "t-1", text: "否决「不适用」：请先写测试" },
    { kind: "build.start", id: "req-1", stage: "build" },
    // 阶段还叫 Implement 时，旧版页面点「开始实现」发出的事件
    { kind: "implement.start", id: "req-1", stage: "implement" },
    { kind: "review.decide", id: "req-1", stage: "review", action: "rework", findingIds: ["R-001-1", "R-001-2"] },
    { kind: "review.decide", id: "req-1", stage: "review", action: "pass", findingIds: [] },
    // 全局设置不属于任何一条需求：Agent 收得到，对话里没有
    { kind: "settings.change", executor: "subagent" },
  ]) {
    assert.equal((await postEvent(server.url, event)).status, 201);
  }
  const state = await fetchState(server.url);
  assert.deepEqual(
    state.requirements[0].thread.filter((/** @type {{who: string}} */ item) => item.who === "user").map((/** @type {{text: string}} */ item) => item.text),
    ["已作答 Q1 A：加上每周复盘；Q2 采纳推荐", "结束访谈", "已批准「Plan」", "否决「不适用」：请先写测试", "开始实现", "开始实现", "审查结论：要改（2 条发现）", "审查结论：通过，完成"],
  );
});

test("旧版数据读取时自动迁移：requirement 与 tasks 阶段、收敛循环、单列表的审查报告", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "happy-coding-legacy-"));
  const stateFile = join(cwd, ".happy-coding", "state.json");
  /** A requirement as an older version saved it, at that stage. */
  const old = (id, stage, extra = {}) => ({
    id, title: `旧需求 ${id}`, stage, prd: "## 目标", design: "## 设计", spec: "", plan: "", questions: [],
    checklist: [{ id: `c-${id}`, stage: "prd", text: "要打卡吗", checked: true }],
    tasks: [{ id: "t-1", title: "旧任务", status: "todo" }],
    reviews: [], convergeReports: [], thread: [], ...extra,
  });
  try {
    await mkdir(join(cwd, ".happy-coding"), { recursive: true });
    await writeFile(stateFile, JSON.stringify({
      project: "旧项目",
      agent: { status: "idle", message: "", handled: 0, since: "2026-01-01T00:00:00.000Z" },
      activeId: "req-1",
      requirements: [
        { ...old("req-1", "requirement"), prd: undefined, requirement: "## 目标\n旧文档" },
        old("req-2", "tasks"),
        old("req-3", "converge", { convergeReports: [{ id: "C-001", verdict: "Converged", summary: "", gaps: [] }] }),
        old("req-4", "converge", { convergeReports: [{ id: "C-001", verdict: "Converged", gaps: [] }, { id: "C-002", verdict: "Not converged", gaps: [] }], loopApproval: { note: "继续", afterReport: 3 } }),
        old("req-5", "review", { reviews: [{ id: "R-001", at: "2026-01-01T00:00:00.000Z", summary: "对照 Spec。", findings: [{ id: "R-001-1", severity: "high", title: "离线打卡未实现", detail: "" }] }] }),
      ],
    }), "utf8");

    const first = await show(cwd, "req-1");
    assert.equal(first.stage, "prd");
    assert.equal(first.prd, "## 目标\n旧文档");
    assert.equal("requirement" in first, false);
    assert.equal("checklist" in first, false);
    // The task list is the Plan's now.
    assert.equal((await show(cwd, "req-2")).stage, "plan");
    // Converged needs nothing more; a loop that never converged goes back to Build, where Review follows.
    assert.deepEqual([(await show(cwd, "req-3")).stage, (await show(cwd, "req-4")).stage], ["done", "build"]);
    assert.equal("convergeReports" in (await show(cwd, "req-4")), false);
    assert.equal("loopApproval" in (await show(cwd, "req-4")), false);
    // A report written before there were two axes was a review against the Spec, so its finding is about correctness.
    const report = (await show(cwd, "req-5")).reviews[0];
    assert.deepEqual([report.verdict, report.findings.map((/** @type {{id: string, severity: string, dimension: string}} */ f) => [f.id, f.severity, f.dimension])], [undefined, [["R-001-1", "critical", "correctness"]]]);

    // 下一次写入把迁移结果落盘
    await runPatch(cwd, { agent: { handled: 0 } });
    const saved = JSON.parse(await readFile(stateFile, "utf8"));
    assert.deepEqual(saved.requirements.map((/** @type {{stage: string}} */ req) => req.stage), ["prd", "plan", "done", "build", "review"]);
    assert.equal(JSON.stringify(saved).includes("checklist"), false);
    assert.equal(JSON.stringify(saved).includes("convergeReports"), false);
    assert.equal("requirement" in saved.requirements[0], false);
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

// ---- 数据目录 ----

/** A data directory in the project holding one requirement, as the skill saves it. */
async function writeDataDir(cwd, dir, title) {
  await mkdir(join(cwd, dir), { recursive: true });
  await writeFile(join(cwd, dir, "state.json"), JSON.stringify({
    project: "旧项目",
    agent: { status: "idle", message: "", handled: 0, since: "2026-01-01T00:00:00.000Z" },
    activeId: "req-1",
    requirements: [{ id: "req-1", title, stage: "plan", prd: "## 目标", design: "", spec: "", plan: "", questions: [], tasks: [], reviews: [], thread: [] }],
  }), "utf8");
}

test("数据目录：skill 还叫 happy-code 时存下的数据，第一条命令就把它搬到 .happy-coding", async (t) => {
  const cwd = await tempProject(t, "happy-coding-data-dir-");
  await writeDataDir(cwd, ".happy-code", "旧需求");

  const req = await show(cwd, "req-1");

  assert.deepEqual([req.title, existsSync(join(cwd, ".happy-coding", "state.json")), existsSync(join(cwd, ".happy-code"))], ["旧需求", true, false]);
});

test("数据目录：已经有 .happy-coding 的项目不碰旧的 .happy-code，以新的为准", async (t) => {
  const cwd = await tempProject(t, "happy-coding-data-dir-");
  await writeDataDir(cwd, ".happy-code", "旧需求");
  await writeDataDir(cwd, ".happy-coding", "新需求");

  assert.deepEqual([(await show(cwd, "req-1")).title, existsSync(join(cwd, ".happy-code", "state.json"))], ["新需求", true]);
});

test("数据目录：用 --dir 指定目录时，不去搬 .happy-code", async (t) => {
  const cwd = await tempProject(t, "happy-coding-data-dir-");
  await writeDataDir(cwd, ".happy-code", "旧需求");

  await assert.rejects(runCli(cwd, ["show", "req-1", "--dir", join(cwd, "elsewhere")]), /No requirement req-1/);

  assert.deepEqual([existsSync(join(cwd, ".happy-code", "state.json")), existsSync(join(cwd, ".happy-coding"))], [true, false]);
});

test("ensure 复用同一版本的服务；server.mjs 更新后替换旧进程，而不是继续运行旧代码", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "happy-coding-project-"));
  const skillDir = await mkdtemp(join(tmpdir(), "happy-coding-skill-"));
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
