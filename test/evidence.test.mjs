import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { api, cliPath, makeTempRepo, startServer } from "./helpers.mjs";
import { createInProgressRequirement } from "./task-helpers.mjs";

const execFileAsync = promisify(execFile);

test("通过需求 ID 自动关联真实 Git 提交并按 SHA 去重", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const { id, revision } = await createInProgressRequirement(server.url);
  await execFileAsync("git", ["config", "user.name", "Evidence Test"], { cwd });
  await execFileAsync("git", ["config", "user.email", "evidence@example.com"], { cwd });
  await writeFile(join(cwd, "implementation.txt"), "evidence\n", "utf8");
  await execFileAsync("git", ["add", "implementation.txt"], { cwd });
  await execFileAsync("git", ["commit", "-m", `${id} 实现数据关联`], { cwd });
  const { stdout: sha } = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd });

  const added = await api(server.url, `/api/requirements/${id}/evidence/git`, {
    method: "POST",
    body: JSON.stringify({ expectedRevision: revision, actor: "agent", taskId: "T-001" }),
  });
  assert.equal(added.status, 201, JSON.stringify(added.body));
  const evidence = added.body.evidence;
  assert.equal(evidence.type, "git");
  assert.equal(evidence.id, `git:${sha.trim()}`);
  assert.equal(evidence.sha, sha.trim());
  assert.equal(evidence.title, `${id} 实现数据关联`);
  assert.equal(evidence.taskId, "T-001");
  assert.ok(evidence.committedAt);

  const repeated = await api(server.url, `/api/requirements/${id}/evidence/git`, {
    method: "POST",
    body: JSON.stringify({ expectedRevision: revision, actor: "agent", taskId: "T-001" }),
  });
  assert.equal(repeated.status, 200);
  assert.equal(repeated.body.duplicate, true);
  assert.equal(repeated.body.requirement.revision, added.body.requirement.revision);
  const listed = await api(server.url, `/api/requirements/${id}/evidence`);
  assert.equal(listed.body.evidence.length, 1);
  assert.equal(listed.body.evidence[0].type, "git");
});

test("人工验证与脱敏 Agent 摘要区分来源，并允许进入 review", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const { id, revision } = await createInProgressRequirement(server.url);
  const manual = await api(server.url, `/api/requirements/${id}/evidence/manual`, {
    method: "POST",
    body: JSON.stringify({ note: "浏览器验证通过", url: "https://example.com/check", result: "pass", taskId: "T-001", expectedRevision: revision, actor: "user" }),
  });
  assert.equal(manual.status, 201);
  assert.equal(manual.body.evidence.type, "manual");
  assert.equal(manual.body.evidence.result, "pass");

  const agent = await api(server.url, `/api/requirements/${id}/evidence/agent-summary`, {
    method: "POST",
    body: JSON.stringify({
      goal: "验证发布路径",
      actions: ["执行 C:\\Users\\Admin\\secret.cmd", "使用 gho_secret 调用接口"],
      results: ["关键测试通过"],
      openItems: ["复核剩余日志"],
      taskId: "T-001",
      expectedRevision: revision + 1,
      actor: "agent",
      confirmed: true,
    }),
  });
  assert.equal(agent.status, 201);
  assert.equal(agent.body.evidence.type, "agent-summary");
  assert.doesNotMatch(JSON.stringify(agent.body.evidence), /Admin|gho_secret/);
  assert.match(JSON.stringify(agent.body.evidence), /<redacted>/);

  const listed = await api(server.url, `/api/requirements/${id}/evidence`);
  assert.deepEqual(listed.body.evidence.map((item) => item.type), ["manual", "agent-summary"]);
  await api(server.url, `/api/requirements/${id}/tasks/T-001`, {
    method: "PATCH",
    body: JSON.stringify({ state: "done", expectedRevision: revision + 2, actor: "agent" }),
  });
  const review = await api(server.url, `/api/requirements/${id}/transitions`, {
    method: "POST",
    body: JSON.stringify({ to: "review", expectedRevision: revision + 3, actor: "agent", reason: "证据已齐备" }),
  });
  assert.equal(review.status, 200);
  assert.equal(review.body.requirement.state, "review");
  const events = await api(server.url, `/api/requirements/${id}/events`);
  assert.equal(events.body.events.filter((event) => event.type === "evidence.added").length, 2);
});

test("review 前必须有证据，且不能遗留 doing 任务", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const { id, revision } = await createInProgressRequirement(server.url);
  const missing = await api(server.url, `/api/requirements/${id}/transitions`, {
    method: "POST",
    body: JSON.stringify({ to: "review", expectedRevision: revision, actor: "agent" }),
  });
  assert.equal(missing.status, 422);
  assert.equal(missing.body.error.code, "EVIDENCE_REQUIRED");

  await api(server.url, `/api/requirements/${id}/evidence/manual`, {
    method: "POST",
    body: JSON.stringify({ note: "人工确认实现完成", result: "pass", expectedRevision: revision, actor: "user" }),
  });
  const doing = await api(server.url, `/api/requirements/${id}/transitions`, {
    method: "POST",
    body: JSON.stringify({ to: "review", expectedRevision: revision + 1, actor: "agent" }),
  });
  assert.equal(doing.status, 409);
  assert.equal(doing.body.error.code, "TASKS_STILL_DOING");
});

test("原始 transcript 被拒绝且不会改变需求", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const { id, revision } = await createInProgressRequirement(server.url);
  const rejected = await api(server.url, `/api/requirements/${id}/evidence/agent-summary`, {
    method: "POST",
    body: JSON.stringify({ goal: "尝试传入原始记录", actions: ["调用工具"], results: ["完成"], openItems: [], transcript: "完整对话原文", expectedRevision: revision }),
  });
  assert.equal(rejected.status, 400);
  assert.equal(rejected.body.error.code, "RAW_TRANSCRIPT_REJECTED");
  assert.equal((await api(server.url, `/api/requirements/${id}`)).body.requirement.revision, revision);
});

test("CLI 复用同一证据方法写入 Git、人工和 Agent 摘要", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const { id, revision } = await createInProgressRequirement(server.url);
  await execFileAsync("git", ["config", "user.name", "Evidence Test"], { cwd });
  await execFileAsync("git", ["config", "user.email", "evidence@example.com"], { cwd });
  await writeFile(join(cwd, "implementation.txt"), "evidence\n", "utf8");
  await execFileAsync("git", ["add", "implementation.txt"], { cwd });
  await execFileAsync("git", ["commit", "-m", `${id} 实现数据关联`], { cwd });
  const run = (args) => execFileAsync(process.execPath, [cliPath, ...args], { cwd });

  const git = await run(["evidence", "git", id, "--task", "T-001", "--revision", String(revision)]);
  assert.equal(JSON.parse(git.stdout).evidence.type, "git");
  const manual = await run(["evidence", "manual", id, "--note", "CLI 人工验证通过", "--result", "pass", "--task", "T-001", "--revision", String(revision + 1)]);
  assert.equal(JSON.parse(manual.stdout).evidence.type, "manual");
  const summaryArgs = [
    "evidence", "summary", id,
    "--goal", "验证发布路径",
    "--action", "执行 C:\\Users\\Admin\\secret.cmd",
    "--action", "使用 gho_secret 调用接口",
    "--result", "关键测试通过",
    "--open", "复核剩余日志",
    "--task", "T-001",
    "--revision", String(revision + 2),
  ];
  const preview = await run(summaryArgs);
  assert.equal(JSON.parse(preview.stdout).preview, true);
  const agent = await run([...summaryArgs, "--confirm"]);
  assert.equal(JSON.parse(agent.stdout).evidence.type, "agent-summary");
  assert.doesNotMatch(agent.stdout, /Admin|gho_secret/);
  await run(["task", "update", id, "T-001", "--state", "done", "--revision", String(revision + 3), "--actor", "agent"]);
  const review = await run(["transition", id, "review", "--revision", String(revision + 4), "--actor", "agent", "--reason", "证据已齐备"]);
  assert.equal(JSON.parse(review.stdout).state, "review");
});
