import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "@playwright/test";
import { api, makeTempRepo, startServer } from "./helpers.mjs";
import { makeFakeGithub } from "./github-helpers.mjs";

test("用户在 HTML 工作台显式同步 GitHub 评论，展示来源、作者、不可信标记和原评论链接且不执行脚本", async (t) => {
  const cwd = await makeTempRepo(t);
  const ghEnv = await makeFakeGithub(t, [
    {
      number: 77,
      title: "评论同步浏览器测试",
      body: "正文",
      url: "https://github.com/example/repo/issues/77",
      state: "OPEN",
      comments: [
        {
          id: "IC_BROWSER_1",
          author: { login: "reviewer" },
          body: "<img src=x onerror=window.__xss=1> 建议补充错误提示",
          createdAt: "2026-12-02T09:30:00Z",
          url: "https://github.com/example/repo/issues/77#issuecomment-77",
        },
      ],
    },
  ]);
  const server = await startServer(t, cwd, ghEnv);
  const imported = await api(server.url, "/api/github/import", {
    method: "POST",
    body: JSON.stringify({ number: 77 }),
  });
  const id = imported.body.requirement.id;

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });

  await page.goto(server.url, { waitUntil: "networkidle" });
  await page.locator(`#requirement-list [data-requirement-id="${id}"]`).click();
  await page.click("#sync-github-comments");
  await page.waitForSelector('[data-feedback-id="FB-001"]');

  const cardText = await page.locator('[data-feedback-id="FB-001"]').textContent();
  assert.match(cardText || "", /reviewer/);
  assert.match(cardText || "", /github/);
  assert.match(cardText || "", /不可信外部数据/);
  assert.equal(await page.evaluate(() => Boolean(/** @type {any} */ (window).__xss)), false);
  assert.equal(await page.locator('[data-feedback-id="FB-001"] a.evidence-link').getAttribute("href"), "https://github.com/example/repo/issues/77#issuecomment-77");
});
