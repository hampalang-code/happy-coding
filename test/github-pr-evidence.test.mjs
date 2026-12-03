import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { promisify } from "node:util";
import { api, cliPath, makeTempRepo, startServer } from "./helpers.mjs";
import { makeFakeGithub } from "./github-helpers.mjs";
import { createReviewRequirement } from "./task-helpers.mjs";

const execFileAsync = promisify(execFile);

test("显式关联 PR 与 checks 作为可缓存验证证据，失败 checks 阻止 done，刷新通过后允许 done", async (t) => {
  const cwd = await makeTempRepo(t);
  const ghEnv = await makeFakeGithub(t, [], [
    {
      number: 42,
      title: "feat: add PR evidence",
      url: "https://github.com/example/repo/pull/42",
      state: "OPEN",
      reviewDecision: "APPROVED",
      statusCheckRollup: [
        { name: "ci/test", conclusion: "FAILURE" },
      ],
    },
  ]);
  const server = await startServer(t, cwd, ghEnv);
  let { id, revision } = await createReviewRequirement(server.url);
  const doneTask = await api(server.url, `/api/requirements/${id}/tasks/T-002`, {
    method: "PATCH",
    body: JSON.stringify({ state: "done", expectedRevision: revision, actor: "agent" }),
  });
  revision = doneTask.body.requirement.revision;

  const failedPr = await api(server.url, `/api/requirements/${id}/evidence/pr`, {
    method: "POST",
    body: JSON.stringify({ prNumber: 42, criteria: ["AC-001"], taskId: "T-002", expectedRevision: revision, actor: "agent" }),
  });
  assert.equal(failedPr.status, 201);
  assert.equal(failedPr.body.evidence.type, "github-pr");
  assert.equal(failedPr.body.evidence.result, "fail");
  assert.equal(Boolean(failedPr.body.evidence.refreshedAt), true);
  revision = failedPr.body.requirement.revision;

  const verifying = await api(server.url, `/api/requirements/${id}/transitions`, {
    method: "POST",
    body: JSON.stringify({ to: "verifying", expectedRevision: revision, actor: "agent" }),
  });
  revision = verifying.body.requirement.revision;

  const blockedDone = await api(server.url, `/api/requirements/${id}/transitions`, {
    method: "POST",
    body: JSON.stringify({ to: "done", expectedRevision: revision, actor: "user", confirmed: true, reason: "尝试完成" }),
  });
  assert.equal(blockedDone.status, 422);
  assert.equal(blockedDone.body.error.code, "VERIFICATION_FAILED");

  // 远端 CI 修复并通过，显式刷新去重更新同一条 PR 证据
  const fixture = JSON.parse(await readFile(ghEnv.FAKE_GH_FIXTURE, "utf8"));
  fixture.prs[0].statusCheckRollup = [{ name: "ci/test", conclusion: "SUCCESS" }];
  await writeFile(ghEnv.FAKE_GH_FIXTURE, JSON.stringify(fixture), "utf8");

  const refreshed = await api(server.url, `/api/requirements/${id}/evidence/pr`, {
    method: "POST",
    body: JSON.stringify({ prNumber: 42, criteria: ["AC-001"], taskId: "T-002", expectedRevision: revision, actor: "user" }),
  });
  assert.equal(refreshed.status, 200);
  assert.equal(refreshed.body.evidence.result, "pass");
  assert.equal(refreshed.body.requirement.evidence.filter((item) => item.id === "github-pr:42").length, 1);
  revision = refreshed.body.requirement.revision;

  const done = await api(server.url, `/api/requirements/${id}/transitions`, {
    method: "POST",
    body: JSON.stringify({ to: "done", expectedRevision: revision, actor: "user", confirmed: true, reason: "PR checks 全部通过" }),
  });
  assert.equal(done.status, 200);
  assert.equal(done.body.requirement.state, "done");
});

test("离线或远程故障保留最后已知缓存不改变本地事实源，CLI evidence pr 复用同一流程", async (t) => {
  const cwd = await makeTempRepo(t);
  const ghEnv = await makeFakeGithub(t, [], [
    {
      number: 88,
      title: "fix: cache check",
      url: "https://github.com/example/repo/pull/88",
      state: "MERGED",
      reviewDecision: "APPROVED",
      statusCheckRollup: [{ name: "ci/build", conclusion: "SUCCESS" }],
    },
  ]);
  const server = await startServer(t, cwd, ghEnv);
  const { id, revision } = await createReviewRequirement(server.url);

  const run = async (args, env = ghEnv) => JSON.parse((await execFileAsync(process.execPath, [cliPath, ...args], { cwd, env: { ...process.env, ...env } })).stdout);
  const linked = await run(["evidence", "pr", id, "--pr", "88", "--criteria", "AC-001", "--revision", String(revision), "--actor", "agent"]);
  assert.equal(linked.evidence.id, "github-pr:88");
  assert.equal(linked.evidence.result, "pass");

  // 离线读取详情不发起网络请求，且远程故障保留缓存
  const failServer = await startServer(t, cwd, { ...ghEnv, FAKE_GH_MODE: "fail" });
  const detail = await api(failServer.url, `/api/requirements/${id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.requirement.evidence.some((item) => item.id === "github-pr:88"), true);

  const failedRefresh = await api(failServer.url, `/api/requirements/${id}/evidence/pr`, {
    method: "POST",
    body: JSON.stringify({ prNumber: 88, criteria: ["AC-001"], expectedRevision: linked.requirement.revision, actor: "user" }),
  });
  assert.equal(failedRefresh.status, 502);
  const afterFail = await api(failServer.url, `/api/requirements/${id}`);
  assert.equal(afterFail.body.requirement.revision, linked.requirement.revision);
});
