import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { chromium } from "@playwright/test";
import { api, makeTempRepo, startServer } from "./helpers.mjs";
import { makeFakeGithub } from "./github-helpers.mjs";

test("用户在 HTML 工作台预览脱敏差异、发布到 GitHub 并处理远程漂移", async (t) => {
  const cwd = await makeTempRepo(t);
  const ghEnv = await makeFakeGithub(t, []);
  const server = await startServer(t, cwd, ghEnv);
  const created = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({
      title: "HTML 发布测试",
      problem: "包含敏感密钥 ghp_abcdef1234567890abcdef1234567890 需要脱敏。",
    }),
  });
  const id = created.body.requirement.id;

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });

  await page.goto(server.url, { waitUntil: "networkidle" });
  await page.locator(`#requirement-list [data-requirement-id="${id}"]`).click();

  await page.click("#publish-github");
  await page.waitForSelector("#publish-dialog[open]");
  await page.waitForFunction(() => (document.querySelector("#publish-preview")?.textContent || "").includes("HTML 发布测试"));
  assert.doesNotMatch(await page.locator("#publish-preview").textContent() || "", /ghp_abcdef/);
  assert.match(await page.locator("#publish-sensitive").textContent() || "", /脱敏/);

  await page.click("#confirm-publish");
  await page.locator("#publish-dialog").waitFor({ state: "hidden" });
  await page.waitForFunction(() => (document.querySelector("#remote-link")?.textContent || "").includes("#100"));

  // 外部修改远程 Issue，触发漂移
  const fixture = JSON.parse(await readFile(ghEnv.FAKE_GH_FIXTURE, "utf8"));
  fixture.issues[0].body += "\n外部漂移修改";
  await writeFile(ghEnv.FAKE_GH_FIXTURE, JSON.stringify(fixture), "utf8");

  await page.click("#publish-github");
  await page.waitForSelector("#publish-drift:not([hidden])");
  await page.check("#publish-overwrite-drift");
  await page.click("#confirm-publish");
  await page.locator("#publish-dialog").waitFor({ state: "hidden" });
  const afterFixture = JSON.parse(await readFile(ghEnv.FAKE_GH_FIXTURE, "utf8"));
  assert.doesNotMatch(afterFixture.issues[0].body, /外部漂移修改/);
});
