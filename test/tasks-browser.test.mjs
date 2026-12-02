import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "@playwright/test";
import { api, makeTempRepo, startServer } from "./helpers.mjs";
import { createReadyRequirement } from "./task-helpers.mjs";

test("HTML 完成任务分配、四态、阻塞 next 和全部队列筛选", { timeout: 30_000 }, async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const { id, revision } = await createReadyRequirement(server.url);
  await api(server.url, `/api/requirements/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ expectedRevision: revision, labels: ["release"] }),
  });
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(6_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto(server.url);
  await page.getByRole("button", { name: "从草案生成并分配", exact: true }).click();
  await page.locator(".task-item").first().waitFor();
  assert.equal(await page.locator(".task-item").count(), 2);
  await page.getByRole("button", { name: "进入 assigned", exact: true }).click();
  await page.waitForFunction(() => document.querySelector("#detail-state")?.textContent === "assigned");
  await page.locator('[data-task-state="T-001"]').selectOption("doing");
  await page.getByRole("button", { name: "进入 in-progress", exact: true }).click();
  await page.waitForFunction(() => document.querySelector("#detail-state")?.textContent === "in-progress");
  await page.locator('[data-task-state="T-001"]').selectOption("done");
  await page.waitForFunction(() => document.querySelector('[data-task-state="T-001"]')?.value === "done");
  assert.equal(await page.locator("#detail-state").textContent(), "in-progress");
  await page.locator('[data-task-state="T-002"]').selectOption("blocked");
  await page.waitForFunction(() => document.querySelector('[data-task-state="T-002"]')?.value === "blocked");

  await page.locator("#task-title").fill("补充界面任务");
  await page.locator("#task-add-form button[type=submit]").click();
  await page.getByText("补充界面任务", { exact: true }).waitFor();
  page.once("dialog", (dialog) => dialog.accept("等待上游恢复"));
  await page.getByRole("button", { name: "标记阻塞", exact: true }).click();
  await page.getByRole("button", { name: "解除阻塞", exact: true }).waitFor();
  assert.match(await page.locator("#next-action").getAttribute("title"), /上游恢复/);
  assert.equal(await page.locator("#next-action").getAttribute("data-requirement-id"), id);

  await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "普通未阻塞需求", problem: "用于验证文本搜索和筛选。" }),
  });
  await page.locator("#filter-blocked").check();
  await page.getByRole("button", { name: "应用筛选", exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll("#requirement-list [data-requirement-id]").length === 1);
  assert.match(await page.locator("#requirement-list").textContent(), /执行任务/);
  assert.doesNotMatch(await page.locator("#requirement-list").textContent(), /普通未阻塞需求/);

  await page.locator("#filter-blocked").uncheck();
  await page.locator("#filter-q").fill("普通未阻塞");
  await page.getByRole("button", { name: "应用筛选", exact: true }).click();
  await page.locator('#requirement-list [data-requirement-id="REQ-0002"]').waitFor();
  assert.match(await page.locator("#requirement-list").textContent(), /普通未阻塞需求/);

  await page.locator("#filter-q").fill("");
  await page.locator("#filter-label").fill("release");
  await page.getByRole("button", { name: "应用筛选", exact: true }).click();
  await page.locator('#requirement-list [data-requirement-id="REQ-0001"]').waitFor();
  assert.match(await page.locator("#requirement-list").textContent(), /执行任务/);

  await page.locator("#filter-label").fill("");
  await page.locator("#filter-state").selectOption("in-progress");
  await page.getByRole("button", { name: "应用筛选", exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll("#requirement-list [data-requirement-id]").length === 1);
  assert.match(await page.locator("#requirement-list").textContent(), /执行任务/);

  await page.locator("#filter-state").selectOption("");
  await page.locator("#filter-followUp").selectOption("blocked");
  await page.getByRole("button", { name: "应用筛选", exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll("#requirement-list [data-requirement-id]").length === 1);
  assert.match(await page.locator("#requirement-list").textContent(), /执行任务/);
  assert.deepEqual(errors, []);
});
