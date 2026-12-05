import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { openPage, runPatch, show, tempProject } from "./harness.mjs";

const DONE = [{ id: "t-1", title: "搭建列表", status: "done", tdd: "green" }];
const AGREE = { stance: "agree", text: "已复现：离线时打卡没有任何反馈。" };
const FALSE_POSITIVE = { stance: "disputed", text: "这个函数名在 GLOSSARY.md 里有定义。" };
const CORRECTNESS = { severity: "critical", dimension: "correctness", title: "离线打卡未实现", detail: "Spec User Story #4：As a user, I want to check in offline, so that I keep my streak.", file: "src/checkin.mjs:41", taskIds: ["t-1"], agentNote: AGREE };
const READABILITY = { severity: "suggestion", dimension: "readability", title: "结算函数名不达意", detail: "`proc(data)` 建议改为 `recordCheckin`。", file: "src/checkout.ts:12", agentNote: FALSE_POSITIVE };
const VERIFICATION = { testsReviewed: true, buildVerified: true, securityChecked: true, notes: "全量套件 41/41。" };
/** What a subagent writes up for code-reviewer, and the main agent's note on each finding. */
const REPORT = {
  reviewer: "subagent",
  fixedPoint: "3f1c9e2",
  verdict: "REQUEST CHANGES",
  overview: "离线打卡缺失，其余实现清晰。",
  findings: [CORRECTNESS, READABILITY],
  wellDone: ["每个任务都有对应的行为测试。"],
  verification: VERIFICATION,
};
/** The least a report can say. */
const CLEAN = { verdict: "APPROVE", findings: [] };
/** A report as the two-axis version saved it: Standards against the repo's standards, Spec against the approved Spec. */
const OLD_TWO_AXIS = {
  id: "R-001", at: "2026-01-01T00:00:00.000Z", reviewer: "subagent", fixedPoint: "3f1c9e2",
  standards: { summary: "一处判断建议。", findings: [
    { id: "R-001-1", category: "violation", severity: "high", title: "没有测试", detail: "" },
    { id: "R-001-2", category: "judgement", severity: "low", title: "函数太长", detail: "", agentNote: FALSE_POSITIVE },
  ] },
  spec: { summary: "离线打卡缺失。", findings: [{ id: "R-001-3", category: "missing", severity: "high", title: "离线打卡未实现", detail: "", taskIds: ["t-1"] }] },
};
/** A report as the version before that saved it: one list, written by the main agent. */
const OLD_ONE_LIST = {
  id: "R-001", at: "2026-01-01T00:00:00.000Z", summary: "对照 Spec 与 Plan。",
  findings: [{ id: "R-001-1", severity: "high", title: "离线打卡未实现", detail: "", taskIds: ["t-1"] }],
};

/** A project with one requirement whose build is finished, holding these reports. */
async function projectWithReports(t, reviews) {
  const cwd = await tempProject(t, "happy-coding-review-");
  await runPatch(cwd, { requirements: [{ id: "req-1", title: "每日习惯打卡", stage: "review", tasks: DONE, reviews }] });
  return cwd;
}

/** A patch carrying one new report; what the report leaves out is what a test is about. */
const reviewed = (report) => ({ requirements: [{ id: "req-1", reviews: [report] }] });

/** A patch that must be refused whole: it fails with that message, and no report reaches the state. */
async function refused(cwd, patch, pattern) {
  await assert.rejects(runPatch(cwd, patch), pattern);
  assert.deepEqual((await show(cwd, "req-1")).reviews, []);
}

/** A state file as an older version saved it, holding these reports; it reads back as they were saved. */
async function projectWithOldReports(t, reviews) {
  const cwd = await tempProject(t, "happy-coding-review-");
  await mkdir(join(cwd, ".happy-coding"), { recursive: true });
  await writeFile(join(cwd, ".happy-coding", "state.json"), JSON.stringify({
    project: "旧项目",
    agent: { status: "idle", message: "", handled: 0, since: "2026-01-01T00:00:00.000Z" },
    activeId: "req-1",
    requirements: [{ id: "req-1", title: "旧需求", stage: "review", prd: "", design: "", spec: "", plan: "", questions: [], tasks: DONE, thread: [], reviews }],
  }), "utf8");
  return cwd;
}

// ---- 命令行缝 ----

test("五维度：报告带着结论、概述与发现保存，发现从头连续编号", async (t) => {
  const cwd = await projectWithReports(t, [REPORT]);

  const report = (await show(cwd, "req-1")).reviews[0];

  assert.deepEqual(
    {
      id: report.id,
      reviewer: report.reviewer,
      fixedPoint: report.fixedPoint,
      verdict: report.verdict,
      overview: report.overview,
      findings: report.findings.map((/** @type {{id: string, severity: string, dimension: string, file?: string, taskIds?: string[]}} */ f) => [f.id, f.severity, f.dimension, f.file, f.taskIds]),
    },
    {
      id: "R-001",
      reviewer: "subagent",
      fixedPoint: "3f1c9e2",
      verdict: "REQUEST CHANGES",
      overview: "离线打卡缺失，其余实现清晰。",
      findings: [
        ["R-001-1", "critical", "correctness", "src/checkin.mjs:41", ["t-1"]],
        ["R-001-2", "suggestion", "readability", "src/checkout.ts:12", undefined],
      ],
    },
  );
});

test("五维度：报告要有 findings 数组", async (t) => {
  const cwd = await projectWithReports(t, []);

  await refused(cwd, reviewed({ summary: "没有发现" }), /Review R-001 needs a findings array/);
  await refused(cwd, reviewed({ verdict: "APPROVE" }), /Review R-001 needs a findings array/);
  await refused(cwd, reviewed({ verdict: "APPROVE", findings: "没有" }), /Review R-001 needs a findings array/);
});

test("结论：verdict 只能是 APPROVE 或 REQUEST CHANGES", async (t) => {
  const cwd = await projectWithReports(t, []);

  await refused(cwd, reviewed({ findings: [] }), /Review R-001: verdict must be "APPROVE" or "REQUEST CHANGES"/);
  await refused(cwd, reviewed({ verdict: "LGTM", findings: [] }), /Review R-001: verdict must be/);
  await refused(cwd, reviewed({ verdict: "approve", findings: [] }), /Review R-001: verdict must be/);
});

test("结论：有 critical 发现的报告不能是 APPROVE，且不落盘", async (t) => {
  const cwd = await projectWithReports(t, []);

  await refused(cwd, reviewed({ ...REPORT, verdict: "APPROVE" }), /Review R-001: a report with a critical finding cannot be APPROVE; the verdict must be "REQUEST CHANGES"/);
});

test("结论：只有重要问题与建议的报告可以是 APPROVE", async (t) => {
  const cwd = await projectWithReports(t, []);
  await runPatch(cwd, reviewed({ ...REPORT, verdict: "APPROVE", findings: [{ ...READABILITY, severity: "important" }, READABILITY] }));

  assert.equal((await show(cwd, "req-1")).reviews[0].verdict, "APPROVE");
});

test("分级：severity 只能是 critical、important 或 suggestion", async (t) => {
  const cwd = await projectWithReports(t, []);
  const withFinding = (finding) => reviewed({ ...REPORT, findings: [finding] });

  await refused(cwd, withFinding({ ...CORRECTNESS, severity: "high" }), /Review R-001: finding 1 severity must be "critical", "important" or "suggestion"/);
  const { severity: _omitted, ...withoutSeverity } = READABILITY;
  await refused(cwd, withFinding(withoutSeverity), /Review R-001: finding 1 severity must be/);
});

test("维度：dimension 只能是五个维度之一", async (t) => {
  const cwd = await projectWithReports(t, []);

  await refused(cwd, reviewed({ ...REPORT, findings: [{ ...READABILITY, dimension: "spec" }] }), /Review R-001: finding 1 dimension must be "correctness", "readability", "architecture", "security" or "performance"/);
  const { dimension: _omitted, ...withoutDimension } = READABILITY;
  await refused(cwd, reviewed({ ...REPORT, findings: [withoutDimension] }), /Review R-001: finding 1 dimension must be/);
});

test("审查者：报告带 reviewer 时照存，没带时是 main", async (t) => {
  const cwd = await projectWithReports(t, [REPORT, { ...REPORT, reviewer: undefined }]);

  assert.deepEqual((await show(cwd, "req-1")).reviews.map((report) => report.reviewer), ["subagent", "main"]);
});

test("审查者：reviewer 不是 main 或 subagent 的 patch 被拒绝，且不落盘", async (t) => {
  const cwd = await projectWithReports(t, []);

  await refused(cwd, reviewed({ ...REPORT, reviewer: "robot" }), /Review R-001: reviewer must be "main" or "subagent"/);
  await refused(cwd, reviewed({ ...REPORT, reviewer: null }), /Review R-001: reviewer must be/);
  await refused(cwd, reviewed({ ...REPORT, reviewer: ["subagent"] }), /Review R-001: reviewer must be/);
});

test("审查者：每条发现都可以带主 agent 的核实意见", async (t) => {
  const cwd = await projectWithReports(t, [REPORT]);

  const report = (await show(cwd, "req-1")).reviews[0];

  assert.deepEqual(report.findings.map((/** @type {{agentNote?: object}} */ f) => f.agentNote), [AGREE, FALSE_POSITIVE]);
});

test("审查者：核实意见的立场不是 agree 或 disputed 的 patch 被拒绝，且不落盘", async (t) => {
  const cwd = await projectWithReports(t, []);
  const noted = (agentNote) => reviewed({ ...REPORT, findings: [{ ...READABILITY, agentNote }] });

  await refused(cwd, noted({ stance: "maybe", text: "拿不准" }), /Review R-001: finding 1 agentNote stance must be "agree" or "disputed"/);
  await refused(cwd, noted("同意"), /Review R-001: finding 1 agentNote stance must be/);
});

test("审查者：没有写理由的核实意见被拒绝，且不落盘", async (t) => {
  const cwd = await projectWithReports(t, []);
  const noted = (agentNote) => reviewed({ ...REPORT, findings: [{ ...READABILITY, agentNote }] });

  await refused(cwd, noted({ stance: "agree", text: "   " }), /Review R-001: finding 1 agentNote needs its reason in text/);
  await refused(cwd, noted({ stance: "agree", text: 7 }), /Review R-001: finding 1 agentNote needs its reason in text/);
});

test("审查者：用户的决定合并进报告后，审查者、核实意见与发现都在", async (t) => {
  const cwd = await projectWithReports(t, [REPORT]);

  await runPatch(cwd, { requirements: [{ id: "req-1", reviews: [{ id: "R-001", decision: { action: "rework", findingIds: ["R-001-1"] } }] }] });

  const report = (await show(cwd, "req-1")).reviews[0];
  assert.deepEqual(
    { action: report.decision?.action, reviewer: report.reviewer, verdict: report.verdict, notes: report.findings.map((/** @type {{agentNote?: object}} */ f) => f.agentNote) },
    { action: "rework", reviewer: "subagent", verdict: "REQUEST CHANGES", notes: [AGREE, FALSE_POSITIVE] },
  );
});

test("做得好的地方与验证情况：照存", async (t) => {
  const cwd = await projectWithReports(t, [REPORT]);

  const report = (await show(cwd, "req-1")).reviews[0];

  assert.deepEqual([report.wellDone, report.verification], [["每个任务都有对应的行为测试。"], VERIFICATION]);
});

test("做得好的地方与验证情况：报告没说也不拦", async (t) => {
  const cwd = await projectWithReports(t, [CLEAN]);

  const report = (await show(cwd, "req-1")).reviews[0];

  assert.deepEqual([report.wellDone, report.verification], [[], undefined]);
});

test("做得好的地方与验证情况：形状不对的 patch 被拒绝，且不落盘", async (t) => {
  const cwd = await projectWithReports(t, []);

  await refused(cwd, reviewed({ ...CLEAN, wellDone: "很好" }), /Review R-001: wellDone must be a list of lines/);
  await refused(cwd, reviewed({ ...CLEAN, wellDone: [7] }), /Review R-001: wellDone must be a list of lines/);
  await refused(cwd, reviewed({ ...CLEAN, verification: "都看过" }), /Review R-001: verification must be an object/);
  await refused(cwd, reviewed({ ...CLEAN, verification: { testsReviewed: "yes" } }), /Review R-001: verification.testsReviewed must be true or false/);
  await refused(cwd, reviewed({ ...CLEAN, verification: { notes: 41 } }), /Review R-001: verification.notes must be text/);
});

test("旧报告读取时迁移：两个轴的发现各归其维度，分级换成三级，不补结论", async (t) => {
  const cwd = await projectWithOldReports(t, [OLD_TWO_AXIS]);

  const report = (await show(cwd, "req-1")).reviews[0];

  assert.deepEqual(
    {
      verdict: report.verdict,
      overview: report.overview,
      findings: report.findings.map((/** @type {{id: string, severity: string, dimension: string, category?: string, agentNote?: object}} */ f) => [f.id, f.severity, f.dimension, f.category, f.agentNote]),
      wellDone: report.wellDone,
      verification: report.verification,
    },
    {
      verdict: undefined,
      overview: "Standards：一处判断建议。\nSpec：离线打卡缺失。",
      findings: [
        ["R-001-1", "critical", "readability", undefined, undefined],
        ["R-001-2", "suggestion", "architecture", undefined, FALSE_POSITIVE],
        ["R-001-3", "critical", "correctness", undefined, undefined],
      ],
      wellDone: [],
      verification: undefined,
    },
  );
});

test("旧报告读取时迁移：单列表的发现归入正确性，审查者是主 agent，下一次写入落盘", async (t) => {
  const cwd = await projectWithOldReports(t, [OLD_ONE_LIST]);
  const stateFile = join(cwd, ".happy-coding", "state.json");

  const report = (await show(cwd, "req-1")).reviews[0];
  assert.deepEqual([report.reviewer, report.overview, report.findings.map((/** @type {{id: string, severity: string, dimension: string}} */ f) => [f.id, f.severity, f.dimension])], ["main", "对照 Spec 与 Plan。", [["R-001-1", "critical", "correctness"]]]);

  await runPatch(cwd, { agent: { handled: 0 } });
  const saved = JSON.parse(await readFile(stateFile, "utf8"));
  assert.deepEqual([JSON.stringify(saved.requirements[0].reviews).includes("category"), JSON.stringify(saved.requirements[0].reviews).includes("summary")], [false, false]);
});

// ---- 页面缝 ----

/** A page on the requirement at Review, holding these reports, on the Review tab. */
async function reportPage(t, reviews) {
  const ui = await openPage(t, { prefix: "happy-coding-review-ui-", activeId: "req-1", requirements: [
    { id: "req-1", title: "每日习惯打卡", stage: "review", tasks: DONE, reviews },
  ] });
  await ui.tabSelected("review");
  return ui;
}

test("页面 · Review：面板按严重、重要、建议三级分区，顺序固定", async (t) => {
  const ui = await reportPage(t, [REPORT]);

  assert.deepEqual(
    await ui.page.locator("#review-list .level").evaluateAll((levels) => levels.map((/** @type {HTMLElement} */ level) => [level.dataset.severity, level.querySelector("h4")?.textContent])),
    [["critical", "严重 · Critical（1）"], ["important", "重要 · Important（0）"], ["suggestion", "建议 · Suggestion（1）"]],
  );
});

test("页面 · Review：报告头部写明结论，悬停提示是原文", async (t) => {
  const ui = await reportPage(t, [REPORT]);
  const badge = ui.page.locator('[data-report-id="R-001"] .verdict');

  assert.deepEqual({ text: await badge.textContent(), title: await badge.getAttribute("title") }, { text: "结论：要求修改", title: "Verdict: REQUEST CHANGES" });
});

test("页面 · Review：通过的报告结论是通过", async (t) => {
  const ui = await reportPage(t, [CLEAN]);

  assert.deepEqual(
    { text: await ui.page.locator('[data-report-id="R-001"] .verdict').textContent(), verdict: await ui.page.locator('[data-report-id="R-001"] .verdict').getAttribute("data-verdict") },
    { text: "结论：通过", verdict: "APPROVE" },
  );
});

test("页面 · Review：概述写在分区之前", async (t) => {
  const ui = await reportPage(t, [REPORT]);

  assert.deepEqual(await ui.page.locator("#review-list .report-overview").allTextContents(), ["概述：离线打卡缺失，其余实现清晰。"]);
});

test("页面 · Review：每条发现带维度徽标，落在自己分级的分区里，不再带分级徽标", async (t) => {
  const ui = await reportPage(t, [REPORT]);

  assert.deepEqual(
    await ui.page.locator("#review-list .level .finding").evaluateAll((rows) => rows.map((/** @type {HTMLElement} */ row) => [row.closest(".level")?.getAttribute("data-severity"), row.getAttribute("data-finding-id"), row.querySelector(".dimension")?.textContent])),
    [["critical", "R-001-1", "正确性"], ["suggestion", "R-001-2", "可读性"]],
  );
  assert.equal(await ui.page.locator("#review-list .finding .severity").count(), 0);
});

test("页面 · Review：空的分区写「无」", async (t) => {
  const ui = await reportPage(t, [REPORT]);

  assert.deepEqual(await ui.page.locator("#review-list .level .empty").allTextContents(), ["无"]);
});

test("页面 · Review：报告写明基准点", async (t) => {
  const ui = await reportPage(t, [REPORT]);

  assert.equal(await ui.page.locator('.report[data-report-id="R-001"] .report-base').textContent(), "基准点：3f1c9e2");
});

test("页面 · Review：做得好的地方与验证情况照着报告显示", async (t) => {
  const ui = await reportPage(t, [REPORT]);

  assert.deepEqual(
    {
      well: await ui.page.locator("#review-list .well-done li").allTextContents(),
      verification: await ui.page.locator("#review-list .verification").textContent(),
    },
    { well: ["每个任务都有对应的行为测试。"], verification: "验证情况测试已审：是 · 构建已验证：是 · 安全已检查：是全量套件 41/41。" },
  );
});

test("页面 · Review：做得好的地方与验证情况没有内容时不显示", async (t) => {
  const ui = await reportPage(t, [{ ...CLEAN, wellDone: [], verification: {} }]);

  assert.deepEqual([await ui.page.locator("#review-list .well-done").count(), await ui.page.locator("#review-list .verification").count()], [0, 0]);
});

test("页面 · Review：旧版报告写明没有结论", async (t) => {
  const ui = await openPage(t, { prefix: "happy-coding-review-ui-", activeId: "req-1", requirements: [] });
  await mkdir(join(ui.cwd, ".happy-coding"), { recursive: true });
  await writeFile(join(ui.cwd, ".happy-coding", "state.json"), JSON.stringify({
    project: "旧项目",
    agent: { status: "idle", message: "", handled: 0, since: "2026-01-01T00:00:00.000Z" },
    activeId: "req-1",
    requirements: [{ id: "req-1", title: "旧需求", stage: "review", prd: "", design: "", spec: "", plan: "", questions: [], tasks: DONE, thread: [], reviews: [OLD_ONE_LIST] }],
  }), "utf8");
  await ui.open();
  await ui.tabSelected("review");

  assert.deepEqual(
    {
      verdict: await ui.page.locator('[data-report-id="R-001"] .verdict').textContent(),
      finding: await ui.page.locator('[data-finding-id="R-001-1"]').evaluate((row) => [row.closest(".level")?.getAttribute("data-severity"), row.querySelector(".dimension")?.textContent, row.querySelector("strong")?.textContent]),
    },
    { verdict: "无结论（旧版报告）", finding: ["critical", "正确性", "离线打卡未实现"] },
  );
});

test("页面 · Review：还没有报告时说明会按五个维度审查", async (t) => {
  const ui = await reportPage(t, []);

  assert.deepEqual(
    [await ui.page.locator("#review-list .empty").textContent(), await ui.page.locator("#review-rework").isEnabled()],
    ["实现完成后，Agent 会按 code-reviewer 的五个维度审查改动，并在这里提交报告。", false],
  );
});

test("页面 · 审查者：Review 面板在每条发现下方显示主 agent 的核实意见", async (t) => {
  const ui = await reportPage(t, [REPORT]);

  assert.deepEqual(await ui.page.locator("#review-list .finding .finding-note").allTextContents(), [
    "主 agent 意见：同意 — 已复现：离线时打卡没有任何反馈。",
    "主 agent 意见：认为是误报 — 这个函数名在 GLOSSARY.md 里有定义。",
  ]);
});

test("页面 · 审查者：没有核实意见的发现照常显示，只是没有意见行", async (t) => {
  const ui = await reportPage(t, [{ ...REPORT, findings: [{ ...READABILITY, agentNote: undefined }] }]);
  const row = ui.page.locator('[data-finding-id="R-001-1"]');

  assert.deepEqual({ title: await row.locator("strong").textContent(), notes: await row.locator(".finding-note").count() }, { title: "结算函数名不达意", notes: 0 });
});

test("页面 · 审查者：勾选框等于发现数，两个决定按钮可用，通过即完成", async (t) => {
  const ui = await reportPage(t, [REPORT]);

  assert.deepEqual({
    boxes: await ui.page.locator("#review-list input[data-finding]").count(),
    reworkEnabled: await ui.page.locator("#review-rework").isEnabled(),
    passEnabled: await ui.page.locator("#review-pass").isEnabled(),
    passLabel: await ui.page.locator("#review-pass").textContent(),
  }, { boxes: 2, reworkEnabled: true, passEnabled: true, passLabel: "通过并完成" });
});

test("页面 · 审查者：用户决定之后，报告仍带着审查者与核实意见", async (t) => {
  const ui = await reportPage(t, [REPORT]);
  await runPatch(ui.cwd, { requirements: [{ id: "req-1", reviews: [{ id: "R-001", decision: { action: "pass", findingIds: [] } }] }] });
  const card = ui.page.locator('.report[data-report-id="R-001"]');
  await ui.page.waitForFunction(() => document.querySelector('.report[data-report-id="R-001"] .report-head')?.textContent?.includes("你的决定：通过"), null, { timeout: 8000 });

  assert.deepEqual({
    reviewer: await card.locator(".report-reviewer").textContent(),
    notes: await card.locator(".finding-note").count(),
    boxes: await card.locator("input[data-finding]").count(),
  }, { reviewer: "审查者：subagent", notes: 2, boxes: 0 });
});
