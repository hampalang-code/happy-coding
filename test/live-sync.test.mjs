import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "@playwright/test";
import { api, makeTempRepo, startServer } from "./helpers.mjs";

test("外部合法 Markdown 编辑经去抖后实时刷新当前队列和详情", { timeout: 30_000 }, async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const created = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "初始标题", problem: "外部编辑必须在不刷新页面的情况下出现。" }),
  });
  const id = created.body.requirement.id;
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(server.url);
  await page.getByRole("heading", { name: "初始标题", exact: true }).waitFor();
  let navigations = 0;
  page.on("framenavigated", () => { navigations += 1; });

  const requirementPath = join(cwd, ".requirements", "requirements", `${id}.md`);
  const source = await readFile(requirementPath, "utf8");
  const edited = source
    .replace('title: "初始标题"', 'title: "外部修订标题"')
    .replace("revision: 1", "revision: 2")
    .replace(/updatedAt: ".*"/, 'updatedAt: "2026-01-02T00:00:00.000Z"')
    .replace("# 初始标题", "# 外部修订标题");
  await writeFile(requirementPath, edited, "utf8");

  await page.getByRole("heading", { name: "外部修订标题", exact: true }).waitFor();
  assert.equal(await page.getByTestId("revision").textContent(), "2");
  assert.match(await page.locator('#requirement-list [data-requirement-id="REQ-0001"]').textContent(), /外部修订标题/);
  assert.equal(navigations, 0);
});
