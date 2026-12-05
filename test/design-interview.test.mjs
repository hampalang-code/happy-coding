import assert from "node:assert/strict";
import { test } from "node:test";
import { openPage, postEvent, runPatch, show, startProjectServer, tempProject } from "./harness.mjs";

const DESIGN = "## 技术栈\n- Node.js 22\n\n## 测试缝\n- **打卡** `checkin(habit)`：测打卡结果；测不到提醒。";
const WAITING = /req-1 is waiting for the user to confirm the design interview/;

/** A project with one requirement whose PRD is approved: the first tree has one question, answered. */
async function projectWithApprovedPrd(t) {
  const cwd = await tempProject(t, "happy-coding-design-interview-");
  await runPatch(cwd, {
    requirements: [{
      id: "req-1",
      title: "每日习惯打卡",
      stage: "prd",
      prd: "## 目标\n每天记录打卡。",
      questions: [{ id: "q1", round: 1, title: "首版聚焦哪个核心模块？", deps: [], status: "answered", answer: { accept: true } }],
    }],
  });
  return cwd;
}

/** The user confirms the design interview in the page, as the page sends it. */
const confirmInterview = (server) => postEvent(server.url, { kind: "grill.finish", id: "req-1", stage: "design", answers: [] });

const view = (req) => ({ stage: req.stage, design: req.design });

// ---- 命令行缝 ----

test("Design 访谈：问题带 scope: design 保存，id 接着第一棵树往后编，deps 可以引用已答的问题", async (t) => {
  const cwd = await projectWithApprovedPrd(t);

  await runPatch(cwd, { requirements: [{ id: "req-1", stage: "design", questions: [
    { id: "q2", scope: "design", round: 1, title: "测试缝只选 checkin(habit)，可以吗？", deps: ["q1"], rec: { text: "只选打卡" } },
  ] }] });

  const req = await show(cwd, "req-1");
  assert.deepEqual(req.questions.map((/** @type {{id: string, scope?: string}} */ q) => [q.id, q.scope, q.deps]), [["q1", undefined, []], ["q2", "design", ["q1"]]]);
});

test("Design 访谈：scope 只能是 design，别的取值整条拒绝，且不落盘", async (t) => {
  const cwd = await projectWithApprovedPrd(t);
  const before = await show(cwd, "req-1");

  await assert.rejects(
    runPatch(cwd, { requirements: [{ id: "req-1", stage: "design", questions: [{ id: "q2", scope: "spec", title: "别处的访谈" }] }] }),
    /Question q2: scope must be "design"/,
  );
  assert.deepEqual(await show(cwd, "req-1"), before);
});

test("Design 访谈：designReady 照存，对应 grillReady", async (t) => {
  const cwd = await projectWithApprovedPrd(t);

  await runPatch(cwd, { requirements: [{ id: "req-1", designReady: true }] });

  const req = await show(cwd, "req-1");
  assert.deepEqual([req.grillReady, req.designReady], [false, true]);
});

test("Design 门禁：第一次写 Design 之前要先有 Design 访谈的确认，被拒绝的 patch 不落盘", async (t) => {
  const cwd = await projectWithApprovedPrd(t);

  await assert.rejects(runPatch(cwd, { requirements: [{ id: "req-1", stage: "design", design: DESIGN }] }), WAITING);

  assert.deepEqual(view(await show(cwd, "req-1")), { stage: "prd", design: "" });
});

test("Design 门禁：确认之后放行", async (t) => {
  const cwd = await projectWithApprovedPrd(t);
  const server = await startProjectServer(cwd, t);
  await confirmInterview(server);

  await runPatch(cwd, { requirements: [{ id: "req-1", stage: "design", design: DESIGN }] });

  assert.deepEqual(view(await show(cwd, "req-1")), { stage: "design", design: DESIGN });
});

test("Design 门禁：第一棵树的确认不算数", async (t) => {
  const cwd = await projectWithApprovedPrd(t);
  const server = await startProjectServer(cwd, t);
  await postEvent(server.url, { kind: "grill.finish", id: "req-1", stage: "grill", answers: [] });

  await assert.rejects(runPatch(cwd, { requirements: [{ id: "req-1", stage: "design", design: DESIGN }] }), WAITING);
});

test("Design 门禁：跳过 Design 阶段直接带上文档，同样被拒", async (t) => {
  const cwd = await projectWithApprovedPrd(t);

  await assert.rejects(runPatch(cwd, { requirements: [{ id: "req-1", stage: "spec", design: DESIGN }] }), WAITING);
});

test("Design 门禁：已有文档的改写不再受限，哪怕这条需求从未做过 Design 访谈", async (t) => {
  // A requirement of a project older than the design interview: its Design was written without one.
  const cwd = await tempProject(t, "happy-coding-design-interview-");
  await runPatch(cwd, { requirements: [{ id: "req-1", title: "旧需求", stage: "design", prd: "## 目标", design: DESIGN }] });

  await runPatch(cwd, { requirements: [{ id: "req-1", design: `${DESIGN}\n\n## 假设\n假设：提醒先不做。` }] });

  assert.match((await show(cwd, "req-1")).design, /## 假设/);
});

test("Design 门禁：新建需求时自带 Design 不受限", async (t) => {
  const cwd = await tempProject(t, "happy-coding-design-interview-");

  await runPatch(cwd, { requirements: [{ id: "req-1", title: "自带设计", stage: "plan", prd: "## 目标", design: DESIGN }] });

  assert.equal((await show(cwd, "req-1")).design, DESIGN);
});

// ---- 页面缝 ----

/** The first tree, finished before the PRD: one question, answered by taking the recommendation. */
const FIRST_TREE = [{ id: "q1", round: 1, title: "首版聚焦哪个核心模块？", deps: [], status: "answered", answer: { accept: true } }];
/** The design tree the agent asks on the approved PRD. Its ids continue after the first tree's. */
const DESIGN_TREE = [
  { id: "q2", scope: "design", round: 1, title: "测试缝只选 checkin(habit)，可以吗？", body: "决定 Build 阶段在哪里写测试。", deps: ["q1"], rec: { text: "只选打卡", why: "最高的可观察边界。" } },
  { id: "q3", scope: "design", round: 1, title: "提醒用浏览器通知还是列表标记？", options: [{ k: "A", text: "浏览器通知" }, { k: "B", text: "列表标记" }], rec: { option: "B", why: "不依赖权限。" } },
];
/** The design tree once the agent settled the user's answers. */
const ANSWERED = [
  { id: "q2", status: "answered", answer: { accept: true } },
  { id: "q3", status: "answered", answer: { option: "A", text: "加一个开关" } },
];

/** A page on a requirement holding both trees, at this stage and with this design document. */
async function interviewPage(t, { stage = "design", design = "", designReady = false, questions = [...FIRST_TREE, ...DESIGN_TREE] } = {}) {
  return openPage(t, { prefix: "happy-coding-design-interview-ui-", activeId: "req-1", requirements: [
    { id: "req-1", title: "每日习惯打卡", stage, prd: "## 目标\n每天记录打卡。", design, designReady, questions },
  ] });
}

/** The ids of the question cards in `list`, in order. */
const questionIds = (ui, list) => ui.page.locator(`${list} .q-card`).evaluateAll((cards) => cards.map((/** @type {HTMLElement} */ card) => card.dataset.questionId));

test("页面 · Design 访谈：PRD 批准后、文档生成前，Design 标签页就是访谈，只列 Design 访谈的问题", async (t) => {
  const ui = await interviewPage(t);
  await ui.tabSelected("design");

  assert.deepEqual(
    {
      interview: await ui.page.locator("#panel-grill").isVisible(),
      document: await ui.page.locator("#panel-doc").isVisible(),
      progress: await ui.page.locator("#grill-progress").textContent(),
      questions: await questionIds(ui, "#grill-view"),
    },
    { interview: true, document: false, progress: "Design 访谈进度：第 1 轮 · 已答 0 / 共 2 题", questions: ["q2", "q3"] },
  );
});

test("页面 · Design 访谈：Grilling 标签页还是只有第一棵树的问题和它自己的按钮", async (t) => {
  const ui = await interviewPage(t);
  // The page opens on the requirement's stage, Design; the user goes back to the first interview.
  await ui.page.click('.tab[data-tab="grill"]');
  await ui.tabSelected("grill");

  assert.deepEqual(
    {
      progress: await ui.page.locator("#grill-progress").textContent(),
      questions: await questionIds(ui, "#grill-view"),
      finish: await ui.page.locator("#grill-finish").textContent(),
      note: await ui.page.locator("#grill-note").getAttribute("placeholder"),
    },
    { progress: "Grilling 进度：第 1 轮 · 已答 1 / 共 1 题", questions: ["q1"], finish: "提前生成 PRD", note: "对本轮 Grilling 的整体补充说明（可选）…" },
  );
});

test("页面 · Design 访谈：PRD 批准之前，Design 标签页还是空文档", async (t) => {
  const ui = await interviewPage(t, { stage: "prd" });
  // The PRD is not approved yet: the user only peeks at the Design tab.
  await ui.page.click('.tab[data-tab="design"]');
  await ui.tabSelected("design");

  assert.deepEqual(
    {
      interview: await ui.page.locator("#panel-grill").isVisible(),
      document: await ui.page.locator("#panel-doc").isVisible(),
      preview: await ui.page.locator("#doc-preview").textContent(),
    },
    { interview: false, document: true, preview: "暂无内容，点击右上角「编辑」开始编写。" },
  );
});

test("页面 · Design 访谈：Agent 还没提出问题时，写明它在基于 PRD 准备", async (t) => {
  const ui = await interviewPage(t, { questions: FIRST_TREE });
  await ui.tabSelected("design");

  assert.equal(await ui.page.locator("#grill-view .empty").textContent(), "等待 Agent 基于 PRD 提出第一轮 Design 访谈问题。");
});

test("页面 · Design 访谈：设计树没走完时只有低调的「提前生成 Design」", async (t) => {
  const ui = await interviewPage(t);
  await ui.tabSelected("design");

  assert.deepEqual(
    { text: await ui.page.locator("#grill-finish").textContent(), className: await ui.page.locator("#grill-finish").getAttribute("class"), note: await ui.page.locator("#grill-note").getAttribute("placeholder") },
    { text: "提前生成 Design", className: "btn ghost", note: "对本轮 Design 访谈的整体补充说明（可选）…" },
  );
});

test("页面 · Design 访谈：设计树走完后「确认共识，生成 Design」成为主按钮", async (t) => {
  const ui = await interviewPage(t, { designReady: true });
  await ui.tabSelected("design");

  assert.deepEqual(
    { text: await ui.page.locator("#grill-finish").textContent(), className: await ui.page.locator("#grill-finish").getAttribute("class") },
    { text: "确认共识，生成 Design", className: "btn ok" },
  );
});

test("页面 · Design 访谈：发送本轮回答发出带 stage: design 的 grill.send，只带 Design 访谈的答案", async (t) => {
  const ui = await interviewPage(t);
  await ui.tabSelected("design");
  await ui.page.click('[data-q-accept="q2"]');

  const sent = await ui.expectPageEvent("发送本轮回答", () => ui.page.click("#grill-send"));

  assert.deepEqual({ kind: sent.kind, stage: sent.stage, answers: sent.answers }, { kind: "grill.send", stage: "design", answers: [{ id: "q2", accept: true }] });
});

test("页面 · Design 访谈：点「确认共识，生成 Design」发出带 stage: design 的 grill.finish", async (t) => {
  const ui = await interviewPage(t, { designReady: true });
  await ui.tabSelected("design");

  const finished = await ui.expectPageEvent("确认共识", () => ui.page.click("#grill-finish"));

  assert.deepEqual({ kind: finished.kind, stage: finished.stage, answers: finished.answers }, { kind: "grill.finish", stage: "design", answers: [] });
});

test("页面 · Design 访谈：确认并生成之后，Design 标签页切回文档", async (t) => {
  const ui = await interviewPage(t);
  await ui.tabSelected("design");
  await ui.expectPageEvent("确认共识", () => ui.page.click("#grill-finish"));
  await runPatch(ui.cwd, { requirements: [{ id: "req-1", design: DESIGN, questions: ANSWERED }] });
  await ui.page.locator("#panel-doc").waitFor({ state: "visible", timeout: 8000 });

  assert.deepEqual(
    {
      interview: await ui.page.locator("#panel-grill").isVisible(),
      approve: await ui.page.locator("#doc-approve").textContent(),
    },
    { interview: false, approve: "批准 Design 并进入 Spec" },
  );
  assert.match(await ui.page.locator("#doc-preview").textContent(), /技术栈[\s\S]*Node\.js 22[\s\S]*测试缝/);
});

test("页面 · Design 访谈：生成后的文档上方留着折叠的访谈记录，只读，带着你当时的回答", async (t) => {
  const ui = await interviewPage(t);
  await ui.tabSelected("design");
  await ui.expectPageEvent("确认共识", () => ui.page.click("#grill-finish"));
  await runPatch(ui.cwd, { requirements: [{ id: "req-1", design: DESIGN, questions: ANSWERED }] });
  await ui.page.waitForFunction(() => document.querySelector("#design-interview-record")?.hidden === false, null, { timeout: 8000 });
  const record = ui.page.locator("#design-interview-record");

  assert.deepEqual(
    {
      summary: await record.locator("summary").textContent(),
      open: await record.evaluate((node) => node.open),
      questions: await questionIds(ui, "#design-interview-view"),
      controls: await record.locator("[data-q-accept], [data-q-note], button[data-q-option]").count(),
      answered: await record.locator(".q-card .q-own").allTextContents(),
    },
    { summary: "生成前的 Design 访谈（2 题 · 1 轮）", open: false, questions: ["q2", "q3"], controls: 0, answered: ["你的回答：A. 浏览器通知：加一个开关"] },
  );
});

test("页面 · Design 访谈：没做过 Design 访谈的需求，文档上方没有记录", async (t) => {
  const ui = await interviewPage(t, { design: DESIGN, questions: FIRST_TREE });
  await ui.tabSelected("design");
  await ui.page.locator("#panel-doc").waitFor({ state: "visible" });

  assert.equal(await ui.page.locator("#design-interview-record").isVisible(), false);
});

test("页面 · Design 访谈：两场访谈的补充说明各存各的，切换标签页不串", async (t) => {
  const ui = await interviewPage(t);
  await ui.tabSelected("design");
  await ui.page.fill("#grill-note", "测试越少越好");
  await ui.page.click('.tab[data-tab="grill"]');
  await ui.page.fill("#grill-note", "范围再确认一下");
  await ui.page.click('.tab[data-tab="design"]');
  const forDesign = await ui.page.locator("#grill-note").inputValue();
  await ui.page.click('.tab[data-tab="grill"]');

  assert.deepEqual([forDesign, await ui.page.locator("#grill-note").inputValue()], ["测试越少越好", "范围再确认一下"]);
});
