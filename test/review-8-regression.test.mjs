import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "@playwright/test";
import { api, makeTempRepo, startServer } from "./helpers.mjs";

test("外部 Markdown 未递增 revision 时拒绝覆盖，用户接受外部版本后才能继续", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const created = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "原始标题", problem: "外部未递增修订也不能被静默覆盖。" }),
  });
  const id = created.body.requirement.id;
  const path = join(cwd, ".requirements", "requirements", `${id}.md`);
  const source = await readFile(path, "utf8");
  await writeFile(path, source.replace('title: "原始标题"', 'title: "外部未递增修订"').replace("# 原始标题", "# 外部未递增修订"), "utf8");

  const conflict = await api(server.url, `/api/requirements/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ title: "旧客户端覆盖尝试", expectedRevision: 1 }),
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error.code, "REVISION_CONFLICT");
  assert.equal((await api(server.url, `/api/requirements/${id}`)).body.requirement.title, "外部未递增修订");
  const diagnostics = await api(server.url, "/api/diagnostics");
  assert.ok(diagnostics.body.diagnostics.some((item) => item.code === "EXTERNAL_MODIFIED"));

  const accepted = await api(server.url, `/api/requirements/${id}/accept`, {
    method: "POST",
    body: JSON.stringify({ expectedRevision: 1, actor: "user", reason: "已审阅并接受外部修改" }),
  });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.requirement.revision, 2);
  const continued = await api(server.url, `/api/requirements/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ title: "接受后的正常编辑", expectedRevision: 2 }),
  });
  assert.equal(continued.status, 200);
  assert.equal(continued.body.requirement.revision, 3);
});

test("需求 dependencies 中不存在的 REQ 引用产生断裂依赖诊断", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const created = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "依赖检查", problem: "依赖引用必须指向真实需求。" }),
  });
  const id = created.body.requirement.id;
  const updated = await api(server.url, `/api/requirements/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ expectedRevision: 1, dependencies: ["REQ-9999 的接口先完成"] }),
  });
  assert.equal(updated.status, 200);
  const diagnostics = await api(server.url, "/api/diagnostics");
  assert.ok(diagnostics.body.diagnostics.some((item) => item.code === "BROKEN_DEPENDENCY"));
});

test("半文件在 SSE 前被重新校验为无效，而不是作为成功更新发布", { timeout: 30_000 }, async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const created = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "半文件检查", problem: "临时截断不能成为成功事实。" }),
  });
  const id = created.body.requirement.id;
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(server.url);
  await page.evaluate(() => {
    window.latestRequirementChange = null;
    const events = new EventSource("/api/events");
    events.addEventListener("requirements.changed", (event) => {
      window.latestRequirementChange = JSON.parse(event.data);
    });
  });
  const path = join(cwd, ".requirements", "requirements", `${id}.md`);
  await writeFile(path, "---\nid: REQ-0001\ntitle: \"截断", "utf8");
  await page.waitForFunction(() => window.latestRequirementChange?.ok === false);
  const diagnostics = await api(server.url, "/api/diagnostics");
  assert.ok(diagnostics.body.diagnostics.some((item) => item.code === "INVALID_MARKDOWN"));
  const listed = await api(server.url, "/api/requirements");
  assert.deepEqual(listed.body.requirements, []);
});
