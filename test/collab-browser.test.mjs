import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { chromium } from "@playwright/test";
import { api, cliPath, makeTempRepo, startServer } from "./helpers.mjs";

test("真实浏览器中展示 Agent 等待横幅，用户切换四阶段编辑并批准后唤醒等待中的 Agent", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const created = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "浏览器协作闭环", problem: "初版问题陈述" }),
  });
  const id = created.body.requirement.id;

  // Agent 写入设计文档并进入 wait
  await api(server.url, `/api/requirements/${id}/collab/doc`, {
    method: "PUT",
    body: JSON.stringify({ stage: "design", content: "## 架构设计\n采用本地 SQLite + Web UI", actor: "agent" }),
  });
  const waitProc = spawn(process.execPath, [cliPath, "wait", id, "--stage", "design", "--message", "请审阅架构设计", "--timeout", "15000"], {
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  waitProc.stdout.on("data", (chunk) => { stdout += String(chunk); });

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });

  await page.goto(server.url, { waitUntil: "networkidle" });
  await page.locator(`#requirement-list [data-requirement-id="${id}"]`).click();
  await page.waitForFunction(() => document.querySelector("#agent-status-banner")?.getAttribute("data-agent-state") === "waiting");
  assert.match(await page.locator("#agent-status-title").textContent() || "", /等待你的反馈/);

  // 切换到设计阶段标签页，直接编辑并点击“批准并继续下一阶段”
  await page.click('[data-stage-tab="design"]');
  await page.fill("#collab-doc-editor", "## 架构设计\n采用本地 Markdown + HTML 实时协作");
  await page.fill("#collab-reply-input", "设计通过，开始制定计划");
  await page.click("#collab-approve-stage");

  const exitCode = await new Promise((resolve) => waitProc.once("close", resolve));
  assert.equal(exitCode, 0);
  const result = JSON.parse(stdout);
  assert.equal(result.latest.action, "approve");
  assert.equal(result.latest.stage, "design");
  assert.equal(result.requirement.stage, "plan");
  assert.match(result.requirement.designDoc, /HTML 实时协作/);
});
