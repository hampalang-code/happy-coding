import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "@playwright/test";
import { makeTempRepo, startServer } from "./helpers.mjs";
import { createDoneRequirement } from "./task-helpers.mjs";

test("用户可在 HTML 工作台添加反馈、确认普通讨论、新范围关联需求与缺陷重开", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const { id } = await createDoneRequirement(server.url);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });

  await page.goto(server.url, { waitUntil: "networkidle" });
  await page.locator(`#requirement-list [data-requirement-id="${id}"]`).click();

  await page.fill("#feedback-body", "只是普通讨论意见");
  await page.click("#feedback-add-form button[type='submit']");
  await page.waitForSelector('[data-feedback-id="FB-001"]');
  await page.click('[data-confirm-feedback="FB-001"]');
  await page.selectOption("#feedback-classification", "discussion");
  await page.click("#confirm-feedback");
  await page.locator("#feedback-dialog").waitFor({ state: "hidden" });
  assert.equal(await page.locator("#detail-state").textContent(), "done");

  await page.fill("#feedback-body", "希望能导出 CSV 报表");
  await page.selectOption("#feedback-suggest", "new-scope");
  await page.click("#feedback-add-form button[type='submit']");
  await page.waitForSelector('[data-feedback-id="FB-002"]');

  await page.click('[data-confirm-feedback="FB-002"]');
  await page.selectOption("#feedback-classification", "new-scope");
  await page.fill("#feedback-new-title", "支持导出 CSV 报表");
  await page.fill("#feedback-reason", "拆分为新范围");
  await page.click("#confirm-feedback");
  await page.waitForSelector(".related-link");
  await page.locator("#feedback-dialog").waitFor({ state: "hidden" });
  assert.equal(await page.locator("#detail-state").textContent(), "done");

  await page.fill("#feedback-body", "提交按钮偶发无响应");
  await page.selectOption("#feedback-suggest", "defect");
  await page.click("#feedback-add-form button[type='submit']");
  await page.waitForSelector('[data-feedback-id="FB-003"]');

  await page.click('[data-confirm-feedback="FB-003"]');
  await page.selectOption("#feedback-classification", "defect");
  await page.fill("#feedback-reason", "回归缺陷需要重开");
  await page.click("#confirm-feedback");
  await page.waitForFunction(() => document.querySelector("#detail-state")?.textContent === "review");
  assert.match(await page.locator("#reopened-banner").textContent() || "", /回归缺陷需要重开/);
});
