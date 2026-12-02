import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { chromium } from "@playwright/test";
import { api, cliPath, makeTempRepo, startServer } from "./helpers.mjs";
import { createInProgressRequirement } from "./task-helpers.mjs";

const execFileAsync = promisify(execFile);

test("分支证据只取指定分支，人工与 Agent 证据按内容稳定去重", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const { id, revision } = await createInProgressRequirement(server.url);
  await execFileAsync("git", ["config", "user.name", "Evidence Test"], { cwd });
  await execFileAsync("git", ["config", "user.email", "evidence@example.com"], { cwd });
  await writeFile(join(cwd, "base.txt"), "base\n", "utf8");
  await execFileAsync("git", ["add", "base.txt"], { cwd });
  await execFileAsync("git", ["commit", "-m", "base commit"], { cwd });
  await execFileAsync("git", ["checkout", "-b", "feature/demo"], { cwd });
  await writeFile(join(cwd, "feature.txt"), "feature\n", "utf8");
  await execFileAsync("git", ["add", "feature.txt"], { cwd });
  await execFileAsync("git", ["commit", "-m", `${id} 指定分支提交`], { cwd });
  const { stdout: branchSha } = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd });

  const evidence = await api(server.url, `/api/requirements/${id}/evidence/git`, {
    method: "POST",
    body: JSON.stringify({ branch: "feature/demo", expectedRevision: revision, actor: "agent" }),
  });
  assert.equal(evidence.status, 201);
  assert.equal(evidence.body.evidence.sha, branchSha.trim());

  const input = { note: "重复人工验证", result: "pass", expectedRevision: revision + 1, actor: "user" };
  const first = await api(server.url, `/api/requirements/${id}/evidence/manual`, { method: "POST", body: JSON.stringify(input) });
  assert.equal(first.status, 201);
  const second = await api(server.url, `/api/requirements/${id}/evidence/manual`, { method: "POST", body: JSON.stringify(input) });
  assert.equal(second.body.duplicate, true);
  const summary = { goal: "重复摘要", actions: ["执行测试"], results: ["通过"], openItems: [], expectedRevision: revision + 2, actor: "agent", confirmed: true };
  const firstSummary = await api(server.url, `/api/requirements/${id}/evidence/agent-summary`, { method: "POST", body: JSON.stringify(summary) });
  assert.equal(firstSummary.status, 201);
  const secondSummary = await api(server.url, `/api/requirements/${id}/evidence/agent-summary`, { method: "POST", body: JSON.stringify(summary) });
  assert.equal(secondSummary.body.duplicate, true);
  assert.equal(secondSummary.body.requirement.revision, firstSummary.body.requirement.revision);
  const events = await api(server.url, `/api/requirements/${id}/events`);
  assert.equal(events.body.events.filter((event) => event.type === "evidence.added").length, 3);
});

test("Agent 摘要必须先预览，确认后才能持久化", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const { id, revision } = await createInProgressRequirement(server.url);
  const input = { goal: "预览摘要", actions: ["执行 C:\\Users\\Admin\\secret.cmd"], results: ["通过"], openItems: [], expectedRevision: revision, actor: "agent" };
  const preview = await api(server.url, `/api/requirements/${id}/evidence/agent-summary`, {
    method: "POST",
    body: JSON.stringify(input),
  });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.preview, true);
  assert.doesNotMatch(JSON.stringify(preview.body.evidence), /Admin/);
  assert.equal((await api(server.url, `/api/requirements/${id}`)).body.requirement.revision, revision);

  const confirmed = await api(server.url, `/api/requirements/${id}/evidence/agent-summary`, {
    method: "POST",
    body: JSON.stringify({ ...input, confirmed: true }),
  });
  assert.equal(confirmed.status, 201);
  assert.equal(confirmed.body.evidence.type, "agent-summary");
  assert.equal(confirmed.body.requirement.revision, revision + 1);
});

test("HTML 证据时间显示 Git 提交时间", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const { id, revision } = await createInProgressRequirement(server.url);
  await execFileAsync("git", ["config", "user.name", "Evidence Test"], { cwd });
  await execFileAsync("git", ["config", "user.email", "evidence@example.com"], { cwd });
  await writeFile(join(cwd, "implementation.txt"), "evidence\n", "utf8");
  await execFileAsync("git", ["add", "implementation.txt"], { cwd });
  await execFileAsync("git", ["commit", "-m", `${id} 实现数据关联`], { cwd });
  const { stdout: committedAt } = await execFileAsync("git", ["show", "-s", "--format=%cI", "HEAD"], { cwd });
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(server.url);
  await page.getByRole("button", { name: "关联 Git 提交", exact: true }).click();
  await page.getByRole("button", { name: "确认关联", exact: true }).click();
  await page.locator('[data-evidence-type="git"] time').waitFor();
  const time = page.locator('[data-evidence-type="git"] time');
  assert.equal(await time.getAttribute("datetime"), committedAt.trim());
});
