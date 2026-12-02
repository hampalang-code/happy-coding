import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { api, cliPath, makeTempRepo, startServer } from "./helpers.mjs";
import { test } from "node:test";
import { createReadyRequirement } from "./task-helpers.mjs";

const execFileAsync = promisify(execFile);

test("任务从草案分配并推进到 in-progress，四态与独立阻塞均记录事件", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const { id, revision } = await createReadyRequirement(server.url);

  const materialized = await api(server.url, `/api/requirements/${id}/tasks/materialize`, {
    method: "POST",
    body: JSON.stringify({ expectedRevision: revision, actor: "agent", assignee: "agent" }),
  });
  assert.equal(materialized.status, 201, JSON.stringify(materialized.body));
  assert.equal(materialized.body.requirement.revision, revision + 1);
  assert.deepEqual(materialized.body.requirement.tasks.map((task) => [task.id, task.state, task.assignee]), [
    ["T-001", "todo", "agent"],
    ["T-002", "todo", "agent"],
  ]);

  const assigned = await api(server.url, `/api/requirements/${id}/transitions`, {
    method: "POST",
    body: JSON.stringify({ to: "assigned", expectedRevision: revision + 1, actor: "agent", reason: "任务已分配" }),
  });
  assert.equal(assigned.status, 200);
  assert.equal(assigned.body.requirement.state, "assigned");

  const doing = await api(server.url, `/api/requirements/${id}/tasks/T-001`, {
    method: "PATCH",
    body: JSON.stringify({ state: "doing", expectedRevision: revision + 2, actor: "agent", reason: "开始第一项任务" }),
  });
  assert.equal(doing.status, 200);
  assert.equal(doing.body.requirement.tasks[0].state, "doing");
  const inProgress = await api(server.url, `/api/requirements/${id}/transitions`, {
    method: "POST",
    body: JSON.stringify({ to: "in-progress", expectedRevision: revision + 3, actor: "agent", reason: "执行已开始" }),
  });
  assert.equal(inProgress.status, 200);
  assert.equal(inProgress.body.requirement.state, "in-progress");

  const done = await api(server.url, `/api/requirements/${id}/tasks/T-001`, {
    method: "PATCH",
    body: JSON.stringify({ state: "done", expectedRevision: revision + 4, actor: "agent" }),
  });
  assert.equal(done.body.requirement.state, "in-progress");
  assert.equal(done.body.requirement.revision, revision + 5);
  const blockedTask = await api(server.url, `/api/requirements/${id}/tasks/T-002`, {
    method: "PATCH",
    body: JSON.stringify({ state: "blocked", expectedRevision: revision + 5, actor: "agent", reason: "等待上游" }),
  });
  assert.equal(blockedTask.body.requirement.tasks[1].state, "blocked");

  const blocked = await api(server.url, `/api/requirements/${id}/block`, {
    method: "POST",
    body: JSON.stringify({ blocked: true, expectedRevision: revision + 6, actor: "agent", reason: "上游接口未就绪" }),
  });
  assert.equal(blocked.status, 200);
  assert.equal(blocked.body.requirement.blocked, true);
  assert.equal(blocked.body.requirement.blockedReason, "上游接口未就绪");
  assert.equal(blocked.body.requirement.state, "in-progress");
  const unblocked = await api(server.url, `/api/requirements/${id}/block`, {
    method: "POST",
    body: JSON.stringify({ blocked: false, expectedRevision: revision + 7, actor: "agent", reason: "上游已恢复" }),
  });
  assert.equal(unblocked.body.requirement.blocked, false);

  const events = await api(server.url, `/api/requirements/${id}/events`);
  for (const type of ["tasks.materialized", "task.updated", "requirement.blocked", "requirement.unblocked"]) {
    assert.ok(events.body.events.some((event) => event.type === type), type);
  }
  assert.equal(events.body.events.at(-1).reason, "上游已恢复");
});

test("CLI 完成任务分配、执行、阻塞解除和 next 查询", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const { id, revision } = await createReadyRequirement(server.url);
  const run = (args) => execFileAsync(process.execPath, [cliPath, ...args], { cwd });

  const materialized = await run(["materialize", id, "--revision", String(revision), "--assignee", "agent"]);
  assert.equal(JSON.parse(materialized.stdout).requirement.revision, revision + 1);
  await run(["transition", id, "assigned", "--revision", String(revision + 1), "--actor", "agent"]);
  const doing = await run(["task", "update", id, "T-001", "--state", "doing", "--revision", String(revision + 2), "--actor", "agent"]);
  assert.equal(JSON.parse(doing.stdout).tasks[0].state, "doing");
  await run(["transition", id, "in-progress", "--revision", String(revision + 3), "--actor", "agent"]);
  const blocked = await run(["block", id, "--blocked", "true", "--revision", String(revision + 4), "--actor", "agent", "--reason", "等待外部恢复"]);
  assert.equal(JSON.parse(blocked.stdout).blocked, true);
  const next = await run(["next"]);
  assert.equal(JSON.parse(next.stdout)[0].requirementId, id);
  assert.equal(JSON.parse(next.stdout)[0].kind, "blocked");
  const unblocked = await run(["block", id, "--blocked", "false", "--revision", String(revision + 5), "--actor", "agent", "--reason", "外部已恢复"]);
  assert.equal(JSON.parse(unblocked.stdout).blocked, false);
});

test("未分配任务与未开始任务不能绕过执行前置条件", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const { id, revision } = await createReadyRequirement(server.url);
  const added = await api(server.url, `/api/requirements/${id}/tasks`, {
    method: "POST",
    body: JSON.stringify({ title: "未分配任务", assignee: "", expectedRevision: revision, actor: "agent" }),
  });
  assert.equal(added.status, 201);
  assert.equal(added.body.requirement.tasks[0].state, "todo");
  assert.equal(added.body.requirement.tasks[0].assignee, "");

  const unassigned = await api(server.url, `/api/requirements/${id}/transitions`, {
    method: "POST",
    body: JSON.stringify({ to: "assigned", expectedRevision: revision + 1, actor: "agent" }),
  });
  assert.equal(unassigned.status, 422);
  assert.equal(unassigned.body.error.code, "TASKS_UNASSIGNED");
  await api(server.url, `/api/requirements/${id}/tasks/T-001`, {
    method: "PATCH",
    body: JSON.stringify({ assignee: "agent", expectedRevision: revision + 1, actor: "agent" }),
  });
  assert.equal((await api(server.url, `/api/requirements/${id}/transitions`, {
    method: "POST",
    body: JSON.stringify({ to: "assigned", expectedRevision: revision + 2, actor: "agent" }),
  })).status, 200);
  const notDoing = await api(server.url, `/api/requirements/${id}/transitions`, {
    method: "POST",
    body: JSON.stringify({ to: "in-progress", expectedRevision: revision + 3, actor: "agent" }),
  });
  assert.equal(notDoing.status, 409);
  assert.equal(notDoing.body.error.code, "NO_DOING_TASK");
});
