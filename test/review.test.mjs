import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { openPage, runPatch, show, tempProject } from "./harness.mjs";

const DONE = [{ id: "t-1", title: "搭建列表", status: "done", tdd: "green" }];
const AGREE = { stance: "agree", text: "已复现：离线时打卡没有任何反馈。" };
const FALSE_POSITIVE = { stance: "disputed", text: "这个函数名在 GLOSSARY.md 里有定义。" };
const STANDARD = { category: "judgement", severity: "low", title: "结算函数名不达意", detail: "可能的 Mysterious Name：`proc(data)`。", file: "src/checkout.ts", agentNote: FALSE_POSITIVE };
const SPEC = { category: "missing", severity: "high", title: "离线打卡未实现", detail: "Spec：As a user, I want to check in offline, so that I keep my streak.", taskIds: ["t-1"], agentNote: AGREE };
const REPORT = {
  reviewer: "subagent",
  fixedPoint: "3f1c9e2",
  standards: { summary: "一处命名。", findings: [STANDARD] },
  spec: { summary: "离线打卡缺失。", findings: [SPEC] },
};

/** A project with one requirement whose implementation is finished, holding these reports. */
async function projectWithReports(t, reports) {
  const cwd = await tempProject(t, "happy-code-review-");
  await runPatch(cwd, { requirements: [{ id: "req-1", title: "每日习惯打卡", stage: "review", tasks: DONE, ...reports }] });
  return cwd;
}

/** A report with the given axes; what is left out is what a test is about. */
const reviewed = (axes) => ({ requirements: [{ id: "req-1", reviews: [axes] }] });

/** A patch that must be refused whole: it fails with that message, and no report reaches the state. */
async function refused(cwd, patch, pattern) {
  await assert.rejects(runPatch(cwd, patch), pattern);
  assert.deepEqual((await show(cwd, "req-1")).reviews, []);
}

// ---- 命令行缝 ----

test("双轴：报告的 Standards 与 Spec 各自保存，发现从头连续编号", async (t) => {
  const cwd = await projectWithReports(t, { reviews: [REPORT] });

  const report = (await show(cwd, "req-1")).reviews[0];

  assert.deepEqual(
    {
      id: report.id,
      fixedPoint: report.fixedPoint,
      standards: report.standards.findings.map((/** @type {{id: string, category: string, file?: string}} */ f) => [f.id, f.category, f.file]),
      spec: report.spec.findings.map((/** @type {{id: string, category: string, taskIds?: string[]}} */ f) => [f.id, f.category, f.taskIds]),
    },
    {
      id: "R-001",
      fixedPoint: "3f1c9e2",
      standards: [["R-001-1", "judgement", "src/checkout.ts"]],
      spec: [["R-001-2", "missing", ["t-1"]]],
    },
  );
});

test("双轴：报告的两个轴都要有 findings 数组", async (t) => {
  const cwd = await projectWithReports(t, {});
  const need = /Review R-001 needs a standards.findings array and a spec.findings array/;

  await refused(cwd, reviewed({ summary: "没有轴" }), need);
  await refused(cwd, reviewed({ standards: { findings: [] } }), need);
  await refused(cwd, reviewed({ spec: { findings: [] } }), need);
  await refused(cwd, reviewed({ standards: { findings: [] }, spec: { findings: "没有" } }), need);
});

test("双轴：发现的 category 必须属于它所在的轴", async (t) => {
  const cwd = await projectWithReports(t, {});

  await refused(cwd, reviewed({ standards: { findings: [{ ...STANDARD, category: "missing" }] }, spec: { findings: [] } }), /Review R-001: standards finding 1 category must be "violation" or "judgement"/);
  await refused(cwd, reviewed({ standards: { findings: [] }, spec: { findings: [{ ...SPEC, category: "violation" }] } }), /Review R-001: spec finding 1 category must be "missing", "creep" or "wrong"/);
  const { category: _omitted, ...withoutCategory } = SPEC;
  await refused(cwd, reviewed({ standards: { findings: [] }, spec: { findings: [withoutCategory] } }), /Review R-001: spec finding 1 category must be/);
});

test("双轴：severity 只能是 high、medium 或 low，缺省是 medium", async (t) => {
  const cwd = await projectWithReports(t, {});
  const severities = (severity) => reviewed({ standards: { findings: [{ ...STANDARD, severity }] }, spec: { findings: [] } });

  await refused(cwd, severities("huge"), /Review R-001: standards finding 1 severity must be high, medium or low/);
  await refused(cwd, reviewed({ standards: { findings: [] }, spec: { findings: [{ ...SPEC, severity: "blocker" }] } }), /Review R-001: spec finding 1 severity must be/);
  await runPatch(cwd, reviewed({ standards: { findings: [{ category: "violation", title: "没有测试" }] }, spec: { findings: [] } }));

  const reports = (await show(cwd, "req-1")).reviews;
  assert.deepEqual(reports.map((/** @type {{standards: {findings: {severity: string}[]}}} */ r) => r.standards.findings[0].severity), ["medium"]);
});

test("审查者：报告带 reviewer 时照存，没带时是 main", async (t) => {
  const cwd = await projectWithReports(t, { reviews: [REPORT, { ...REPORT, reviewer: undefined }] });

  assert.deepEqual((await show(cwd, "req-1")).reviews.map((report) => report.reviewer), ["subagent", "main"]);
});

test("审查者：reviewer 不是 main 或 subagent 的 patch 被拒绝，且不落盘", async (t) => {
  const cwd = await projectWithReports(t, {});

  await refused(cwd, reviewed({ ...REPORT, reviewer: "robot" }), /Review R-001: reviewer must be "main" or "subagent"/);
  await refused(cwd, reviewed({ ...REPORT, reviewer: null }), /Review R-001: reviewer must be/);
  await refused(cwd, reviewed({ ...REPORT, reviewer: ["subagent"] }), /Review R-001: reviewer must be/);
});

test("审查者：两个轴的发现都可带主 agent 的核实意见", async (t) => {
  const cwd = await projectWithReports(t, { reviews: [REPORT] });

  const report = (await show(cwd, "req-1")).reviews[0];

  assert.deepEqual([report.standards.findings[0].agentNote, report.spec.findings[0].agentNote], [FALSE_POSITIVE, AGREE]);
});

test("审查者：核实意见的立场不是 agree 或 disputed、或根本不是对象的，被拒绝，且不落盘", async (t) => {
  const cwd = await projectWithReports(t, {});
  const noted = (agentNote, axis) => reviewed({
    standards: { findings: axis === "standards" ? [{ ...STANDARD, agentNote }] : [] },
    spec: { findings: axis === "spec" ? [{ ...SPEC, agentNote }] : [] },
  });

  await refused(cwd, noted({ stance: "maybe", text: "拿不准" }, "standards"), /Review R-001: standards finding 1 agentNote stance must be "agree" or "disputed"/);
  await refused(cwd, noted("同意", "spec"), /Review R-001: spec finding 1 agentNote stance must be/);
});

test("审查者：没有写理由的核实意见被拒绝，且不落盘", async (t) => {
  const cwd = await projectWithReports(t, {});

  await refused(cwd, reviewed({ standards: { findings: [{ ...STANDARD, agentNote: { stance: "agree", text: "   " } }] }, spec: { findings: [] } }), /Review R-001: standards finding 1 agentNote needs its reason in text/);
  await refused(cwd, reviewed({ standards: { findings: [] }, spec: { findings: [{ ...SPEC, agentNote: { stance: "agree", text: 7 } }] } }), /Review R-001: spec finding 1 agentNote needs its reason in text/);
});

test("审查者：用户的决定合并进报告后，审查者、核实意见与两个轴都在", async (t) => {
  const cwd = await projectWithReports(t, { reviews: [REPORT] });

  await runPatch(cwd, { requirements: [{ id: "req-1", reviews: [{ id: "R-001", decision: { action: "rework", findingIds: ["R-001-2"] } }] }] });

  const report = (await show(cwd, "req-1")).reviews[0];
  assert.deepEqual(
    {
      action: report.decision?.action,
      reviewer: report.reviewer,
      notes: [report.standards.findings[0].agentNote, report.spec.findings[0].agentNote],
    },
    { action: "rework", reviewer: "subagent", notes: [FALSE_POSITIVE, AGREE] },
  );
});

test("旧版本存下的报告（单列表发现、没有 reviewer）读取时归入 Spec 轴，审查者是主 agent", async (t) => {
  const cwd = await tempProject(t, "happy-code-review-");
  await mkdir(join(cwd, ".happy-code"), { recursive: true });
  await writeFile(join(cwd, ".happy-code", "state.json"), JSON.stringify({
    project: "旧项目",
    agent: { status: "idle", message: "", handled: 0, since: "2026-01-01T00:00:00.000Z" },
    activeId: "req-1",
    requirements: [{
      id: "req-1", title: "旧需求", stage: "review", prd: "## 目标", design: "", spec: "", plan: "", questions: [], checklist: [], tasks: DONE, thread: [],
      reviews: [{ id: "R-001", at: "2026-01-01T00:00:00.000Z", summary: "对照 Spec 与 Plan。", findings: [{ id: "R-001-1", severity: "high", title: "离线打卡未实现", detail: "", taskIds: ["t-1"] }] }],
      convergeReports: [{ id: "C-001", at: "2026-01-01T00:00:00.000Z", verdict: "Converged", summary: "", gaps: [] }],
    }],
  }), "utf8");

  const report = (await show(cwd, "req-1")).reviews[0];

  assert.deepEqual([report.reviewer, report.standards.findings.length, report.spec.summary, report.spec.findings.map((/** @type {{id: string}} */ f) => f.id)], ["main", 0, "对照 Spec 与 Plan。", ["R-001-1"]]);
});

// ---- 页面缝 ----

/** A page on the requirement at Review, holding these reports, on the Review tab. */
async function reportPage(t, reports) {
  const ui = await openPage(t, { prefix: "happy-code-review-ui-", activeId: "req-1", requirements: [
    { id: "req-1", title: "每日习惯打卡", stage: "review", tasks: DONE, ...reports },
  ] });
  await ui.tabSelected("review");
  return ui;
}

test("页面 · 双轴：Review 面板把两个轴分开展示，Standards 在前", async (t) => {
  const ui = await reportPage(t, { reviews: [REPORT] });

  assert.deepEqual(
    await ui.page.locator("#review-list .axis").evaluateAll((axes) => axes.map((/** @type {HTMLElement} */ axis) => [axis.dataset.axis, axis.querySelector("h4")?.textContent])),
    [["standards", "Standards · 规范"], ["spec", "Spec · 规格"]],
  );
});

test("页面 · 双轴：每个轴先写小结，发现各带类别，并各有一行计数与最严重问题小结", async (t) => {
  const ui = await reportPage(t, { reviews: [REPORT] });

  assert.deepEqual(await ui.page.locator("#review-list .finding .category").allTextContents(), ["判断建议", "缺失"]);
  assert.deepEqual(await ui.page.locator("#review-list .axis .axis-summary").allTextContents(), ["一处命名。", "离线打卡缺失。"]);
  assert.deepEqual(await ui.page.locator("#review-list .axis .axis-stat").allTextContents(), [
    "共 1 条 · 最严重：[低] 结算函数名不达意",
    "共 1 条 · 最严重：[高] 离线打卡未实现",
  ]);
});

test("页面 · 双轴：报告写明基准点", async (t) => {
  const ui = await reportPage(t, { reviews: [REPORT] });

  assert.equal(await ui.page.locator('.report[data-report-id="R-001"] .report-base').textContent(), "基准点：3f1c9e2");
});

test("页面 · 双轴：没有发现的轴写明没有发现问题", async (t) => {
  const ui = await reportPage(t, { reviews: [{ standards: { findings: [] }, spec: { findings: [] } }] });

  assert.deepEqual(await ui.page.locator("#review-list .axis .empty").allTextContents(), ["没有发现问题。", "没有发现问题。"]);
});

test("页面 · 审查者：Review 面板在每条发现下方显示主 agent 的核实意见", async (t) => {
  const ui = await reportPage(t, { reviews: [REPORT] });

  assert.deepEqual(await ui.page.locator("#review-list .finding .finding-note").allTextContents(), [
    "主 agent 意见：认为是误报 — 这个函数名在 GLOSSARY.md 里有定义。",
    "主 agent 意见：同意 — 已复现：离线时打卡没有任何反馈。",
  ]);
});

test("页面 · 审查者：没有核实意见的发现照常显示，只是没有意见行", async (t) => {
  const ui = await reportPage(t, { reviews: [{ standards: { findings: [] }, spec: { findings: [{ ...SPEC, agentNote: undefined }] } }] });
  const row = ui.page.locator('[data-finding-id="R-001-1"]');

  assert.deepEqual({ title: await row.locator("strong").textContent(), notes: await row.locator(".finding-note").count() }, { title: "离线打卡未实现", notes: 0 });
});

test("页面 · 审查者：旧报告里没有类别的发现没有类别徽标", async (t) => {
  const ui = await openPage(t, { prefix: "happy-code-review-ui-", activeId: "req-1", requirements: [] });
  await mkdir(join(ui.cwd, ".happy-code"), { recursive: true });
  await writeFile(join(ui.cwd, ".happy-code", "state.json"), JSON.stringify({
    project: "旧项目",
    agent: { status: "idle", message: "", handled: 0, since: "2026-01-01T00:00:00.000Z" },
    activeId: "req-1",
    requirements: [{
      id: "req-1", title: "旧需求", stage: "review", prd: "", design: "", spec: "", plan: "", questions: [], tasks: DONE, thread: [],
      reviews: [{ id: "R-001", at: "2026-01-01T00:00:00.000Z", summary: "", findings: [{ id: "R-001-1", severity: "high", title: "旧发现", detail: "" }] }],
    }],
  }), "utf8");
  await ui.open();
  await ui.tabSelected("review");

  assert.deepEqual(
    { title: await ui.page.locator('[data-finding-id="R-001-1"] strong').textContent(), categories: await ui.page.locator("#review-list .finding .category").count() },
    { title: "旧发现", categories: 0 },
  );
});

test("页面 · 审查者：勾选框等于两轴发现之和，两个决定按钮可用，通过即完成", async (t) => {
  const ui = await reportPage(t, { reviews: [REPORT] });

  assert.deepEqual({
    boxes: await ui.page.locator("#review-list input[data-finding]").count(),
    reworkEnabled: await ui.page.locator("#review-rework").isEnabled(),
    passEnabled: await ui.page.locator("#review-pass").isEnabled(),
    passLabel: await ui.page.locator("#review-pass").textContent(),
  }, { boxes: 2, reworkEnabled: true, passEnabled: true, passLabel: "通过并完成" });
});

test("页面 · 审查者：用户决定之后，报告仍带着审查者与核实意见", async (t) => {
  const ui = await reportPage(t, { reviews: [REPORT] });
  await runPatch(ui.cwd, { requirements: [{ id: "req-1", reviews: [{ id: "R-001", decision: { action: "pass", findingIds: [] } }] }] });
  const card = ui.page.locator('.report[data-report-id="R-001"]');
  await ui.page.waitForFunction(() => document.querySelector('.report[data-report-id="R-001"] .report-head')?.textContent?.includes("你的决定：通过"), null, { timeout: 8000 });

  assert.deepEqual({
    reviewer: await card.locator(".report-reviewer").textContent(),
    notes: await card.locator(".finding-note").count(),
    boxes: await card.locator("input[data-finding]").count(),
  }, { reviewer: "审查者：subagent", notes: 2, boxes: 0 });
});
