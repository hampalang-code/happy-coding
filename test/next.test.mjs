import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { promisify } from "node:util";
import { api, cliPath, makeTempRepo, startServer } from "./helpers.mjs";
import { readyFields } from "./task-helpers.mjs";

const execFileAsync = promisify(execFile);

test("next 按人工门、阻塞和 stale 排序，搜索筛选与 CLI 使用同一结果", async (t) => {
  const cwd = await makeTempRepo(t);
  const env = { NEXT_STALE_MS: "0" };
  const server = await startServer(t, cwd, env);
  const create = async (title, problem) => (await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title, problem }),
  })).body.requirement;

  const approval = await create("待人工批准", "这个需求需要先通过人工关键门。");
  await api(server.url, `/api/requirements/${approval.id}`, {
    method: "PATCH",
    body: JSON.stringify({ ...readyFields, expectedRevision: 1, labels: ["release"] }),
  });
  for (const [index, to] of ["triaged", "clarified", "planned"].entries()) {
    await api(server.url, `/api/requirements/${approval.id}/transitions`, {
      method: "POST",
      body: JSON.stringify({ to, expectedRevision: index + 2, actor: "agent" }),
    });
  }
  const blocked = await create("阻塞的发布", "上游接口尚未恢复。");
  await api(server.url, `/api/requirements/${blocked.id}`, {
    method: "PATCH",
    body: JSON.stringify({ expectedRevision: 1, labels: ["release"] }),
  });
  await api(server.url, `/api/requirements/${blocked.id}/block`, {
    method: "POST",
    body: JSON.stringify({ blocked: true, expectedRevision: 2, actor: "agent", reason: "上游未恢复" }),
  });
  const stale = await create("长期未更新", "需要重新检查这条需求。");

  const next = await api(server.url, "/api/next");
  assert.equal(next.status, 200);
  assert.deepEqual(next.body.items.map((item) => [item.requirementId, item.kind]), [
    [approval.id, "approval"],
    [blocked.id, "blocked"],
    [stale.id, "stale"],
  ]);
  assert.match(next.body.items[0].reason, /ready/);
  assert.match(next.body.items[1].reason, /上游未恢复/);
  assert.equal(next.body.rules.staleMs, 0);

  assert.deepEqual((await api(server.url, "/api/requirements?followUp=approval")).body.requirements.map((item) => item.id), [approval.id]);
  assert.deepEqual((await api(server.url, "/api/requirements?blocked=true")).body.requirements.map((item) => item.id), [blocked.id]);
  assert.deepEqual((await api(server.url, "/api/requirements?label=release")).body.requirements.map((item) => item.id), [approval.id, blocked.id]);
  assert.deepEqual((await api(server.url, "/api/requirements?state=planned")).body.requirements.map((item) => item.id), [approval.id]);
  assert.deepEqual((await api(server.url, "/api/requirements?q=长期")).body.requirements.map((item) => item.id), [stale.id]);
  assert.equal((await api(server.url, "/api/requirements?followUp=stale")).body.requirements.length, 3);

  const before = await execFileAsync("git", ["status", "--porcelain"], { cwd });
  const cliNext = await execFileAsync(process.execPath, [cliPath, "next"], { cwd, env });
  assert.deepEqual(JSON.parse(cliNext.stdout).map((item) => item.requirementId), [approval.id, blocked.id, stale.id]);
  const after = await execFileAsync("git", ["status", "--porcelain"], { cwd });
  assert.equal(after.stdout, before.stdout);
});
