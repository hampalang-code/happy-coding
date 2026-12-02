import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { test } from "node:test";
import { chromium } from "@playwright/test";
import { api, makeTempRepo, startServer } from "./helpers.mjs";

test("用户在真实 HTML 工作台创建、编辑需求并查看活动", { timeout: 30_000 }, async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(5_000);
  const consoleErrors = [];
  const externalRequests = [];
  page.on("pageerror", (error) => consoleErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("request", (request) => {
    if (new URL(request.url()).origin !== new URL(server.url).origin) externalRequests.push(request.url());
  });

  const response = await page.goto(server.url);
  assert.equal(response.status(), 200);
  await page.getByRole("heading", { name: "需求控制台", exact: true }).waitFor();
  await page.getByRole("button", { name: "新建需求", exact: true }).click();
  const createDialog = page.getByRole("dialog", { name: "把问题放进证据链", exact: true });
  await createDialog.getByLabel("需求标题").fill("追踪发布证据");
  await createDialog.getByLabel("问题陈述").fill("发布结果散落在对话里，无法从需求回到验证证据。");
  await createDialog.getByRole("button", { name: "创建需求", exact: true }).click();

  await page.locator('#requirement-list [data-requirement-id="REQ-0001"]').waitFor();
  await page.getByRole("heading", { name: "追踪发布证据", exact: true }).waitFor();
  await page.locator("#detail-problem").waitFor();
  assert.equal(await page.locator("#detail-problem").textContent(), "发布结果散落在对话里，无法从需求回到验证证据。");

  await page.getByRole("button", { name: "编辑需求", exact: true }).click();
  const editForm = page.getByRole("form", { name: "编辑需求", exact: true });
  await editForm.getByLabel("需求标题").fill("追踪完整发布证据");
  await editForm.getByRole("button", { name: "保存修改", exact: true }).click();
  await page.getByRole("heading", { name: "追踪完整发布证据", exact: true }).waitFor();
  assert.equal(await page.getByTestId("revision").textContent(), "2");
  await page.locator('[data-event-type="requirement.updated"]').waitFor();

  await mkdir("test-results", { recursive: true });
  await page.screenshot({ path: "test-results/workbench-desktop.png", fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);

  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await page.screenshot({ path: "test-results/workbench-mobile.png", fullPage: true });
  assert.deepEqual(consoleErrors, []);
  assert.deepEqual(externalRequests, []);
});

test("HTML 遇到修订冲突时保留用户输入并给出恢复说明", { timeout: 30_000 }, async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const created = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "浏览器旧版本", problem: "验证冲突时不会丢失输入。" }),
  });
  const id = created.body.requirement.id;
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(server.url);
  await page.getByRole("heading", { name: "浏览器旧版本", exact: true }).waitFor();

  const externallyUpdated = await api(server.url, `/api/requirements/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ title: "其他入口的新版本", expectedRevision: 1 }),
  });
  assert.equal(externallyUpdated.status, 200);

  await page.getByRole("button", { name: "编辑需求", exact: true }).click();
  const editForm = page.getByRole("form", { name: "编辑需求", exact: true });
  await editForm.getByLabel("需求标题").fill("尚未合并的浏览器输入");
  await editForm.getByRole("button", { name: "保存修改", exact: true }).click();
  await page.getByText(/保存失败：需求已被其他入口更新/).waitFor();
  assert.equal(await editForm.getByLabel("需求标题").inputValue(), "尚未合并的浏览器输入");
  assert.equal(await editForm.getByRole("button", { name: "保存修改", exact: true }).isEnabled(), true);
});
