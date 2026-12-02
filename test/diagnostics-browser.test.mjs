import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "@playwright/test";
import { api, makeTempRepo, startServer } from "./helpers.mjs";

test("HTML 展示可恢复诊断，并在外部修订时保留编辑输入与提交冲突", { timeout: 30_000 }, async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const first = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "有效需求", problem: "外部修订不能覆盖浏览器输入。" }),
  });
  const second = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "待损坏需求", problem: "该文件将被外部写坏再修复。" }),
  });
  const validId = first.body.requirement.id;
  const invalidId = second.body.requirement.id;
  const invalidPath = join(cwd, ".requirements", "requirements", `${invalidId}.md`);
  const validInvalidSource = await readFile(invalidPath, "utf8");
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(server.url);
  await page.getByRole("heading", { name: "有效需求", exact: true }).waitFor();

  await writeFile(invalidPath, validInvalidSource.replace("state: inbox", "state: broken"), "utf8");
  await page.locator("#diagnostics-panel").waitFor();
  assert.match(await page.locator("#diagnostics-summary").textContent(), /事实源问题/);
  await page.locator("#diagnostics-summary").click();
  await page.getByText("INVALID_STATE", { exact: true }).waitFor();
  await writeFile(invalidPath, validInvalidSource, "utf8");
  await page.locator("#diagnostics-panel").waitFor({ state: "hidden" });

  const validPath = join(cwd, ".requirements", "requirements", `${validId}.md`);
  const validSource = await readFile(validPath, "utf8");
  await page.getByRole("button", { name: "编辑需求", exact: true }).click();
  const editForm = page.getByRole("form", { name: "编辑需求", exact: true });
  await editForm.getByLabel("需求标题").fill("浏览器尚未合并的输入");
  await writeFile(validPath, validSource.replace('title: "有效需求"', 'title: "外部新标题"').replace("revision: 1", "revision: 2").replace(/updatedAt: ".*"/, 'updatedAt: "2026-01-02T00:00:00.000Z"').replace("# 有效需求", "# 外部新标题"), "utf8");
  await page.getByRole("heading", { name: "外部新标题", exact: true }).waitFor();
  assert.equal(await editForm.getByLabel("需求标题").inputValue(), "浏览器尚未合并的输入");
  await editForm.getByRole("button", { name: "保存修改", exact: true }).click();
  await page.getByText(/保存失败：需求已被其他入口更新/).waitFor();
  assert.equal(await editForm.getByLabel("需求标题").inputValue(), "浏览器尚未合并的输入");
});
