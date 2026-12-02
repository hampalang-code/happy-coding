import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { api, cliPath, makeTempRepo, startServer } from "./helpers.mjs";

const execFileAsync = promisify(execFile);

test("首次通过 CLI 和 API 读取空仓库不会创建事实源或修改工作区", async (t) => {
  const cwd = await makeTempRepo(t);
  const before = await execFileAsync("git", ["status", "--porcelain"], { cwd });
  assert.equal(before.stdout, "");

  const cliList = await execFileAsync(process.execPath, [cliPath, "list"], { cwd });
  assert.deepEqual(JSON.parse(cliList.stdout), []);
  const afterCli = await execFileAsync("git", ["status", "--porcelain"], { cwd });
  assert.equal(afterCli.stdout, "");

  const server = await startServer(t, cwd);
  const apiList = await api(server.url, "/api/requirements");
  assert.equal(apiList.status, 200);
  assert.deepEqual(apiList.body.requirements, []);
  const afterApi = await execFileAsync("git", ["status", "--porcelain"], { cwd });
  assert.equal(afterApi.stdout, "");
});

test("问题陈述中的 Markdown 同名标题在重启和 CLI 读取后仍完整保留", async (t) => {
  const cwd = await makeTempRepo(t);
  let server = await startServer(t, cwd);
  const problem = "第一段：记录当前问题。\n\n## Problem\n\n第二段：这是用户正文中的标题，也必须保留。";
  const created = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "包含 Markdown 标题的问题", problem }),
  });
  assert.equal(created.status, 201);
  const id = created.body.requirement.id;

  await server.stop();
  server = await startServer(t, cwd);
  const shown = await api(server.url, `/api/requirements/${id}`);
  assert.equal(shown.body.requirement.problem, problem);
  const cliShow = await execFileAsync(process.execPath, [cliPath, "show", id], { cwd });
  assert.equal(JSON.parse(cliShow.stdout).problem, problem);
});

test("创建时事件写入失败不会留下没有历史的需求，也不会复用已消耗 ID", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const first = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "已有需求", problem: "已有历史必须保持完整。" }),
  });
  assert.equal(first.status, 201);

  const collision = join(cwd, ".requirements", "events", "REQ-0002.jsonl");
  await mkdir(collision, { recursive: true });
  const failed = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "事件写入失败", problem: "这次创建不能留下半成品。" }),
  });
  assert.equal(failed.status, 500);
  assert.equal((await api(server.url, "/api/requirements/REQ-0002")).status, 404);
  assert.equal((await api(server.url, "/api/requirements/REQ-0001/events")).body.events.length, 1);

  await rm(collision, { recursive: true });
  const recovered = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "恢复后的需求", problem: "恢复后使用新 ID。" }),
  });
  assert.equal(recovered.status, 201);
  assert.equal(recovered.body.requirement.id, "REQ-0003");
});

test("更新时事件写入失败会回滚到旧修订，修复后可用原修订号重试", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const created = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "原始标题", problem: "原始问题陈述。" }),
  });
  const id = created.body.requirement.id;
  const eventsPath = join(cwd, ".requirements", "events", `${id}.jsonl`);
  const originalEvents = await readFile(eventsPath, "utf8");
  await rm(eventsPath);
  await mkdir(eventsPath);

  const failed = await api(server.url, `/api/requirements/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ title: "不应残留的标题", expectedRevision: 1 }),
  });
  assert.equal(failed.status, 500);
  const shown = await api(server.url, `/api/requirements/${id}`);
  assert.equal(shown.body.requirement.title, "原始标题");
  assert.equal(shown.body.requirement.revision, 1);

  await rm(eventsPath, { recursive: true });
  await writeFile(eventsPath, originalEvents, "utf8");
  const recovered = await api(server.url, `/api/requirements/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ title: "修复后的标题", expectedRevision: 1 }),
  });
  assert.equal(recovered.status, 200);
  assert.equal(recovered.body.requirement.revision, 2);
  const events = await api(server.url, `/api/requirements/${id}/events`);
  assert.deepEqual(events.body.events.map((event) => event.type), ["requirement.created", "requirement.updated"]);
});
