import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { promisify } from "node:util";
import { api, cliPath, makeTempRepo, startServer } from "./helpers.mjs";

const execFileAsync = promisify(execFile);

export const readyFields = {
  acceptanceCriteria: ["发布前所有检查都有结果"],
  nonGoals: ["首版不支持多人协作"],
  taskDrafts: ["建立证据关联", "补充失败路径测试"],
  dependencies: ["项目已初始化 Git 仓库"],
  risks: ["误把 Agent 自述当成验证"],
};

function transition(url, id, to, expectedRevision, input = {}) {
  return api(url, `/api/requirements/${id}/transitions`, {
    method: "POST",
    body: JSON.stringify({ to, expectedRevision, ...input }),
  });
}

test("澄清与计划字段经公开 API 保存，并在重启和 CLI 中保持一致", async (t) => {
  const cwd = await makeTempRepo(t);
  let server = await startServer(t, cwd);
  const created = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "结构化澄清", problem: "执行前需要固定验收边界。" }),
  });
  const id = created.body.requirement.id;

  const updated = await api(server.url, `/api/requirements/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ ...readyFields, expectedRevision: 1, actor: "agent", reason: "预填澄清字段" }),
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.requirement.revision, 2);
  for (const [field, value] of Object.entries(readyFields)) {
    assert.deepEqual(updated.body.requirement[field], value, field);
  }

  await server.stop();
  server = await startServer(t, cwd);
  const shown = await api(server.url, `/api/requirements/${id}`);
  for (const [field, value] of Object.entries(readyFields)) {
    assert.deepEqual(shown.body.requirement[field], value, field);
  }
  const cliShow = await execFileAsync(process.execPath, [cliPath, "show", id], { cwd });
  assert.deepEqual(JSON.parse(cliShow.stdout).acceptanceCriteria, readyFields.acceptanceCriteria);
  assert.deepEqual(JSON.parse(cliShow.stdout).taskDrafts, readyFields.taskDrafts);
});

test("Agent 推进低风险状态，只有用户明确确认才能进入 ready", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const created = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "批准澄清结果", problem: "需要保留人工关键门。" }),
  });
  const id = created.body.requirement.id;
  await api(server.url, `/api/requirements/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ ...readyFields, expectedRevision: 1 }),
  });

  const triaged = await transition(server.url, id, "triaged", 2, { actor: "agent", reason: "确认需求有效" });
  assert.equal(triaged.status, 200);
  assert.equal(triaged.body.requirement.state, "triaged");
  assert.equal(triaged.body.requirement.revision, 3);
  const clarified = await transition(server.url, id, "clarified", 3, { actor: "agent", reason: "问题已澄清" });
  assert.equal(clarified.body.requirement.state, "clarified");
  const planned = await transition(server.url, id, "planned", 4, { actor: "agent", reason: "任务草案完整" });
  assert.equal(planned.body.requirement.state, "planned");
  assert.equal(planned.body.requirement.revision, 5);

  const agentReady = await transition(server.url, id, "ready", 5, { actor: "agent", confirmed: true });
  assert.equal(agentReady.status, 403);
  assert.equal(agentReady.body.error.code, "APPROVAL_REQUIRED");
  const unconfirmed = await transition(server.url, id, "ready", 5, { actor: "user", confirmed: false });
  assert.equal(unconfirmed.status, 403);

  const ready = await transition(server.url, id, "ready", 5, { actor: "user", confirmed: true, reason: "字段完整，可以执行" });
  assert.equal(ready.status, 200);
  assert.equal(ready.body.requirement.state, "ready");
  assert.equal(ready.body.requirement.revision, 6);

  const events = await api(server.url, `/api/requirements/${id}/events`);
  assert.deepEqual(events.body.events.map((event) => event.type), [
    "requirement.created",
    "requirement.updated",
    "requirement.transitioned",
    "requirement.transitioned",
    "requirement.transitioned",
    "requirement.transitioned",
  ]);
  assert.equal(events.body.events.at(-1).actor, "user");
  assert.equal(events.body.events.at(-1).reason, "字段完整，可以执行");
  assert.equal(events.body.events.at(-1).data.to, "ready");
});

test("跳级、缺失 ready 字段、无原因回退和过期迁移均被公开拒绝", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const created = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "未完整澄清", problem: "只有问题陈述，没有其他 ready 字段。" }),
  });
  const id = created.body.requirement.id;

  const skipped = await transition(server.url, id, "planned", 1, { actor: "agent" });
  assert.equal(skipped.status, 409);
  assert.equal(skipped.body.error.code, "INVALID_TRANSITION");
  assert.equal((await transition(server.url, id, "triaged", 1, { actor: "agent" })).status, 200);
  assert.equal((await transition(server.url, id, "clarified", 2, { actor: "agent" })).status, 200);
  assert.equal((await transition(server.url, id, "planned", 3, { actor: "agent" })).status, 200);

  const incomplete = await transition(server.url, id, "ready", 4, { actor: "user", confirmed: true });
  assert.equal(incomplete.status, 422);
  assert.equal(incomplete.body.error.code, "MISSING_READY_FIELDS");
  assert.deepEqual(incomplete.body.error.missing.sort(), ["acceptanceCriteria", "dependencies", "nonGoals", "risks", "taskDrafts"].sort());

  const backwardWithoutReason = await transition(server.url, id, "clarified", 4, { actor: "agent" });
  assert.equal(backwardWithoutReason.status, 400);
  assert.equal(backwardWithoutReason.body.error.code, "REASON_REQUIRED");
  const stale = await transition(server.url, id, "clarified", 3, { actor: "agent", reason: "过期修订" });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error.code, "REVISION_CONFLICT");
  const backward = await transition(server.url, id, "clarified", 4, { actor: "agent", reason: "补充任务草案" });
  assert.equal(backward.status, 200);
  assert.equal(backward.body.requirement.state, "clarified");
  assert.equal(backward.body.requirement.revision, 5);
});

test("用户归档需求后退出活动队列，历史与显式查询仍保留", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const first = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "不再执行", problem: "该需求已被更高优先级工作替代。" }),
  });
  const second = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "仍在执行", problem: "这条需求保留在活动队列。" }),
  });
  const id = first.body.requirement.id;

  const agentArchive = await api(server.url, `/api/requirements/${id}/archive`, {
    method: "POST",
    body: JSON.stringify({ expectedRevision: 1, actor: "agent" }),
  });
  assert.equal(agentArchive.status, 403);
  const archived = await api(server.url, `/api/requirements/${id}/archive`, {
    method: "POST",
    body: JSON.stringify({ expectedRevision: 1, actor: "user", reason: "确认不再执行" }),
  });
  assert.equal(archived.status, 200);
  assert.equal(archived.body.requirement.state, "archived");
  assert.equal(archived.body.requirement.revision, 2);

  const active = await api(server.url, "/api/requirements");
  assert.deepEqual(active.body.requirements.map((item) => item.id), [second.body.requirement.id]);
  const all = await api(server.url, "/api/requirements?includeArchived=true");
  assert.deepEqual(all.body.requirements.map((item) => item.id), [id, second.body.requirement.id]);
  const shown = await api(server.url, `/api/requirements/${id}`);
  assert.equal(shown.body.requirement.state, "archived");
  const events = await api(server.url, `/api/requirements/${id}/events`);
  assert.deepEqual(events.body.events.map((event) => event.type), ["requirement.created", "requirement.archived"]);
  assert.equal(events.body.events[1].reason, "确认不再执行");

  const repeated = await api(server.url, `/api/requirements/${id}/archive`, {
    method: "POST",
    body: JSON.stringify({ expectedRevision: 2, actor: "user" }),
  });
  assert.equal(repeated.status, 409);
});

test("CLI 与 Skill 使用同一规则完成字段预填、ready 和归档", async (t) => {
  const cwd = await makeTempRepo(t);
  const run = (args) => execFileAsync(process.execPath, [cliPath, ...args], { cwd });
  const created = await run(["create", "--title", "CLI 生命周期", "--problem", "所有入口必须共享人工关键门。"]);
  const id = JSON.parse(created.stdout).id;

  const updated = await run([
    "update", id,
    "--acceptance-criteria", "所有生命周期测试通过",
    "--non-goal", "不实现多人权限",
    "--task", "实现状态迁移",
    "--task", "验证人工确认",
    "--dependency", "本地 Git 仓库",
    "--risk", "跳过人工确认",
    "--revision", "1",
    "--actor", "agent",
    "--reason", "Skill 预填完整字段",
  ]);
  assert.equal(JSON.parse(updated.stdout).revision, 2);
  assert.deepEqual(JSON.parse(updated.stdout).taskDrafts, ["实现状态迁移", "验证人工确认"]);

  assert.equal(JSON.parse((await run(["transition", id, "triaged", "--revision", "2", "--actor", "agent"])).stdout).state, "triaged");
  assert.equal(JSON.parse((await run(["transition", id, "clarified", "--revision", "3", "--actor", "agent"])).stdout).state, "clarified");
  assert.equal(JSON.parse((await run(["transition", id, "planned", "--revision", "4", "--actor", "agent"])).stdout).state, "planned");
  const ready = await run(["transition", id, "ready", "--revision", "5", "--actor", "user", "--confirm", "--reason", "用户确认执行"]);
  assert.equal(JSON.parse(ready.stdout).state, "ready");
  assert.equal(JSON.parse(ready.stdout).revision, 6);

  const archived = await run(["archive", id, "--revision", "6", "--actor", "user", "--reason", "演示后归档"]);
  assert.equal(JSON.parse(archived.stdout).state, "archived");
  assert.deepEqual(JSON.parse((await run(["list"])).stdout), []);
  const all = JSON.parse((await run(["list", "--all"])).stdout);
  assert.equal(all[0].state, "archived");
  assert.equal(all[0].revision, 7);
});
