import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { api, cliPath, makeTempRepo, startServer } from "./helpers.mjs";
import { createDoneRequirement } from "./task-helpers.mjs";

const execFileAsync = promisify(execFile);

test("添加未分类反馈与 Agent 建议不会改变状态，普通讨论确认后只追加记录", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const { id, revision } = await createDoneRequirement(server.url);

  const added = await api(server.url, `/api/requirements/${id}/feedback`, {
    method: "POST",
    body: JSON.stringify({
      body: "按钮文案看起来不错，可以保持现状。",
      suggestedClassification: "discussion",
      expectedRevision: revision,
      actor: "agent",
    }),
  });
  assert.equal(added.status, 201);
  assert.equal(added.body.requirement.state, "done");
  assert.equal(added.body.requirement.reopened, false);
  assert.equal(added.body.feedback.classification, "unclassified");
  assert.equal(added.body.feedback.suggestedClassification, "discussion");

  const denied = await api(server.url, `/api/requirements/${id}/feedback/${added.body.feedback.id}/confirm`, {
    method: "POST",
    body: JSON.stringify({
      classification: "discussion",
      expectedRevision: added.body.requirement.revision,
      actor: "agent",
      confirmed: true,
    }),
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error.code, "APPROVAL_REQUIRED");

  const confirmed = await api(server.url, `/api/requirements/${id}/feedback/${added.body.feedback.id}/confirm`, {
    method: "POST",
    body: JSON.stringify({
      classification: "discussion",
      reason: "仅为普通讨论，无需改动",
      expectedRevision: added.body.requirement.revision,
      actor: "user",
      confirmed: true,
    }),
  });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.body.requirement.state, "done");
  assert.equal(confirmed.body.requirement.reopened, false);
  assert.equal(confirmed.body.feedback.classification, "discussion");
});

test("缺陷反馈清除 done、设置 reopened 并默认回流到 review，再次完成清除 reopened 且保留历史", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const { id, revision } = await createDoneRequirement(server.url);

  const added = await api(server.url, `/api/requirements/${id}/feedback`, {
    method: "POST",
    body: JSON.stringify({
      body: "弱网下提交反馈会超时未提示",
      suggestedClassification: "defect",
      expectedRevision: revision,
      actor: "agent",
    }),
  });
  assert.equal(added.status, 201);

  const noReason = await api(server.url, `/api/requirements/${id}/feedback/${added.body.feedback.id}/confirm`, {
    method: "POST",
    body: JSON.stringify({
      classification: "defect",
      expectedRevision: added.body.requirement.revision,
      actor: "user",
      confirmed: true,
    }),
  });
  assert.equal(noReason.status, 400);
  assert.equal(noReason.body.error.code, "REASON_REQUIRED");

  const reopened = await api(server.url, `/api/requirements/${id}/feedback/${added.body.feedback.id}/confirm`, {
    method: "POST",
    body: JSON.stringify({
      classification: "defect",
      reason: "弱网超时未满足 AC-001",
      expectedRevision: added.body.requirement.revision,
      actor: "user",
      confirmed: true,
    }),
  });
  assert.equal(reopened.status, 200);
  assert.equal(reopened.body.requirement.state, "review");
  assert.equal(reopened.body.requirement.reopened, true);
  assert.equal(reopened.body.requirement.reopenedReason, "弱网超时未满足 AC-001");

  let nextRevision = reopened.body.requirement.revision;
  const verifying = await api(server.url, `/api/requirements/${id}/transitions`, {
    method: "POST",
    body: JSON.stringify({ to: "verifying", expectedRevision: nextRevision, actor: "agent" }),
  });
  assert.equal(verifying.status, 200);
  nextRevision = verifying.body.requirement.revision;

  const redone = await api(server.url, `/api/requirements/${id}/transitions`, {
    method: "POST",
    body: JSON.stringify({ to: "done", expectedRevision: nextRevision, actor: "user", confirmed: true, reason: "缺陷修复后复验通过" }),
  });
  assert.equal(redone.status, 200);
  assert.equal(redone.body.requirement.state, "done");
  assert.equal(redone.body.requirement.reopened, false);

  const events = await api(server.url, `/api/requirements/${id}/events`);
  const types = events.body.events.map((event) => event.type);
  assert.equal(types.includes("feedback.added"), true);
  assert.equal(types.includes("feedback.confirmed"), true);
  assert.equal(types.includes("requirement.reopened"), true);
  assert.equal(events.body.events.filter((event) => event.type === "requirement.transitioned" && event.data.to === "done").length, 2);
});

test("缺陷反馈可显式退回 clarified 或 planned，非 done 需求拒绝重开", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const created = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "未完成需求", problem: "还在 inbox" }),
  });
  const inboxFeedback = await api(server.url, `/api/requirements/${created.body.requirement.id}/feedback`, {
    method: "POST",
    body: JSON.stringify({ body: "误点缺陷", expectedRevision: created.body.requirement.revision, actor: "user" }),
  });
  const invalidReopen = await api(server.url, `/api/requirements/${created.body.requirement.id}/feedback/${inboxFeedback.body.feedback.id}/confirm`, {
    method: "POST",
    body: JSON.stringify({
      classification: "defect",
      reason: "尝试非法重开",
      expectedRevision: inboxFeedback.body.requirement.revision,
      actor: "user",
      confirmed: true,
    }),
  });
  assert.equal(invalidReopen.status, 409);
  assert.equal(invalidReopen.body.error.code, "INVALID_REOPEN");

  const { id, revision } = await createDoneRequirement(server.url);
  const added = await api(server.url, `/api/requirements/${id}/feedback`, {
    method: "POST",
    body: JSON.stringify({ body: "需要重新澄清交互边界", expectedRevision: revision, actor: "user" }),
  });
  const reopened = await api(server.url, `/api/requirements/${id}/feedback/${added.body.feedback.id}/confirm`, {
    method: "POST",
    body: JSON.stringify({
      classification: "defect",
      targetState: "clarified",
      reason: "需要重新澄清边界",
      expectedRevision: added.body.requirement.revision,
      actor: "user",
      confirmed: true,
    }),
  });
  assert.equal(reopened.status, 200);
  assert.equal(reopened.body.requirement.state, "clarified");
  assert.equal(reopened.body.requirement.reopened, true);
});

test("新范围反馈创建独立关联 inbox 需求，原需求保持 done 且保留关联关系", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const { id, revision } = await createDoneRequirement(server.url);

  const added = await api(server.url, `/api/requirements/${id}/feedback`, {
    method: "POST",
    body: JSON.stringify({
      body: "希望能导出反馈报表为 CSV",
      suggestedClassification: "new-scope",
      expectedRevision: revision,
      actor: "agent",
    }),
  });
  assert.equal(added.status, 201);

  const confirmed = await api(server.url, `/api/requirements/${id}/feedback/${added.body.feedback.id}/confirm`, {
    method: "POST",
    body: JSON.stringify({
      classification: "new-scope",
      title: "支持导出反馈 CSV 报表",
      reason: "属于二期新范围",
      expectedRevision: added.body.requirement.revision,
      actor: "user",
      confirmed: true,
    }),
  });
  assert.equal(confirmed.status, 201);
  assert.equal(confirmed.body.requirement.state, "done");
  assert.equal(confirmed.body.requirement.reopened, false);
  assert.equal(confirmed.body.createdRequirement.state, "inbox");
  assert.equal(confirmed.body.createdRequirement.title, "支持导出反馈 CSV 报表");
  assert.notEqual(confirmed.body.createdRequirement.id, id);
  assert.equal(confirmed.body.feedback.relatedRequirementId, confirmed.body.createdRequirement.id);
  assert.equal(confirmed.body.requirement.relatedRequirements.some((item) => item.id === confirmed.body.createdRequirement.id), true);
  assert.equal(confirmed.body.createdRequirement.relatedRequirements.some((item) => item.id === id), true);
});

test("CLI 支持添加与确认反馈，未经用户确认拒绝重开或创建关联需求", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const { id, revision } = await createDoneRequirement(server.url);
  const run = async (args) => JSON.parse((await execFileAsync(process.execPath, [cliPath, ...args], { cwd })).stdout);

  const added = await run(["feedback", "add", id, "--body", "CLI 反馈：需要补充导出", "--suggest", "new-scope", "--revision", String(revision), "--actor", "agent"]);
  assert.equal(added.feedback.classification, "unclassified");
  assert.equal(added.feedback.suggestedClassification, "new-scope");

  await assert.rejects(run(["feedback", "confirm", id, added.feedback.id, "--classification", "new-scope", "--revision", String(added.requirement.revision), "--actor", "agent", "--confirm"]));
  await assert.rejects(run(["feedback", "confirm", id, added.feedback.id, "--classification", "new-scope", "--revision", String(added.requirement.revision), "--actor", "user"]));

  const confirmed = await run(["feedback", "confirm", id, added.feedback.id, "--classification", "new-scope", "--title", "CLI 关联需求", "--reason", "确认拆分", "--revision", String(added.requirement.revision), "--actor", "user", "--confirm"]);
  assert.equal(confirmed.createdRequirement.state, "inbox");
  assert.equal(confirmed.createdRequirement.title, "CLI 关联需求");

  const discussed = await run(["feedback", "add", id, "--body", "CLI 普通讨论", "--revision", String(confirmed.requirement.revision), "--actor", "user"]);
  const confirmedDiscussion = await run(["feedback", "confirm", id, discussed.feedback.id, "--classification", "discussion", "--revision", String(discussed.requirement.revision), "--actor", "user", "--confirm"]);
  assert.equal(confirmedDiscussion.requirement.state, "done");

  const defect = await run(["feedback", "add", id, "--body", "CLI 缺陷重开", "--revision", String(confirmedDiscussion.requirement.revision), "--actor", "user"]);
  const reopened = await run(["feedback", "confirm", id, defect.feedback.id, "--classification", "defect", "--target", "planned", "--reason", "CLI 重开到 planned", "--revision", String(defect.requirement.revision), "--actor", "user", "--confirm"]);
  assert.equal(reopened.requirement.state, "planned");
  assert.equal(reopened.requirement.reopened, true);

  const secondDefect = await run(["feedback", "add", id, "--body", "非 done 非法重开", "--revision", String(reopened.requirement.revision), "--actor", "user"]);
  await assert.rejects(run(["feedback", "confirm", id, secondDefect.feedback.id, "--classification", "defect", "--reason", "不应允许", "--revision", String(secondDefect.requirement.revision), "--actor", "user", "--confirm"]));
});

test("诊断能检测 reopened 与 done 并存以及损坏的关联需求链接", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const { id } = await createDoneRequirement(server.url);
  const filePath = join(cwd, ".requirements", "requirements", `${id}.md`);
  const source = await readFile(filePath, "utf8");
  const broken = source
    .replace("reopened: false", "reopened: true")
    .replace("relatedRequirements: []", 'relatedRequirements: [{"id":"REQ-9999","relation":"follow-up"}]');
  await writeFile(filePath, broken, "utf8");

  const diag = await api(server.url, "/api/diagnostics");
  const codes = diag.body.diagnostics.map((item) => item.code);
  assert.equal(codes.includes("INVALID_REOPENED_DONE"), true);
  assert.equal(codes.includes("BROKEN_LINK"), true);
});

