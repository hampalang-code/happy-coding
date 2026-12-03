import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { api, cliPath, makeTempRepo, startServer } from "./helpers.mjs";
import { createReviewRequirement } from "./task-helpers.mjs";

const execFileAsync = promisify(execFile);

test("显式运行通过测试并映射验收标准，用户确认后进入 done", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  let { id, revision } = await createReviewRequirement(server.url);
  await api(server.url, `/api/requirements/${id}/tasks/T-002`, {
    method: "PATCH",
    body: JSON.stringify({ state: "done", expectedRevision: revision, actor: "agent" }),
  });
  revision += 1;
  const fixture = join(cwd, "pass.test.mjs");
  await writeFile(fixture, 'import test from "node:test"; test("pass", () => {});\n', "utf8");

  const tested = await api(server.url, `/api/requirements/${id}/tests`, {
    method: "POST",
    body: JSON.stringify({ command: process.execPath, args: ["--test", fixture], criteria: ["AC-001"], expectedRevision: revision, actor: "agent" }),
  });
  assert.equal(tested.status, 201, JSON.stringify(tested.body));
  const evidence = tested.body.evidence;
  assert.equal(evidence.type, "test");
  assert.equal(evidence.exitCode, 0);
  assert.equal(evidence.result, "pass");
  assert.deepEqual(evidence.criteria, ["AC-001"]);
  assert.ok(evidence.command.endsWith("node.exe"));
  assert.equal(evidence.args[0], "--test");
  assert.ok(evidence.args[1].endsWith("pass.test.mjs"));
  assert.doesNotMatch(JSON.stringify(evidence), /Admin/);
  assert.ok(evidence.startedAt && evidence.finishedAt);
  assert.ok(evidence.logPath.startsWith(".requirements/.cache/test-logs/"));
  await execFileAsync("git", ["check-ignore", "-q", evidence.logPath], { cwd });

  const verifying = await api(server.url, `/api/requirements/${id}/transitions`, {
    method: "POST",
    body: JSON.stringify({ to: "verifying", expectedRevision: revision + 1, actor: "agent" }),
  });
  assert.equal(verifying.status, 200);
  assert.equal(verifying.body.requirement.state, "verifying");
  const agentDone = await api(server.url, `/api/requirements/${id}/transitions`, {
    method: "POST",
    body: JSON.stringify({ to: "done", expectedRevision: revision + 2, actor: "agent", confirmed: true, reason: "验证未通过" }),
  });
  assert.equal(agentDone.status, 403);
  const done = await api(server.url, `/api/requirements/${id}/transitions`, {
    method: "POST",
    body: JSON.stringify({ to: "done", expectedRevision: revision + 2, actor: "user", confirmed: true, reason: "验收标准已有通过测试" }),
  });
  assert.equal(done.status, 200);
  assert.equal(done.body.requirement.state, "done");
  assert.equal(done.body.requirement.revision, revision + 3);

  const events = await api(server.url, `/api/requirements/${id}/events`);
  const doneEvent = events.body.events.at(-1);
  assert.equal(doneEvent.actor, "user");
  assert.equal(doneEvent.reason, "验收标准已有通过测试");
  assert.ok(doneEvent.data.evidenceIds.includes(evidence.id));
  const evidenceAgain = await api(server.url, `/api/requirements/${id}/evidence`);
  assert.equal(evidenceAgain.body.evidence.filter((item) => item.type === "test").length, 1);
});

test("失败测试和超时都不能制造 done", async (t) => {
  for (const mode of ["fail", "timeout"]) {
    const cwd = await makeTempRepo(t);
    const server = await startServer(t, cwd, mode === "timeout" ? { TEST_TIMEOUT_MS: "50" } : {});
    let { id, revision } = await createReviewRequirement(server.url);
    const tested = await api(server.url, `/api/requirements/${id}/tests`, {
      method: "POST",
      body: JSON.stringify({
        command: process.execPath,
        args: ["--eval", mode === "fail" ? "throw new Error('测试失败')" : "setTimeout(() => {}, 1000)"],
        criteria: ["AC-001"],
        expectedRevision: revision,
        actor: "agent",
      }),
    });
    assert.equal(tested.status, 201);
    assert.equal(tested.body.evidence.result, mode === "fail" ? "fail" : "error");
    revision = await completeTasks(server.url, id, revision);
    await api(server.url, `/api/requirements/${id}/transitions`, {
      method: "POST",
      body: JSON.stringify({ to: "verifying", expectedRevision: revision, actor: "agent" }),
    });
    const done = await api(server.url, `/api/requirements/${id}/transitions`, {
      method: "POST",
      body: JSON.stringify({ to: "done", expectedRevision: revision + 1, actor: "user", confirmed: true, reason: "验证未通过" }),
    });
    assert.equal(done.status, 422, JSON.stringify(done.body));
    assert.equal(done.body.error.code, "VERIFICATION_FAILED", JSON.stringify(done.body));
  }
});

test("缺验收证据、过期证据和未完成任务分别被明确拒绝", async (t) => {
  for (const scenario of ["missing", "stale", "incomplete"]) {
    const cwd = await makeTempRepo(t);
    const server = await startServer(t, cwd);
    let { id, revision } = await createReviewRequirement(server.url, scenario === "missing" ? [] : undefined);
    if (scenario !== "incomplete") revision = await completeTasks(server.url, id, revision);
    if (scenario === "stale") {
      await api(server.url, `/api/requirements/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ acceptanceCriteria: ["变更后的验收标准"], expectedRevision: revision }),
      });
      revision += 1;
    }
    await api(server.url, `/api/requirements/${id}/transitions`, {
      method: "POST",
      body: JSON.stringify({ to: "verifying", expectedRevision: revision, actor: "agent" }),
    });
    const done = await api(server.url, `/api/requirements/${id}/transitions`, {
      method: "POST",
      body: JSON.stringify({ to: "done", expectedRevision: revision + 1, actor: "user", confirmed: true, reason: "验证未通过" }),
    });
    assert.equal(done.status, 422, JSON.stringify(done.body));
    assert.equal(done.body.error.code, scenario === "missing" ? "MISSING_ACCEPTANCE_EVIDENCE" : scenario === "stale" ? "STALE_EVIDENCE" : "TASKS_INCOMPLETE");
  }
});

test("CLI 显式运行测试并完成 verifying 与 done", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  let { id, revision } = await createReviewRequirement(server.url);
  revision = await completeTasks(server.url, id, revision);
  const fixture = join(cwd, "cli-pass.test.mjs");
  await writeFile(fixture, 'import test from "node:test"; test("pass", () => {});\n', "utf8");
  const run = (args) => execFileAsync(process.execPath, [cliPath, ...args], { cwd });
  const tested = await run(["test", "run", id, "--command", process.execPath, "--arg", "--test", "--arg", fixture, "--criteria", "AC-001", "--revision", String(revision)]);
  assert.equal(JSON.parse(tested.stdout).evidence.result, "pass");
  await run(["transition", id, "verifying", "--revision", String(revision + 1), "--actor", "agent"]);
  const done = await run(["transition", id, "done", "--revision", String(revision + 2), "--actor", "user", "--confirm", "--reason", "CLI 验收通过"]);
  assert.equal(JSON.parse(done.stdout).state, "done");
  const shown = await run(["show", id]);
  assert.equal(JSON.parse(shown.stdout).evidence.filter((item) => item.type === "test").length, 1);
});

async function completeTasks(url, id) {
  const { requirement } = (await api(url, `/api/requirements/${id}`)).body;
  let currentRevision = requirement.revision;
  for (const task of requirement.tasks.filter((item) => item.state !== "done")) {
    await api(url, `/api/requirements/${id}/tasks/${task.id}`, {
      method: "PATCH",
      body: JSON.stringify({ state: "done", expectedRevision: currentRevision++, actor: "agent" }),
    });
  }
  return currentRevision;
}
