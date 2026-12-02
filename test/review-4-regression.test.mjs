import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { api, cliPath, makeTempRepo, startServer } from "./helpers.mjs";

const execFileAsync = promisify(execFile);

test("next 覆盖人工门、阻塞、失败验证、缺证据和 stale，并继承筛选", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd, { NEXT_STALE_MS: "0" });
  const create = async (title) => (await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title, problem: "跟进信号必须真实可观察。" }),
  })).body.requirement;

  const approval = await create("人工门");
  await api(server.url, `/api/requirements/${approval.id}/transitions`, { method: "POST", body: JSON.stringify({ to: "triaged", expectedRevision: 1, actor: "agent" }) });
  await api(server.url, `/api/requirements/${approval.id}/transitions`, { method: "POST", body: JSON.stringify({ to: "clarified", expectedRevision: 2, actor: "agent" }) });
  await api(server.url, `/api/requirements/${approval.id}/transitions`, { method: "POST", body: JSON.stringify({ to: "planned", expectedRevision: 3, actor: "agent" }) });
  const blocked = await create("阻塞");
  await api(server.url, `/api/requirements/${blocked.id}/block`, { method: "POST", body: JSON.stringify({ blocked: true, expectedRevision: 1, actor: "agent", reason: "等待上游" }) });
  const failed = await create("失败验证");
  await api(server.url, `/api/requirements/${failed.id}/verification`, {
    method: "POST",
    body: JSON.stringify({ status: "failed-verification", expectedRevision: 1, actor: "agent", reason: "登录集成测试失败" }),
  });
  const missing = await create("缺少证据");
  await api(server.url, `/api/requirements/${missing.id}/verification`, {
    method: "POST",
    body: JSON.stringify({ status: "missing-evidence", expectedRevision: 1, actor: "agent", reason: "验收标准没有验证记录" }),
  });
  const stale = await create("长期未更新");

  const next = await api(server.url, "/api/next");
  assert.deepEqual(next.body.items.map((item) => [item.requirementId, item.kind]), [
    [approval.id, "approval"],
    [blocked.id, "blocked"],
    [failed.id, "failed-verification"],
    [missing.id, "missing-evidence"],
    [stale.id, "stale"],
  ]);
  assert.match(next.body.items[2].reason, /登录集成测试失败/);
  assert.match(next.body.items[3].reason, /验收标准没有验证记录/);
  assert.deepEqual((await api(server.url, "/api/next?followUp=failed-verification")).body.items.map((item) => item.requirementId), [failed.id]);
  assert.deepEqual((await api(server.url, "/api/next?followUp=missing-evidence")).body.items.map((item) => item.requirementId), [missing.id]);
});

test("CLI 写入后立即使派生缓存失效，next 读取最新阻塞", async (t) => {
  const cwd = await makeTempRepo(t);
  const run = (args) => execFileAsync(process.execPath, [cliPath, ...args], { cwd });
  const created = await run(["create", "--title", "CLI 缓存一致性", "--problem", "写后 next 必须看到最新事实。"]);
  const id = JSON.parse(created.stdout).id;
  await run(["reindex"]);
  await run(["block", id, "--blocked", "true", "--revision", "1", "--actor", "agent", "--reason", "新阻塞"]);
  const next = await run(["next"]);
  assert.equal(JSON.parse(next.stdout)[0].requirementId, id);
  assert.equal(JSON.parse(next.stdout)[0].kind, "blocked");
});

test("老版本缓存自动回退事实源，不会被缺字段拖垮", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const created = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "缓存兼容", problem: "老缓存没有 tasks 字段。" }),
  });
  await api(server.url, "/api/reindex", { method: "POST", body: "{}" });
  const cachePath = join(cwd, ".requirements", ".cache", "index.json");
  const cached = JSON.parse(await readFile(cachePath, "utf8"));
  cached.version = 1;
  delete cached.requirements[0].tasks;
  await writeFile(cachePath, JSON.stringify(cached), "utf8");
  const next = await api(server.url, "/api/next");
  assert.equal(next.status, 200);
  assert.equal(next.body.items[0].requirementId, created.body.requirement.id);
  const diagnostics = await api(server.url, "/api/diagnostics");
  assert.ok(diagnostics.body.diagnostics.some((item) => item.code === "INDEX_CORRUPT"));
});
