import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { api, makeTempRepo, startServer } from "./helpers.mjs";
import { makeFakeGithub } from "./github-helpers.mjs";

const issues = [
  { number: 42, title: "正确编号", body: "正确正文", url: "https://github.com/example/project/issues/42", state: "OPEN" },
  { number: 7, title: "错配编号", body: "错配正文", url: "https://github.com/example/project/issues/7", state: "CLOSED" },
];

for (const mode of ["mismatch", "invalid-state", "invalid-shape"]) {
  test(`结构无效远程响应 ${mode} 不得写入事实源`, async (t) => {
    const cwd = await makeTempRepo(t);
    const env = await makeFakeGithub(t, issues);
    env.FAKE_GH_MODE = mode;
    const server = await startServer(t, cwd, env);
    const response = await api(server.url, "/api/github/import", {
      method: "POST",
      body: JSON.stringify({ number: 42 }),
    });
    assert.equal(response.status, 502);
    assert.equal(response.body.error.code, "GITHUB_INVALID_RESPONSE");
    assert.equal(response.body.error.retryable, true);
    assert.deepEqual((await api(server.url, "/api/requirements")).body.requirements, []);
  });
}

test("外部写入非法 remote 元数据会得到明确诊断", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const created = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "远程元数据", problem: "非法 remote 不能悄悄进入事实源。" }),
  });
  const id = created.body.requirement.id;
  const path = join(cwd, ".requirements", "requirements", `${id}.md`);
  const source = await readFile(path, "utf8");
  await writeFile(path, source.replace("remote: null", "remote: 42"), "utf8");
  const diagnostics = await api(server.url, "/api/diagnostics");
  assert.ok(diagnostics.body.diagnostics.some((item) => item.code === "INVALID_REMOTE"));
  assert.equal((await api(server.url, `/api/requirements/${id}`)).status, 422);
});
