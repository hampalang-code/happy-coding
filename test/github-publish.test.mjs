import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { promisify } from "node:util";
import { api, cliPath, makeTempRepo, startServer } from "./helpers.mjs";
import { makeFakeGithub } from "./github-helpers.mjs";

const execFileAsync = promisify(execFile);

test("发布前展示脱敏预览与字段映射，用户确认后创建远程 Issue 并支持安全重试防重复", async (t) => {
  const cwd = await makeTempRepo(t);
  const ghEnv = await makeFakeGithub(t, []);
  const server = await startServer(t, cwd, ghEnv);

  const created = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({
      title: "发布需求到 GitHub",
      problem: "包含敏感 token ghp_1234567890abcdef1234567890abcdef 需要脱敏。",
    }),
  });
  const id = created.body.requirement.id;

  const preview = await api(server.url, `/api/requirements/${id}/github/preview`);
  assert.equal(preview.status, 200);
  assert.equal(preview.body.action, "create");
  assert.equal(preview.body.sensitiveFindings.hasSensitive, true);
  assert.doesNotMatch(preview.body.payload.body, /ghp_1234567890/);
  assert.match(preview.body.payload.body, /<!-- vibe-requirement: REQ-0001 -->/);
  assert.equal(preview.body.mapping.localState, "inbox");

  const denied = await api(server.url, `/api/requirements/${id}/github/publish`, {
    method: "POST",
    body: JSON.stringify({ expectedRevision: 1, actor: "agent", confirmed: true }),
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error.code, "APPROVAL_REQUIRED");

  const published = await api(server.url, `/api/requirements/${id}/github/publish`, {
    method: "POST",
    body: JSON.stringify({ expectedRevision: 1, actor: "user", confirmed: true, reason: "首次发布" }),
  });
  assert.equal(published.status, 201);
  assert.equal(published.body.requirement.remote.number, 100);
  assert.equal(Boolean(published.body.requirement.remote.lastSyncedHash), true);

  // 模拟本地未保存映射但远程已存在同 ID 标记时的安全重试：不得重复创建
  const fixture = JSON.parse(await readFile(ghEnv.FAKE_GH_FIXTURE, "utf8"));
  assert.equal(fixture.issues.length, 1);
  const created2 = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "重复检测", problem: "测试重试防重复" }),
  });
  fixture.issues.push({
    number: 101,
    title: "旧标题",
    body: `<!-- vibe-requirement: ${created2.body.requirement.id} -->\n旧正文`,
    url: "https://github.com/example/repo/issues/101",
    state: "OPEN",
  });
  await writeFile(ghEnv.FAKE_GH_FIXTURE, JSON.stringify(fixture), "utf8");

  const retryPreview = await api(server.url, `/api/requirements/${created2.body.requirement.id}/github/preview`);
  assert.equal(retryPreview.body.action, "link-and-update");
  const retried = await api(server.url, `/api/requirements/${created2.body.requirement.id}/github/publish`, {
    method: "POST",
    body: JSON.stringify({ expectedRevision: 1, actor: "user", confirmed: true }),
  });
  assert.equal(retried.status, 200);
  assert.equal(retried.body.requirement.remote.number, 101);
  const afterFixture = JSON.parse(await readFile(ghEnv.FAKE_GH_FIXTURE, "utf8"));
  assert.equal(afterFixture.issues.length, 2);
});

test("远程被外部修改时报告漂移且不静默覆盖，用户显式确认覆盖后才更新", async (t) => {
  const cwd = await makeTempRepo(t);
  const ghEnv = await makeFakeGithub(t, []);
  const server = await startServer(t, cwd, ghEnv);

  const created = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "漂移保护需求", problem: "初始正文" }),
  });
  const id = created.body.requirement.id;
  const published = await api(server.url, `/api/requirements/${id}/github/publish`, {
    method: "POST",
    body: JSON.stringify({ expectedRevision: 1, actor: "user", confirmed: true }),
  });
  const rev = published.body.requirement.revision;

  // 外部修改远程 Issue
  const fixture = JSON.parse(await readFile(ghEnv.FAKE_GH_FIXTURE, "utf8"));
  fixture.issues[0].body += "\n外部人员在 GitHub 修改了正文";
  await writeFile(ghEnv.FAKE_GH_FIXTURE, JSON.stringify(fixture), "utf8");

  const preview = await api(server.url, `/api/requirements/${id}/github/preview`);
  assert.equal(preview.status, 200);
  assert.equal(preview.body.drift, true);

  const blocked = await api(server.url, `/api/requirements/${id}/github/publish`, {
    method: "POST",
    body: JSON.stringify({ expectedRevision: rev, actor: "user", confirmed: true }),
  });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.error.code, "REMOTE_DRIFT");

  const overwritten = await api(server.url, `/api/requirements/${id}/github/publish`, {
    method: "POST",
    body: JSON.stringify({ expectedRevision: rev, actor: "user", confirmed: true, overwriteDrift: true, reason: "以本地事实源为准" }),
  });
  assert.equal(overwritten.status, 200);
  const afterFixture = JSON.parse(await readFile(ghEnv.FAKE_GH_FIXTURE, "utf8"));
  assert.doesNotMatch(afterFixture.issues[0].body, /外部人员/);
});

test("远程失败不留下虚假成功状态，且 CLI publish/sync 复用同一流程", async (t) => {
  const cwd = await makeTempRepo(t);
  const ghEnv = await makeFakeGithub(t, []);
  const server = await startServer(t, cwd, { ...ghEnv, FAKE_GH_MODE: "fail" });

  const created = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "断网可编辑", problem: "网络失败时本地仍可工作" }),
  });
  const id = created.body.requirement.id;

  const failed = await api(server.url, `/api/requirements/${id}/github/publish`, {
    method: "POST",
    body: JSON.stringify({ expectedRevision: 1, actor: "user", confirmed: true }),
  });
  assert.equal(failed.status, 502);
  const detail = await api(server.url, `/api/requirements/${id}`);
  assert.equal(detail.body.requirement.remote, null);
  assert.equal(detail.body.requirement.revision, 1);

  // 网络恢复后通过 CLI preview 与 publish
  const run = async (args) => JSON.parse((await execFileAsync(process.execPath, [cliPath, ...args], { cwd, env: { ...process.env, ...ghEnv } })).stdout);
  const preview = await run(["publish", id, "--preview"]);
  assert.equal(preview.action, "create");
  const synced = await run(["sync", id, "--revision", "1", "--actor", "user", "--confirm"]);
  assert.equal(synced.requirement.remote.number, 100);
});
