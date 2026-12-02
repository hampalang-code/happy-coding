import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "@playwright/test";
import { makeTempRepo, startServer } from "./helpers.mjs";

test("HTML 只展示合法迁移，提示缺失字段并由用户确认 ready 与归档", { timeout: 30_000 }, async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(5_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });

  await page.goto(server.url);
  await page.getByRole("button", { name: "新建需求", exact: true }).click();
  const createDialog = page.getByRole("dialog", { name: "把问题放进证据链", exact: true });
  await createDialog.getByLabel("需求标题").fill("浏览器澄清流程");
  await createDialog.getByLabel("问题陈述").fill("只有用户能批准可以执行的需求。");
  await createDialog.getByRole("button", { name: "创建需求", exact: true }).click();
  await page.locator('#requirement-list [data-requirement-id="REQ-0001"]').waitFor();
  assert.equal(await page.getByRole("button", { name: "进入 ready", exact: true }).count(), 0);

  for (const [to, state, revision] of [["triaged", "triaged", "2"], ["clarified", "clarified", "3"], ["planned", "planned", "4"]]) {
    await page.getByRole("button", { name: `进入 ${to}`, exact: true }).click();
    await page.waitForFunction((expected) => document.querySelector("#detail-state")?.textContent === expected, state);
    assert.equal(await page.getByTestId("revision").textContent(), revision);
  }
  await page.locator("#ready-missing").waitFor();
  assert.match(await page.locator("#ready-missing").textContent(), /验收标准/);
  assert.match(await page.locator("#ready-missing").textContent(), /任务草案/);
  assert.equal(await page.getByRole("button", { name: "进入 done", exact: true }).count(), 0);

  await page.getByRole("button", { name: "编辑需求", exact: true }).click();
  const editForm = page.getByRole("form", { name: "编辑需求", exact: true });
  await editForm.getByLabel("验收标准", { exact: true }).fill("所有生命周期测试通过");
  await editForm.getByLabel("非目标", { exact: true }).fill("不实现多人权限");
  await editForm.getByLabel("任务草案", { exact: true }).fill("实现状态迁移\n验证人工确认");
  await editForm.getByLabel("依赖", { exact: true }).fill("本地 Git 仓库");
  await editForm.getByLabel("风险", { exact: true }).fill("跳过人工确认");
  await editForm.getByRole("button", { name: "保存修改", exact: true }).click();
  await page.getByText("所有 ready 字段已齐备，等待用户确认。", { exact: true }).waitFor();

  await page.getByRole("button", { name: "确认进入 ready", exact: true }).click();
  const readyDialog = page.getByRole("dialog", { name: "确认需求可以执行", exact: true });
  await readyDialog.getByRole("button", { name: "确认 ready", exact: true }).click();
  await page.waitForFunction(() => document.querySelector("#detail-state")?.textContent === "ready");
  assert.equal(await page.getByTestId("revision").textContent(), "6");
  assert.equal(await page.locator('[data-event-type="requirement.transitioned"]').count(), 4);
  await page.screenshot({ path: "test-results/lifecycle-ready.png", fullPage: true });

  await page.getByRole("button", { name: "归档需求", exact: true }).click();
  const archiveDialog = page.getByRole("dialog", { name: "确认归档需求", exact: true });
  await archiveDialog.getByRole("button", { name: "确认归档", exact: true }).click();
  await page.locator("#queue-empty").waitFor();
  assert.equal(await page.locator("#requirement-count").textContent(), "0");
  assert.deepEqual(errors, []);
});
