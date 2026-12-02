import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { api, cliPath, makeTempRepo, startServer } from "./helpers.mjs";

const execFileAsync = promisify(execFile);

test("派生索引删除或损坏后可重建，搜索筛选和事件关联保持一致", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const alpha = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "Alpha 发布", problem: "统一验证证据。" }),
  });
  await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "Beta 修复", problem: "处理异常路径。" }),
  });
  const alphaId = alpha.body.requirement.id;
  const search = async () => api(server.url, "/api/requirements?q=Alpha&state=inbox");
  const before = await search();
  assert.deepEqual(before.body.requirements.map((item) => item.id), [alphaId]);
  const beforeEvents = await api(server.url, `/api/requirements/${alphaId}/events`);

  const rebuilt = await api(server.url, "/api/reindex", { method: "POST", body: "{}" });
  assert.equal(rebuilt.status, 200);
  assert.equal(rebuilt.body.rebuilt, true);
  assert.equal(rebuilt.body.requirements.length, 2);
  const cachePath = join(cwd, ".requirements", ".cache", "index.json");
  const cached = JSON.parse(await readFile(cachePath, "utf8"));
  assert.equal(cached.requirements.length, 2);
  assert.equal(cached.events[alphaId].length, 1);
  await rm(cachePath);
  assert.deepEqual((await search()).body.requirements.map((item) => item.id), [alphaId]);

  const cliReindex = await execFileAsync(process.execPath, [cliPath, "reindex"], { cwd });
  assert.equal(JSON.parse(cliReindex.stdout).rebuilt, true);
  assert.equal(JSON.parse(cliReindex.stdout).requirements.length, 2);
  await writeFile(cachePath, "{not-json", "utf8");
  const diagnostics = await api(server.url, "/api/diagnostics");
  assert.ok(diagnostics.body.diagnostics.some((item) => item.code === "INDEX_CORRUPT"));
  assert.deepEqual((await search()).body.requirements.map((item) => item.id), [alphaId]);

  const repaired = await api(server.url, "/api/reindex", { method: "POST", body: "{}" });
  assert.equal(repaired.status, 200);
  assert.deepEqual((await api(server.url, "/api/diagnostics")).body.diagnostics, []);
  assert.deepEqual((await search()).body.requirements.map((item) => item.id), [alphaId]);
  const afterEvents = await api(server.url, `/api/requirements/${alphaId}/events`);
  assert.deepEqual(afterEvents.body.events, beforeEvents.body.events);
});
