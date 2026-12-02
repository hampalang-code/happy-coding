import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { promisify } from "node:util";
import { cliPath, makeTempRepo } from "./helpers.mjs";

const execFileAsync = promisify(execFile);

test("CLI 无需浏览器即可创建、列出、编辑和查看同一需求", async (t) => {
  const cwd = await makeTempRepo(t);
  const created = await execFileAsync(process.execPath, [
    cliPath,
    "create",
    "--title",
    "离线需求",
    "--problem",
    "浏览器关闭时也要能管理需求。",
  ], { cwd });
  const requirement = JSON.parse(created.stdout);
  assert.equal(requirement.state, "inbox");
  assert.equal(requirement.revision, 1);

  const listed = await execFileAsync(process.execPath, [cliPath, "list"], { cwd });
  assert.deepEqual(JSON.parse(listed.stdout).map((item) => item.id), [requirement.id]);

  const updated = await execFileAsync(process.execPath, [
    cliPath,
    "update",
    requirement.id,
    "--title",
    "离线需求已澄清",
    "--revision",
    "1",
    "--reason",
    "补充问题陈述",
  ], { cwd });
  assert.equal(JSON.parse(updated.stdout).revision, 2);

  const shown = await execFileAsync(process.execPath, [cliPath, "show", requirement.id], { cwd });
  assert.equal(JSON.parse(shown.stdout).title, "离线需求已澄清");
});
