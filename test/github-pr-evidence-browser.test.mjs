import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "@playwright/test";
import { makeTempRepo, startServer } from "./helpers.mjs";
import { makeFakeGithub } from "./github-helpers.mjs";
import { createReviewRequirement } from "./task-helpers.mjs";

test("用户在 HTML 工作台关联 GitHub PR 证据并清晰区分远程平台状态与本地证据", async (t) => {
  const cwd = await makeTempRepo(t);
  const ghEnv = await makeFakeGithub(t, [], [
    {
      number: 99,
      title: "feat: browser PR evidence",
      url: "https://github.com/example/repo/pull/99",
      state: "OPEN",
      reviewDecision: "APPROVED",
      statusCheckRollup: [{ name: "ci/e2e", conclusion: "SUCCESS" }],
    },
  ]);
  const server = await startServer(t, cwd, ghEnv);
  const { id } = await createReviewRequirement(server.url);

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });

  await page.goto(server.url, { waitUntil: "networkidle" });
  await page.locator(`#requirement-list [data-requirement-id="${id}"]`).click();

  await page.click("#pr-evidence");
  await page.waitForSelector("#pr-dialog[open]");
  await page.fill("#pr-number", "99");
  await page.click("#confirm-pr");
  await page.locator("#pr-dialog").waitFor({ state: "hidden" });

  const prCard = page.locator('[data-evidence-type="github-pr"]');
  await prCard.waitFor();
  const text = await prCard.textContent();
  assert.match(text || "", /远程平台 PR/);
  assert.match(text || "", /#99/);
  assert.match(text || "", /pass/);
});
