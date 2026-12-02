import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { promisify } from "node:util";
import { api, cliPath, makeTempRepo, startServer } from "./helpers.mjs";

const execFileAsync = promisify(execFile);

test("用户创建需求后可在服务重启前后通过 API 和 CLI 读取", async (t) => {
  const cwd = await makeTempRepo(t);
  let server = await startServer(t, cwd);

  const created = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({
      title: "梳理发布流程",
      problem: "发布步骤只存在于聊天记录，无法确认当前进展。",
    }),
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.requirement.state, "inbox");
  assert.equal(created.body.requirement.revision, 1);
  assert.match(created.body.requirement.id, /^REQ-\d{4}$/);

  const id = created.body.requirement.id;
  await server.stop();
  server = await startServer(t, cwd);

  const listed = await api(server.url, "/api/requirements");
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.body.requirements.map((item) => item.id), [id]);

  const shown = await api(server.url, `/api/requirements/${id}`);
  assert.equal(shown.status, 200);
  assert.equal(shown.body.requirement.title, "梳理发布流程");
  assert.equal(shown.body.requirement.problem, "发布步骤只存在于聊天记录，无法确认当前进展。");

  const { stdout } = await execFileAsync(process.execPath, [cliPath, "show", id], { cwd });
  const cliRequirement = JSON.parse(stdout);
  assert.equal(cliRequirement.id, id);
  assert.equal(cliRequirement.state, "inbox");
});

test("编辑需求会递增修订号并记录事件，过期写入不能覆盖新版本", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const created = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "初始标题", problem: "初始问题" }),
  });
  const id = created.body.requirement.id;

  const updated = await api(server.url, `/api/requirements/${id}`, {
    method: "PATCH",
    body: JSON.stringify({
      title: "更新后的标题",
      problem: "更新后的问题",
      expectedRevision: 1,
      actor: "agent",
      reason: "澄清问题边界",
    }),
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.requirement.revision, 2);
  assert.equal(updated.body.requirement.title, "更新后的标题");
  assert.equal(updated.body.requirement.problem, "更新后的问题");
  assert.equal(updated.body.requirement.state, "inbox");

  const stale = await api(server.url, `/api/requirements/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ title: "不应覆盖", expectedRevision: 1 }),
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error.code, "REVISION_CONFLICT");
  assert.equal(stale.body.error.requirement.revision, 2);

  const events = await api(server.url, `/api/requirements/${id}/events`);
  assert.equal(events.status, 200);
  assert.deepEqual(events.body.events.map((event) => event.type), ["requirement.created", "requirement.updated"]);
  assert.equal(events.body.events[1].actor, "agent");
  assert.equal(events.body.events[1].reason, "澄清问题边界");

  const shown = await api(server.url, `/api/requirements/${id}`);
  assert.equal(shown.body.requirement.title, "更新后的标题");
  assert.equal(shown.body.requirement.revision, 2);
});

test("公开 API 校验输入，健康检查和读取不会改变工作区", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const created = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "只读检查", problem: "读取不能产生副作用。", state: "done" }),
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.requirement.state, "inbox");
  const id = created.body.requirement.id;
  const before = await execFileAsync("git", ["status", "--porcelain"], { cwd });

  assert.equal((await api(server.url, "/api/health")).status, 200);
  assert.equal((await api(server.url, "/api/requirements")).body.requirements[0].revision, 1);
  assert.equal((await api(server.url, `/api/requirements/${id}`)).status, 200);
  assert.equal((await api(server.url, `/api/requirements/${id}/events`)).status, 200);
  const after = await execFileAsync("git", ["status", "--porcelain"], { cwd });
  assert.equal(after.stdout, before.stdout);

  const missingTitle = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ problem: "缺少标题" }),
  });
  assert.equal(missingTitle.status, 400);
  assert.equal(missingTitle.body.error.code, "VALIDATION_ERROR");

  const nullBody = await api(server.url, "/api/requirements", { method: "POST", body: "null" });
  assert.equal(nullBody.status, 400);
  assert.equal(nullBody.body.error.code, "INVALID_JSON");

  const invalidJson = await api(server.url, "/api/requirements", { method: "POST", body: "{" });
  assert.equal(invalidJson.status, 400);
  assert.equal((await api(server.url, "/api/requirements/REQ-9999")).status, 404);
});

test("并发创建经串行写入分配不重复的稳定 ID", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const creations = await Promise.all(Array.from({ length: 12 }, (_, index) => api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: `并发需求 ${index + 1}`, problem: "验证并发写入不会复用 ID。" }),
  })));
  assert.deepEqual(creations.map((result) => result.status), Array(12).fill(201), JSON.stringify(creations.map((result) => result.body)));
  const ids = creations.map((result) => result.body.requirement.id);
  assert.equal(new Set(ids).size, 12);
  assert.deepEqual(ids.sort(), Array.from({ length: 12 }, (_, index) => `REQ-${String(index + 1).padStart(4, "0")}`));

  const listed = await api(server.url, "/api/requirements");
  assert.equal(listed.body.requirements.length, 12);
  for (const id of ids) {
    const events = await api(server.url, `/api/requirements/${id}/events`);
    assert.equal(events.body.events.length, 1);
    assert.equal(events.body.events[0].type, "requirement.created");
  }
});
