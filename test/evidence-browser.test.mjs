import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { chromium } from "@playwright/test";
import { api, makeTempRepo, startServer } from "./helpers.mjs";
import { createInProgressRequirement } from "./task-helpers.mjs";

const execFileAsync = promisify(execFile);

test("HTML 分别展示 Git、人工和 Agent 摘要证据并进入 review", { timeout: 30_000 }, async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const { id, revision } = await createInProgressRequirement(server.url);
  await execFileAsync("git", ["config", "user.name", "Evidence Test"], { cwd });
  await execFileAsync("git", ["config", "user.email", "evidence@example.com"], { cwd });
  await writeFile(join(cwd, "implementation.txt"), "evidence\n", "utf8");
  await execFileAsync("git", ["add", "implementation.txt"], { cwd });
  await execFileAsync("git", ["commit", "-m", `${id} 实现数据关联`], { cwd });
  const { stdout: sha } = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd });

  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(6_000);
  await page.goto(server.url);

  await page.getByRole("button", { name: "关联 Git 提交", exact: true }).click();
  const gitDialog = page.getByRole("dialog", { name: "关联 Git 提交", exact: true });
  await gitDialog.getByLabel("提交 SHA（可选）").fill("");
  await gitDialog.getByRole("button", { name: "确认关联", exact: true }).click();
  await page.locator('[data-evidence-type="git"]').waitFor();
  assert.match(await page.locator('[data-evidence-type="git"]').textContent(), new RegExp(sha.trim().slice(0, 8)));

  await page.getByRole("button", { name: "添加人工验证", exact: true }).click();
  const manualDialog = page.getByRole("dialog", { name: "添加人工验证", exact: true });
  await manualDialog.getByLabel("验证备注").fill("浏览器验证通过");
  await manualDialog.getByLabel("证据链接（可选）").fill("https://example.com/check");
  await manualDialog.getByLabel("验证结果").selectOption("pass");
  await manualDialog.getByRole("button", { name: "保存人工验证", exact: true }).click();
  await page.locator('[data-evidence-type="manual"]').waitFor();

  await page.getByRole("button", { name: "记录 Agent 摘要", exact: true }).click();
  const agentDialog = page.getByRole("dialog", { name: "记录 Agent 摘要", exact: true });
  await agentDialog.getByLabel("目标").fill("验证发布路径");
  await agentDialog.getByLabel("操作（每行一条）").fill("执行 C:\\Users\\Admin\\secret.cmd\n使用 gho_secret 调用接口");
  await agentDialog.getByLabel("结果（每行一条）").fill("关键测试通过");
  await agentDialog.getByLabel("未决事项（每行一条）").fill("复核剩余日志");
  await agentDialog.getByRole("button", { name: "预览脱敏", exact: true }).click();
  assert.doesNotMatch(await agentDialog.locator("#agent-preview").textContent(), /Admin|gho_secret/);
  await agentDialog.getByRole("button", { name: "确认保存摘要", exact: true }).click();
  await page.locator('[data-evidence-type="agent-summary"]').waitFor();
  assert.match(await page.locator('[data-evidence-type="agent-summary"]').textContent(), /Agent 自述/);

  await page.locator('[data-task-state="T-001"]').selectOption("done");
  await page.getByRole("button", { name: "进入 review", exact: true }).click();
  await page.waitForFunction(() => document.querySelector("#detail-state")?.textContent === "review");
  assert.equal(await page.locator('[data-evidence-type="git"] time').count(), 1);
  assert.equal(await page.locator('[data-evidence-type="manual"] time').count(), 1);
  assert.equal(await page.locator('[data-evidence-type="agent-summary"] time').count(), 1);
});
