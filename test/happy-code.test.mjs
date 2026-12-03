import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const serverScript = fileURLToPath(new URL("../skills/happy-code/server.mjs", import.meta.url));

function runPatch(cwd, patch) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [serverScript, "patch"], { cwd, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (c) => { out += String(c); });
    child.stderr.on("data", (c) => { err += String(c); });
    child.once("close", (code) => code === 0 ? resolve(JSON.parse(out)) : reject(new Error(err || `exit ${code}`)));
    child.stdin.end(JSON.stringify(patch));
  });
}

async function startProjectServer(cwd) {
  const child = spawn(process.execPath, [serverScript, "serve", "--port", "0"], { cwd, stdio: ["ignore", "pipe", "pipe"] });
  const info = await new Promise((resolve, reject) => {
    let out = "";
    child.stdout.on("data", (c) => {
      out += String(c);
      const nl = out.indexOf("\n");
      if (nl !== -1) resolve(JSON.parse(out.slice(0, nl)));
    });
    child.once("error", reject);
  });
  return { ...info, stop: () => child.kill("SIGKILL") };
}

test("三栏极简工作台支持项目级数据、左栏增删改、中栏四阶段编辑与批准唤醒 wait、右栏状态与深浅色切换", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "vibe-req-"));
  let server;
  let waitProc;
  let browser;
  try {
    const patched = await runPatch(cwd, {
      project: "个人成长系统",
      activeId: "req-1",
      requirements: [
        {
          id: "req-1",
          title: "每日习惯打卡",
          stage: "grill",
          questions: [
            {
              id: "q1",
              round: 1,
              title: "首版聚焦哪个核心模块？",
              body: "选择最优先落地的场景。",
              options: [
                { k: "A", text: "每日习惯打卡 + 复盘" },
                { k: "B", text: "长期知识库管理" },
              ],
              rec: { option: "A", why: "每日反馈闭环最快。" },
            },
          ],
          requirement: "## 目标\n每天记录 **习惯打卡** 与 `复盘` <script>window.__xss=1</script>\n\n| 模块 | 状态 |\n| --- | --- |\n| 打卡 | **完成** |\n| 复盘 | `计划中` |",
          design: "## 设计\n本地 JSON 存储",
          plan: "## 计划\n1. 页面\n2. 存储",
          tasks: [{ id: "t-1", title: "搭建列表", status: "doing" }],
          thread: [{ who: "agent", stage: "requirement", text: "初版需求已写好，请审阅。" }],
        },
      ],
    });
    assert.equal(patched.ok, true);
    assert.equal(patched.requirements, 1);

    server = await startProjectServer(cwd);
    waitProc = spawn(process.execPath, [serverScript, "wait", "--message", "等待你在页面审阅", "--timeout", "15000"], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let waitOut = "";
    waitProc.stdout.on("data", (c) => { waitOut += String(c); });

    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });

    await page.goto(server.url, { waitUntil: "networkidle" });
    await page.waitForFunction(() => document.querySelector("#agent-card")?.getAttribute("data-status") === "waiting");
    assert.match(await page.locator("#agent-status-text").textContent() || "", /等待你的反馈/);

    await page.click("#toggle-theme");
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "light");

    await page.click('[data-tab="grill"]');
    await page.click('[data-q-option="q1:A"]');
    // 验证聚焦补充输入框并跨过 1 秒轮询后，光标不会丢失且可正常输入
    await page.locator('[data-q-note="q1"]').click();
    await page.waitForTimeout(1200);
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-q-note")), "q1");
    await page.keyboard.type("加上每周复盘");
    await page.click("#approve-stage");

    const code = await new Promise((resolve) => waitProc.once("close", resolve));
    assert.equal(code, 0);
    const result = JSON.parse(waitOut);
    assert.equal(result.latest.kind, "grill.finish");
    assert.equal(result.latest.id, "req-1");
    assert.equal(result.latest.answers[0].option, "A");
    assert.equal(result.latest.answers[0].text, "加上每周复盘");

    await page.click('[data-tab="tasks"]');
    await page.fill("#task-new-title", "补充复盘统计");
    await page.click("#task-add-form button[type='submit']");
    assert.equal(await page.locator(".task-row").count(), 2);

    // 切到 1. 需求：默认展示 Markdown 渲染预览且防 XSS，点编辑切到文本框
    await page.click('[data-tab="requirement"]');
    assert.equal(await page.locator("#doc-preview h2").textContent(), "目标");
    assert.equal(await page.locator("#doc-preview strong").first().textContent(), "习惯打卡");
    assert.equal(await page.locator("#doc-preview code").first().textContent(), "复盘");
    assert.equal(await page.locator("#doc-preview table th").count(), 2);
    assert.equal(await page.locator("#doc-preview table tbody tr").count(), 2);
    assert.equal(await page.evaluate(() => Boolean(/** @type {any} */ (window).__xss)), false);
    await page.click("#toggle-edit-mode");
    assert.equal(await page.locator("#doc-editor").isVisible(), true);
  } finally {
    if (browser) await browser.close();
    if (waitProc) waitProc.kill("SIGKILL");
    if (server) server.stop();
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
