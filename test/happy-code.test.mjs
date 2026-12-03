import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { appendFile, copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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

test("三栏工作台：多轮访谈用单一主按钮逐轮发送、收敛后才高亮生成需求，并覆盖左栏增删改、文档渲染、任务清单、右栏状态与深浅色切换", async () => {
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
    // One round at a time: the agent blocks in `wait`, and the promise settles with what the page sent.
    const startWait = () => {
      waitProc = spawn(process.execPath, [serverScript, "wait", "--message", "等待你在页面回答", "--timeout", "15000"], {
        cwd,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      waitProc.stdout.on("data", (c) => { out += String(c); });
      const done = new Promise((resolve, reject) => {
        waitProc.once("close", (code) => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error(`wait exited with ${code}`))));
      });
      // A wait still pending when the test fails is killed in cleanup; that must not mask the real error.
      done.catch(() => {});
      return done;
    };
    const round1Done = startWait();

    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    // The page polls inside a try/catch, so a script error would otherwise fail silently.
    const pageErrors = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto(server.url, { waitUntil: "networkidle" });
    await page.waitForFunction(() => document.querySelector("#agent-card")?.getAttribute("data-status") === "waiting", null, { timeout: 8000 });
    assert.deepEqual(pageErrors, []);
    assert.match(await page.locator("#agent-status-text").textContent() || "", /等待你的反馈/);

    await page.click("#toggle-theme");
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "light");

    await page.click('[data-tab="grill"]');
    // 访谈只有一个主提交按钮；收敛前“生成需求”只是低调的次要按钮
    assert.equal(await page.locator("#grill-send").getAttribute("class"), "btn primary");
    assert.match(await page.locator("#grill-send").textContent(), /已作答 0 题/);
    assert.equal(await page.locator("#grill-finish").textContent(), "提前生成需求");
    assert.equal(await page.locator("#grill-finish").getAttribute("class"), "btn ghost");

    // 第 1 轮：作答后用主按钮发送
    await page.click('[data-q-option="q1:A"]');
    assert.match(await page.locator("#grill-send").textContent(), /已作答 1 题/);
    // 验证聚焦补充输入框并跨过 1 秒轮询后，光标不会丢失且可正常输入
    await page.locator('[data-q-note="q1"]').click();
    await page.waitForTimeout(1200);
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-q-note")), "q1");
    await page.keyboard.type("加上每周复盘");
    await page.click("#grill-send");

    const round1 = await round1Done;
    assert.equal(round1.latest.kind, "grill.send");
    assert.deepEqual(round1.latest.answers, [{ id: "q1", option: "A", text: "加上每周复盘" }]);
    assert.equal(round1.handledThrough, 1);
    // 发送后回答留在卡片上并标为“已发送”，而不是立刻清空
    await page.waitForFunction(() => document.querySelector('[data-question-id="q1"]')?.textContent?.includes("已发送"));
    assert.equal(await page.locator('[data-q-option="q1:A"]').getAttribute("class"), "q-opt selected");

    // Agent 处理第 1 轮：标记已答，并展开第 2 轮问题，而不是直接进入下一个流程
    await runPatch(cwd, {
      agent: { status: "waiting", message: "请回答第 2 轮问题", handled: round1.handledThrough },
      requirements: [{
        id: "req-1",
        questions: [
          { id: "q1", status: "answered", answer: { option: "A", text: "加上每周复盘" } },
          {
            id: "q2",
            round: 2,
            title: "复盘按什么周期触发？",
            body: "决定提醒节奏。",
            options: [{ k: "A", text: "每周日晚上" }, { k: "B", text: "每月 1 号" }],
            rec: { option: "A", why: "周期短，反馈更及时。" },
          },
        ],
      }],
    });
    const round2Done = startWait();
    await page.waitForSelector('[data-question-id="q2"]');
    assert.match(await page.locator("#grill-progress").textContent(), /第 2 轮 · 已答 1 \/ 共 2 题/);
    assert.match(await page.locator(".round-divider").nth(1).textContent(), /第 2 轮/);
    assert.match(await page.locator('[data-question-id="q1"]').textContent(), /已确认/);
    assert.equal(await page.locator('[data-q-option="q1:A"]').getAttribute("class"), "q-opt selected");
    // 第 1 轮的回答只存在于 events.jsonl，由服务端合并进对话后仍留在右侧
    assert.equal(await page.locator("#thread-list .msg.user").count(), 1);
    assert.match(await page.locator("#thread-list .msg.user").textContent(), /Q1 A：加上每周复盘/);
    assert.equal(await page.locator("#grill-finish").textContent(), "提前生成需求");

    // 第 2 轮
    await page.click('[data-q-option="q2:A"]');
    await page.click("#grill-send");
    const round2 = await round2Done;
    assert.equal(round2.latest.kind, "grill.send");
    assert.equal(round2.latest.answers[0].id, "q2");
    assert.equal(round2.latest.answers[0].option, "A");
    assert.equal(round2.handledThrough, 2);

    // 设计树问完后 Agent 标记收敛，页面才高亮“确认并生成需求”
    await runPatch(cwd, {
      agent: { status: "waiting", message: "所有关键问题已收敛，可以生成需求", handled: round2.handledThrough },
      requirements: [{ id: "req-1", grillReady: true, questions: [{ id: "q2", status: "answered", answer: { option: "A" } }] }],
    });
    const round3Done = startWait();
    await page.waitForFunction(() => document.querySelector("#grill-finish")?.textContent === "确认并生成需求");
    assert.equal(await page.locator("#grill-finish").getAttribute("class"), "btn ok");
    await page.click("#grill-finish");
    const round3 = await round3Done;
    assert.equal(round3.latest.kind, "grill.finish");
    assert.equal(round3.handledThrough, 3);
    await page.waitForFunction(() => document.querySelectorAll("#thread-list .msg.user").length === 3);

    await page.click('[data-tab="tasks"]');
    await page.fill("#task-new-title", "补充复盘统计");
    await page.click("#task-add-form button[type='submit']");
    assert.equal(await page.locator(".task-row").count(), 2);
    // 任务面板用自己的按钮把清单同步给 Agent
    await runPatch(cwd, { agent: { handled: round3.handledThrough } });
    const tasksDone = startWait();
    await page.click("#tasks-send");
    const tasksSent = await tasksDone;
    assert.equal(tasksSent.latest.kind, "stage.send");
    assert.equal(tasksSent.latest.stage, "tasks");
    assert.equal(tasksSent.latest.tasks.length, 2);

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
    // 文档面板用自己的按钮批准当前阶段
    await runPatch(cwd, { agent: { handled: tasksSent.handledThrough } });
    const approveDone = startWait();
    await page.click("#doc-approve");
    const approved = await approveDone;
    assert.equal(approved.latest.kind, "stage.approve");
    assert.equal(approved.latest.stage, "requirement");
    await page.waitForFunction(() => document.querySelector("#thread-list")?.textContent?.includes("已批准"));
    assert.deepEqual(pageErrors, []);
  } finally {
    if (browser) await browser.close();
    if (waitProc) waitProc.kill("SIGKILL");
    if (server) server.stop();
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("ensure 复用同一版本的服务；server.mjs 更新后替换旧进程，而不是继续运行旧代码", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "happy-code-project-"));
  const skillDir = await mkdtemp(join(tmpdir(), "happy-code-skill-"));
  const skillRoot = dirname(serverScript);
  const script = join(skillDir, "server.mjs");
  const spawned = [];
  try {
    // A private copy of the skill, so "updating server.mjs" does not touch the real one.
    await copyFile(join(skillRoot, "server.mjs"), script);
    await copyFile(join(skillRoot, "index.html"), join(skillDir, "index.html"));
    const ensure = async () => {
      const out = await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [script, "ensure"], { cwd, stdio: ["ignore", "pipe", "pipe"] });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (c) => { stdout += String(c); });
        child.stderr.on("data", (c) => { stderr += String(c); });
        child.once("close", (code) => (code === 0 ? resolve(stdout) : reject(new Error(stderr || `ensure exited with ${code}`))));
      });
      const info = JSON.parse(out);
      if (info.pid) spawned.push(info.pid);
      return info;
    };
    const health = async (url) => (await fetch(`${url}/api/health`)).json();

    const first = await ensure();
    assert.equal(first.started, true);
    const healthBefore = await health(first.url);

    const second = await ensure();
    assert.equal(second.started, false);
    assert.equal(second.pid, first.pid);

    await appendFile(script, "\n// a newer version of the skill\n");
    const third = await ensure();
    assert.equal(third.started, true);
    assert.equal(third.restarted, true);
    assert.notEqual(third.pid, first.pid);
    assert.notEqual((await health(third.url)).build, healthBefore.build);
    assert.throws(() => process.kill(first.pid, 0));
  } finally {
    for (const pid of spawned) {
      try { process.kill(pid); } catch { /* already gone */ }
    }
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    await rm(skillDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
