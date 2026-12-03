import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "@playwright/test";
import { api, makeTempRepo, startServer } from "./helpers.mjs";
import { createReviewRequirement } from "./task-helpers.mjs";

test("HTML 显式运行测试、映射验收标准并由用户确认 done", { timeout: 30_000 }, async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  let { id, revision } = await createReviewRequirement(server.url);
  await api(server.url, `/api/requirements/${id}/tasks/T-002`, {
    method: "PATCH",
    body: JSON.stringify({ state: "done", expectedRevision: revision++, actor: "agent" }),
  });
  const fixture = join(cwd, "browser-pass.test.mjs");
  await writeFile(fixture, 'import test from "node:test"; test("pass", () => {});\n', "utf8");
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(server.url);
  page.setDefaultTimeout(5_000);

  await page.getByRole("button", { name: "运行本地测试", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "运行本地测试", exact: true });
  await dialog.getByLabel("命令", { exact: true }).fill(process.execPath);
  await dialog.getByLabel("参数（每行一个）", { exact: true }).fill(`--test\n${fixture}`);
  assert.equal(await dialog.locator('input[data-criterion="AC-001"]').isChecked(), true);
  await dialog.getByRole("button", { name: "运行测试", exact: true }).click();
  await page.locator('[data-evidence-type="test"]').waitFor();
  assert.match(await page.locator('[data-evidence-type="test"]').textContent(), /pass/);
  assert.match(await page.locator('[data-evidence-type="test"]').textContent(), /AC-001/);
  assert.match(await page.locator('[data-evidence-type="test"]').textContent(), /\.log/);

  await page.getByRole("button", { name: "进入 verifying", exact: true }).click();
  await page.getByRole("button", { name: "确认进入 done", exact: true }).click();
  const doneDialog = page.getByRole("dialog", { name: "确认需求完成", exact: true });
  await doneDialog.getByRole("button", { name: "确认 done", exact: true }).click();
  await page.waitForFunction(() => document.querySelector("#detail-state")?.textContent === "done");
  assert.match(await page.locator("#event-list").textContent(), /user/);
  assert.match(await page.locator("#event-list").textContent(), /验收标准已有通过测试/);
});
