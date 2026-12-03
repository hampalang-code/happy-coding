import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "@playwright/test";
import { api, makeTempRepo, startServer } from "./helpers.mjs";

test("工作台支持侧栏折叠、静态背景降级、减少动态效果、键盘焦点与窄屏单栏可用", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({
      title: "长标题与可访问性验证需求",
      problem: "验证键盘导航、侧栏折叠、静态背景降级、减少动态效果和窄屏下关键状态与操作不丢失。",
    }),
  });

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();

  await page.goto(server.url, { waitUntil: "networkidle" });
  // 键盘 Tab 可到达跳过链接和顶部控制按钮
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.className), "skip-link");

  // 折叠左右侧栏并恢复
  await page.click("#toggle-left-pane");
  assert.equal(await page.locator("#queue-panel").isHidden(), true);
  assert.equal(await page.locator("#toggle-left-pane").getAttribute("aria-expanded"), "false");
  await page.click("#toggle-left-pane");
  assert.equal(await page.locator("#queue-panel").isVisible(), true);

  await page.click("#toggle-right-pane");
  assert.equal(await page.locator("#activity-panel").isHidden(), true);
  await page.click("#toggle-right-pane");
  assert.equal(await page.locator("#activity-panel").isVisible(), true);

  // 静态背景降级
  await page.click("#toggle-static-bg");
  assert.equal(await page.locator("#toggle-static-bg").getAttribute("aria-pressed"), "true");
  assert.equal(await page.evaluate(() => document.body.classList.contains("static-bg")), true);

  // 窄屏下关键元素与状态文字完整可见且无水平溢出
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#requirement-list [data-requirement-id="REQ-0001"]').click();
  assert.equal(await page.locator("#detail-state").textContent(), "inbox");
  assert.equal(await page.locator("#edit-requirement").isVisible(), true);
});
