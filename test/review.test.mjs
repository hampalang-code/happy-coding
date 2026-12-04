import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { openPage, runPatch, show, tempProject } from "./harness.mjs";

const DONE = [{ id: "t-1", title: "搭建列表", status: "done", tdd: "green" }];
const AGREE = { stance: "agree", text: "已复现：首次打开是空白页。" };
const FALSE_POSITIVE = { stance: "disputed", text: "test/habit.test.mjs 已覆盖。" };
const FINDING = { severity: "high", title: "今日列表没有空状态引导", detail: "验收标准 5 要求首次打开时显示引导。", taskIds: ["t-1"] };
const GAP = { title: "设置页缺失", detail: "Plan 的组件树里有设置页。" };

/** A project with one requirement whose implementation is finished, holding these reports. */
async function projectWithReports(t, reports) {
  const cwd = await tempProject(t, "happy-code-review-");
  await runPatch(cwd, { requirements: [{ id: "req-1", title: "每日习惯打卡", stage: "review", tasks: DONE, ...reports }] });
  return cwd;
}

/** A patch that must be refused whole: it fails with that message, and no report reaches the state. */
async function refused(cwd, patch, pattern) {
  await assert.rejects(runPatch(cwd, patch), pattern);
  const req = await show(cwd, "req-1");
  assert.deepEqual([req.reviews, req.convergeReports], [[], []]);
}

// ---- 命令行缝 ----

test("审查者：报告带 reviewer 时照存，没带时是 main", async (t) => {
  const cwd = await projectWithReports(t, {
    reviews: [{ summary: "来自审查 subagent", reviewer: "subagent", findings: [] }, { summary: "自审", findings: [] }],
  });

  assert.deepEqual((await show(cwd, "req-1")).reviews.map((report) => report.reviewer), ["subagent", "main"]);
});

test("审查者：收敛报告带 reviewer，没带时同样是 main", async (t) => {
  const cwd = await projectWithReports(t, {
    convergeReports: [{ verdict: "Converged", reviewer: "subagent", gaps: [] }, { verdict: "Converged", gaps: [] }],
  });

  assert.deepEqual((await show(cwd, "req-1")).convergeReports.map((report) => report.reviewer), ["subagent", "main"]);
});

test("审查者：发现可带主 agent 的核实意见", async (t) => {
  const cwd = await projectWithReports(t, { reviews: [{ reviewer: "subagent", findings: [{ ...FINDING, agentNote: AGREE }] }] });

  assert.deepEqual((await show(cwd, "req-1")).reviews[0].findings[0].agentNote, AGREE);
});

test("审查者：缺口可带主 agent 的核实意见", async (t) => {
  const cwd = await projectWithReports(t, {
    convergeReports: [{ verdict: "Not converged", reviewer: "subagent", gaps: [{ ...GAP, agentNote: FALSE_POSITIVE }] }],
  });

  assert.deepEqual((await show(cwd, "req-1")).convergeReports[0].gaps[0].agentNote, FALSE_POSITIVE);
});

test("审查者：reviewer 不是 main 或 subagent 的 patch 被拒绝，且不落盘", async (t) => {
  const cwd = await projectWithReports(t, {});
  const reviewed = (reviewer) => ({ requirements: [{ id: "req-1", reviews: [{ reviewer, findings: [] }] }] });

  await refused(cwd, reviewed("robot"), /Review R-001: reviewer must be "main" or "subagent"/);
  await refused(cwd, reviewed(["subagent"]), /Review R-001: reviewer must be/);
  await refused(cwd, reviewed(null), /Review R-001: reviewer must be/);
  await refused(
    cwd,
    { requirements: [{ id: "req-1", convergeReports: [{ verdict: "Converged", reviewer: null, gaps: [] }] }] },
    /Converge report C-001: reviewer must be/,
  );
});

test("审查者：核实意见的立场不是 agree 或 disputed、或根本不是对象的，被拒绝，且不落盘", async (t) => {
  const cwd = await projectWithReports(t, {});
  const noted = (agentNote) => ({ requirements: [{ id: "req-1", reviews: [{ reviewer: "subagent", findings: [{ title: "标题", agentNote }] }] }] });

  await refused(cwd, noted({ stance: "maybe", text: "拿不准" }), /Review R-001: finding 1 agentNote stance must be "agree" or "disputed"/);
  await refused(cwd, noted("同意"), /Review R-001: finding 1 agentNote stance must be/);
  await refused(
    cwd,
    { requirements: [{ id: "req-1", convergeReports: [{ verdict: "Not converged", reviewer: "subagent", gaps: [{ ...GAP, agentNote: { stance: "maybe", text: "拿不准" } }] }] }] },
    /Converge report C-001: gap 1 agentNote stance must be/,
  );
});

test("审查者：没有写理由的核实意见被拒绝，且不落盘", async (t) => {
  const cwd = await projectWithReports(t, {});
  const noted = (text) => ({ requirements: [{ id: "req-1", reviews: [{ reviewer: "subagent", findings: [{ title: "标题", agentNote: { stance: "agree", text } }] }] }] });

  await refused(cwd, noted(undefined), /Review R-001: finding 1 agentNote needs its reason in text/);
  await refused(cwd, noted(7), /agentNote needs its reason in text/);
  await refused(cwd, noted("   "), /agentNote needs its reason in text/);
});

test("审查者：用户的决定合并进报告后，审查者与核实意见都在", async (t) => {
  const cwd = await projectWithReports(t, { reviews: [{ reviewer: "subagent", findings: [{ ...FINDING, agentNote: AGREE }] }] });

  await runPatch(cwd, { requirements: [{ id: "req-1", reviews: [{ id: "R-001", decision: { action: "pass", findingIds: [] } }] }] });

  const report = (await show(cwd, "req-1")).reviews[0];
  assert.deepEqual({ decision: report.decision?.action, reviewer: report.reviewer, note: report.findings[0].agentNote }, { decision: "pass", reviewer: "subagent", note: AGREE });
});

test("审查者：旧版本存下的报告没有 reviewer，读取时是 main", async (t) => {
  const cwd = await tempProject(t, "happy-code-review-");
  await mkdir(join(cwd, ".happy-code"), { recursive: true });
  await writeFile(join(cwd, ".happy-code", "state.json"), JSON.stringify({
    project: "旧项目",
    agent: { status: "idle", message: "", handled: 0, since: "2026-01-01T00:00:00.000Z" },
    activeId: "req-1",
    requirements: [{
      id: "req-1", title: "旧需求", stage: "review", prd: "## 目标", design: "", spec: "", plan: "", questions: [], checklist: [], tasks: DONE, thread: [],
      reviews: [{ id: "R-001", at: "2026-01-01T00:00:00.000Z", summary: "", findings: [] }],
      convergeReports: [{ id: "C-001", at: "2026-01-01T00:00:00.000Z", verdict: "Converged", summary: "", gaps: [] }],
    }],
  }), "utf8");

  const req = await show(cwd, "req-1");

  assert.deepEqual([req.reviews[0].reviewer, req.convergeReports[0].reviewer], ["main", "main"]);
});

// ---- 页面缝 ----

/** A page on the requirement at that stage, holding these reports, on that stage's tab. */
async function reportPage(t, stage, reports) {
  const ui = await openPage(t, { prefix: "happy-code-review-ui-", activeId: "req-1", requirements: [
    { id: "req-1", title: "每日习惯打卡", stage, tasks: DONE, ...reports },
  ] });
  await ui.tabSelected(stage);
  return ui;
}

test("页面 · 审查者：Review 面板显示报告的审查者", async (t) => {
  const ui = await reportPage(t, "review", { reviews: [{ reviewer: "subagent", summary: "对照 Spec 与 Plan。", findings: [] }] });

  assert.equal(await ui.page.locator('.report[data-report-id="R-001"] .report-reviewer').textContent(), "审查者：subagent");
});

test("页面 · 审查者：自审的报告显示为主 agent（自审）", async (t) => {
  const ui = await reportPage(t, "review", { reviews: [{ reviewer: "main", summary: "", findings: [] }] });

  assert.equal(await ui.page.locator('.report[data-report-id="R-001"] .report-reviewer').textContent(), "审查者：主 agent（自审）");
});

test("页面 · 审查者：Review 面板在每条发现下方显示主 agent 的核实意见", async (t) => {
  const ui = await reportPage(t, "review", { reviews: [{ reviewer: "subagent", summary: "", findings: [
    { ...FINDING, agentNote: AGREE },
    { ...FINDING, title: "打卡接口没有重复打卡的测试", agentNote: FALSE_POSITIVE },
  ] }] });

  assert.deepEqual(await ui.page.locator("#review-list .finding .finding-note").allTextContents(), [
    "主 agent 意见：同意 — 已复现：首次打开是空白页。",
    "主 agent 意见：认为是误报 — test/habit.test.mjs 已覆盖。",
  ]);
});

test("页面 · 审查者：没有核实意见的发现照常显示，只是没有意见行", async (t) => {
  const ui = await reportPage(t, "review", { reviews: [{ reviewer: "subagent", findings: [FINDING] }] });
  const row = ui.page.locator('[data-finding-id="R-001-1"]');

  assert.deepEqual({ title: await row.locator("strong").textContent(), notes: await row.locator(".finding-note").count() }, { title: "今日列表没有空状态引导", notes: 0 });
});

test("页面 · 审查者：带核实意见的报告，每条发现一个勾选框，两个决定按钮可用", async (t) => {
  const ui = await reportPage(t, "review", { reviews: [{ reviewer: "subagent", findings: [{ ...FINDING, agentNote: AGREE }, { ...FINDING, title: "另一条", agentNote: FALSE_POSITIVE }] }] });

  assert.deepEqual({
    boxes: await ui.page.locator("#review-list input[data-finding]").count(),
    reworkEnabled: await ui.page.locator("#review-rework").isEnabled(),
    passEnabled: await ui.page.locator("#review-pass").isEnabled(),
  }, { boxes: 2, reworkEnabled: true, passEnabled: true });
});

test("页面 · 审查者：用户决定之后，报告仍带着审查者与核实意见", async (t) => {
  const ui = await reportPage(t, "review", { reviews: [{ reviewer: "subagent", findings: [{ ...FINDING, agentNote: AGREE }] }] });
  await runPatch(ui.cwd, { requirements: [{ id: "req-1", reviews: [{ id: "R-001", decision: { action: "pass", findingIds: [] } }] }] });
  const card = ui.page.locator('.report[data-report-id="R-001"]');
  await ui.page.waitForFunction(() => document.querySelector('.report[data-report-id="R-001"] .report-head')?.textContent?.includes("你的决定：通过"), null, { timeout: 8000 });

  assert.deepEqual({
    reviewer: await card.locator(".report-reviewer").textContent(),
    note: await card.locator(".finding-note").textContent(),
    boxes: await card.locator("input[data-finding]").count(),
  }, { reviewer: "审查者：subagent", note: "主 agent 意见：同意 — 已复现：首次打开是空白页。", boxes: 0 });
});

test("页面 · 审查者：Converge 面板显示报告的审查者", async (t) => {
  const ui = await reportPage(t, "converge", { convergeReports: [{ verdict: "Not converged", reviewer: "subagent", summary: "", gaps: [GAP] }] });

  assert.equal(await ui.page.locator('[data-converge-report="C-001"] .report-reviewer').textContent(), "审查者：subagent");
});

test("页面 · 审查者：Converge 面板在每条缺口下方显示核实意见", async (t) => {
  const ui = await reportPage(t, "converge", { convergeReports: [{ verdict: "Not converged", reviewer: "subagent", summary: "", gaps: [{ ...GAP, agentNote: FALSE_POSITIVE }] }] });

  assert.deepEqual(await ui.page.locator('[data-converge-report="C-001"] .gap .finding-note').allTextContents(), ["主 agent 意见：认为是误报 — test/habit.test.mjs 已覆盖。"]);
});
