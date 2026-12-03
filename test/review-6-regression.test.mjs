import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { api, cliPath, makeTempRepo, startServer } from "./helpers.mjs";
import { createReviewRequirement } from "./task-helpers.mjs";

const execFileAsync = promisify(execFile);

test("空验收标准与缺省 done 原因都不能绕过人工完成门", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  let { id, revision } = await createReviewRequirement(server.url);
  await api(server.url, `/api/requirements/${id}/tasks/T-002`, {
    method: "PATCH",
    body: JSON.stringify({ state: "done", expectedRevision: revision++, actor: "agent" }),
  });
  await api(server.url, `/api/requirements/${id}/transitions`, {
    method: "POST",
    body: JSON.stringify({ to: "verifying", expectedRevision: revision++, actor: "agent" }),
  });
  const noReason = await api(server.url, `/api/requirements/${id}/transitions`, {
    method: "POST",
    body: JSON.stringify({ to: "done", expectedRevision: revision, actor: "user", confirmed: true }),
  });
  assert.equal(noReason.status, 400);
  assert.equal(noReason.body.error.code, "REASON_REQUIRED");

  await api(server.url, `/api/requirements/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ acceptanceCriteria: [], expectedRevision: revision++ }),
  });
  const empty = await api(server.url, `/api/requirements/${id}/transitions`, {
    method: "POST",
    body: JSON.stringify({ to: "done", expectedRevision: revision, actor: "user", confirmed: true, reason: "尝试完成" }),
  });
  assert.equal(empty.status, 422);
  assert.equal(empty.body.error.code, "MISSING_ACCEPTANCE_EVIDENCE");
});

test("截断输出与启动失败都是异常证据，不能进入 done", async (t) => {
  for (const scenario of ["partial", "spawn"]) {
    const cwd = await makeTempRepo(t);
    const server = await startServer(t, cwd);
    let { id, revision } = await createReviewRequirement(server.url);
    const command = scenario === "partial" ? process.execPath : join(cwd, "missing", "node.exe");
    const args = scenario === "partial" ? ["--eval", "console.log('x'.repeat(1000001))"] : [];
    const tested = await api(server.url, `/api/requirements/${id}/tests`, {
      method: "POST",
      body: JSON.stringify({ command, args, criteria: ["AC-001"], expectedRevision: revision, actor: "agent" }),
    });
    assert.equal(tested.status, 201);
    assert.equal(tested.body.evidence.result, "error");
    assert.equal(tested.body.evidence.partial, scenario === "partial");
    assert.equal(tested.body.evidence.partial === true || Boolean(tested.body.evidence.error), true);
    assert.equal(tested.body.evidence.partial === true || Boolean(tested.body.evidence.error), true);
    assert.doesNotMatch(JSON.stringify(tested.body.evidence), /Admin/);
    const afterTestRevision = tested.body.requirement.revision;
    await api(server.url, `/api/requirements/${id}/tasks/T-002`, {
      method: "PATCH",
      body: JSON.stringify({ state: "done", expectedRevision: afterTestRevision, actor: "agent" }),
    });
    const afterTasksRevision = afterTestRevision + 1;
    await api(server.url, `/api/requirements/${id}/transitions`, {
      method: "POST",
      body: JSON.stringify({ to: "verifying", expectedRevision: afterTasksRevision, actor: "agent" }),
    });
    const done = await api(server.url, `/api/requirements/${id}/transitions`, {
      method: "POST",
      body: JSON.stringify({ to: "done", expectedRevision: afterTasksRevision + 1, actor: "user", confirmed: true, reason: "异常不能完成" }),
    });
    assert.equal(done.status, 422);
    assert.equal(done.body.error.code, "VERIFICATION_FAILED");
  }
});

test("CLI 无确认不能进入 done，阻塞需求也不能完成", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const { id, revision } = await createReviewRequirement(server.url);
  const run = (args) => execFileAsync(process.execPath, [cliPath, ...args], { cwd });
  await run(["block", id, "--blocked", "true", "--revision", String(revision), "--actor", "agent", "--reason", "完成前仍阻塞"]);
  await assert.rejects(run(["transition", id, "done", "--revision", String(revision + 1), "--actor", "user", "--reason", "没有确认"]));
  await assert.rejects(run(["transition", id, "done", "--revision", String(revision + 1), "--actor", "user", "--confirm", "--reason", "仍有阻塞"]));
});
