import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { test } from "node:test";
import { promisify } from "node:util";
import { api, cliPath, makeTempRepo, startServer } from "./helpers.mjs";

const execFileAsync = promisify(execFile);

test("Agent 通过 wait 监控 HTML，用户提交编辑与反馈后立刻唤醒并返回 diff，批准后推进阶段", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const created = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "个人成长系统", problem: "初版需求：记录每日目标与复盘。" }),
  });
  const id = created.body.requirement.id;

  // 启动 Agent 阻塞等待进程
  const waitProc = spawn(process.execPath, [cliPath, "wait", id, "--stage", "requirement", "--message", "请审阅需求", "--timeout", "10000"], {
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  waitProc.stdout.on("data", (chunk) => { stdout += String(chunk); });
  waitProc.stderr.on("data", (chunk) => { stderr += String(chunk); });

  // 等待 Agent 状态变为 waiting
  for (let i = 0; i < 40; i += 1) {
    const detail = await api(server.url, `/api/requirements/${id}`);
    if (detail.body.requirement.agentStatus?.state === "waiting") break;
    await new Promise((r) => setTimeout(r, 100));
  }

  // 用户在 HTML 中直接编辑需求并发送反馈
  const reply = await api(server.url, `/api/requirements/${id}/collab/reply`, {
    method: "POST",
    body: JSON.stringify({
      stage: "requirement",
      action: "feedback",
      content: "修订后需求：记录每日目标、习惯打卡与每周复盘。",
      body: "加上习惯打卡模块",
      actor: "user",
    }),
  });
  assert.equal(reply.status, 201);

  const exitCode = await new Promise((resolve) => waitProc.once("close", resolve));
  assert.equal(exitCode, 0, stderr);
  const result = JSON.parse(stdout);
  assert.equal(result.latest.action, "feedback");
  assert.equal(result.latest.body, "加上习惯打卡模块");
  assert.equal(result.latest.edits.length, 1);
  assert.equal(result.latest.edits[0].field, "problem");
  assert.equal(result.requirement.agentStatus.state, "working");

  // 批准进入 design 阶段并验证 poll 非阻塞消费
  const approved = await api(server.url, `/api/requirements/${id}/collab/reply`, {
    method: "POST",
    body: JSON.stringify({ stage: "requirement", action: "approve", body: "需求确认，进入设计", actor: "user" }),
  });
  assert.equal(approved.body.requirement.stage, "design");

  const polled = JSON.parse((await execFileAsync(process.execPath, [cliPath, "poll", id], { cwd })).stdout);
  assert.equal(polled.messages.length, 1);
  assert.equal(polled.messages[0].action, "approve");
  const polledAgain = JSON.parse((await execFileAsync(process.execPath, [cliPath, "poll", id], { cwd })).stdout);
  assert.equal(polledAgain.messages.length, 0);
});
