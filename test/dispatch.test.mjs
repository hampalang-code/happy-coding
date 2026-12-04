import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { gitProject, openPage, postEvent, runCli, runGit, runPatch, show, startProjectServer, tempProject } from "./harness.mjs";

const BRANCH = "happy-code/req-1/t-1";
const worktreeOf = (cwd, task, req = "req-1") => join(cwd, ".happy-code", "worktrees", `${req}-${task}`);
const readFileUtf8 = (file) => readFile(file, "utf8");

/** A git project whose requirement is in Implement, approved for subagents with an automatic start. */
async function subagentProject(t, { start = "auto" } = {}) {
  const cwd = await gitProject(t, "happy-code-dispatch-");
  await runPatch(cwd, {
    requirements: [{
      id: "req-1",
      title: "每日习惯打卡",
      stage: "implement",
      tasks: [
        { id: "t-1", title: "搭建列表", status: "todo" },
        { id: "t-2", title: "记录打卡", status: "todo", dependsOn: ["t-1"] },
      ],
    }],
  });
  const server = await startProjectServer(cwd, t);
  await postEvent(server.url, { kind: "stage.approve", id: "req-1", stage: "tasks", executor: "subagent", start, tasks: [] });
  return cwd;
}

/** The project's test command, as a stand-in, kept outside the project so it adds nothing to its status:
 * it exits with the code given for where it runs, and notes where that was. */
async function writeFakeTest(t) {
  const dir = await tempProject(t, "happy-code-dispatch-tools-");
  const file = join(dir, "fake-test.mjs");
  await writeFile(file, [
    "import { appendFileSync } from 'node:fs';",
    "const [inWorktree, inMain, log] = process.argv.slice(2);",
    "const place = process.cwd().includes('worktrees') ? 'worktree' : 'main';",
    "appendFileSync(log, place + String.fromCharCode(10));",
    "process.exit(Number(place === 'worktree' ? inWorktree : inMain));",
    "",
  ].join("\n"), "utf8");
  return { file, log: join(dir, "test-runs.log") };
}

/** What a subagent leaves behind: a change committed on its branch. */
async function commitInWorktree(cwd, content) {
  const worktree = worktreeOf(cwd, "t-1");
  await writeFile(join(worktree, "app.txt"), content, "utf8");
  await runGit(worktree, ["add", "app.txt"]);
  await runGit(worktree, ["-c", "commit.gpgsign=false", "commit", "-m", "wip"]);
}

const land = (cwd, fake, inWorktree = "0", inMain = "0") => runCli(cwd, ["land", "req-1", "t-1", "--", process.execPath, fake.file, inWorktree, inMain, fake.log]);

/** The task's dispatch-related fields, without the ones it does not have. */
const taskView = (task) => Object.fromEntries(Object.entries({
  status: task.status, redo: task.redo, by: task.by, isolated: task.isolated, tdd: task.tdd, worktree: task.worktree,
}).filter(([, value]) => value !== undefined));

/** What git holds after a landing that left nothing behind: one worktree, no branch, no directory. */
async function nothingLeft(cwd) {
  return {
    worktrees: (await runGit(cwd, ["worktree", "list"])).trim().split("\n").length,
    branch: (await runGit(cwd, ["branch", "--list", "--format=%(refname:short)", BRANCH])).trim(),
    directory: existsSync(worktreeOf(cwd, "t-1")),
  };
}

const NOTHING_LEFT = { worktrees: 1, branch: "", directory: false };

/** A dispatch that must be refused: it exits 1 with that message, and changes nothing. */
async function dispatchRefused(cwd, pattern) {
  const before = await show(cwd, "req-1");
  await assert.rejects(runCli(cwd, ["dispatch", "req-1", "t-1"]), (err) => err.exitCode === 1 && pattern.test(err.message));
  assert.deepEqual(await show(cwd, "req-1"), before);
}

/** A landing that fails on its own: it exits 2 with that message, leaves nothing, and hands the task back to be redone. */
async function landingFails(t, arrange, pattern, commits = "1") {
  const cwd = await subagentProject(t);
  const fake = await writeFakeTest(t);
  await runCli(cwd, ["dispatch", "req-1", "t-1"]);
  await arrange(cwd, fake);

  await assert.rejects(land(cwd, fake, ...(pattern.exit ?? [])), (err) => err.exitCode === 2 && pattern.message.test(err.message));

  assert.deepEqual({
    task: taskView((await show(cwd, "req-1")).tasks[0]),
    commits: (await runGit(cwd, ["rev-list", "--count", "HEAD"])).trim(),
    staged: (await runGit(cwd, ["diff", "--cached", "--name-only"])).trim(),
    ...(await nothingLeft(cwd)),
  }, { task: { status: "todo", redo: true }, commits, staged: "", ...NOTHING_LEFT });
  return cwd;
}

// ---- 派发 ----

test("派发：任务变为进行中，记下由 subagent 实现、已隔离，以及分支与基点", async (t) => {
  const cwd = await subagentProject(t);
  const base = (await runGit(cwd, ["rev-parse", "HEAD"])).trim();

  await runCli(cwd, ["dispatch", "req-1", "t-1"]);

  assert.deepEqual(taskView((await show(cwd, "req-1")).tasks[0]), { status: "doing", by: "subagent", isolated: true, worktree: { branch: BRANCH, base } });
});

test("派发：输出 worktree 路径、分支和基点", async (t) => {
  const cwd = await subagentProject(t);
  const base = (await runGit(cwd, ["rev-parse", "HEAD"])).trim();

  const out = JSON.parse(await runCli(cwd, ["dispatch", "req-1", "t-1"]));

  assert.deepEqual(out, { worktree: worktreeOf(cwd, "t-1"), branch: BRANCH, base });
});

test("派发：分支与 worktree 从当前 HEAD 创建", async (t) => {
  const cwd = await subagentProject(t);
  const base = (await runGit(cwd, ["rev-parse", "HEAD"])).trim();
  await runCli(cwd, ["dispatch", "req-1", "t-1"]);
  const worktree = worktreeOf(cwd, "t-1");

  assert.deepEqual(
    { branch: (await runGit(worktree, ["rev-parse", "--abbrev-ref", "HEAD"])).trim(), head: (await runGit(worktree, ["rev-parse", "HEAD"])).trim(), file: await readFileUtf8(join(worktree, "app.txt")) },
    { branch: BRANCH, head: base, file: "v1\n" },
  );
});

test("派发的前置检查：需求不在 implement 阶段", async (t) => {
  const cwd = await subagentProject(t);
  await runPatch(cwd, { requirements: [{ id: "req-1", stage: "tasks" }] });
  await dispatchRefused(cwd, /not in the implement stage/);
});

test("派发的前置检查：任务不是待办", async (t) => {
  const cwd = await subagentProject(t);
  await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-1", status: "doing" }] }] });
  await dispatchRefused(cwd, /t-1 is not todo/);
});

test("派发的前置检查：任务指派给了主 agent", async (t) => {
  const cwd = await subagentProject(t);
  await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-1", assignee: "main" }] }] });
  await dispatchRefused(cwd, /t-1 is assigned to the main agent/);
});

test("派发的前置检查：手动开始的需求还没开始", async (t) => {
  const cwd = await subagentProject(t, { start: "manual" });
  await dispatchRefused(cwd, /waiting for the user to start/);
});

test("派发的前置检查：依赖的任务还没完成", async (t) => {
  const cwd = await subagentProject(t);
  const before = await show(cwd, "req-1");
  await assert.rejects(runCli(cwd, ["dispatch", "req-1", "t-2"]), (err) => err.exitCode === 1 && /waits for t-1 to be done/.test(err.message));
  assert.deepEqual(await show(cwd, "req-1"), before);
});

test("派发的前置检查：项目不是 git 仓库，错误信息指明降级路径", async (t) => {
  const cwd = await tempProject(t, "happy-code-dispatch-");
  await runPatch(cwd, { requirements: [{ id: "req-1", title: "每日习惯打卡", stage: "implement", tasks: [{ id: "t-1", title: "搭建列表", status: "todo" }] }] });
  const server = await startProjectServer(cwd, t);
  await postEvent(server.url, { kind: "stage.approve", id: "req-1", stage: "tasks", executor: "subagent", tasks: [] });
  const before = await show(cwd, "req-1");
  await assert.rejects(runCli(cwd, ["dispatch", "req-1", "t-1"]), (err) => err.exitCode === 1 && /Not a git repository[\s\S]*degraded path[\s\S]*isolated/.test(err.message));
  assert.deepEqual(await show(cwd, "req-1"), before);
});

test("派发的前置检查：git 仓库还没有提交", async (t) => {
  const cwd = await tempProject(t, "happy-code-dispatch-");
  await runGit(cwd, ["init", "-b", "main"]);
  await runPatch(cwd, { requirements: [{ id: "req-1", title: "每日习惯打卡", stage: "implement", tasks: [{ id: "t-1", title: "搭建列表", status: "todo" }] }] });
  const server = await startProjectServer(cwd, t);
  await postEvent(server.url, { kind: "stage.approve", id: "req-1", stage: "tasks", executor: "subagent", tasks: [] });
  await dispatchRefused(cwd, /Not a git repository/);
});

test("派发的前置检查：同一任务有残留的 worktree", async (t) => {
  const cwd = await subagentProject(t);
  await mkdir(worktreeOf(cwd, "t-1"), { recursive: true });
  await dispatchRefused(cwd, /t-1 still has a worktree or branch/);
});

test("派发的前置检查：同一任务有残留的分支", async (t) => {
  const cwd = await subagentProject(t);
  await runGit(cwd, ["branch", BRANCH]);
  await dispatchRefused(cwd, /t-1 still has a worktree or branch/);
});

// ---- 收尾：成功 ----

test("收尾成功：当前分支上多出一个提交，信息是任务编号和标题", async (t) => {
  const cwd = await subagentProject(t);
  const fake = await writeFakeTest(t);
  await runCli(cwd, ["dispatch", "req-1", "t-1"]);
  await commitInWorktree(cwd, "v2 by subagent\n");

  await land(cwd, fake);

  assert.deepEqual({ log: (await runGit(cwd, ["log", "--format=%s"])).trim().split("\n"), content: await readFileUtf8(join(cwd, "app.txt")) }, { log: ["t-1: 搭建列表", "init"], content: "v2 by subagent\n" });
});

test("收尾成功：worktree 和分支被删除", async (t) => {
  const cwd = await subagentProject(t);
  const fake = await writeFakeTest(t);
  await runCli(cwd, ["dispatch", "req-1", "t-1"]);
  await commitInWorktree(cwd, "v2 by subagent\n");

  await land(cwd, fake);

  assert.deepEqual(await nothingLeft(cwd), NOTHING_LEFT);
});

test("收尾成功：任务变为已完成、测试通过", async (t) => {
  const cwd = await subagentProject(t);
  const fake = await writeFakeTest(t);
  await runCli(cwd, ["dispatch", "req-1", "t-1"]);
  await commitInWorktree(cwd, "v2 by subagent\n");

  await land(cwd, fake);

  assert.deepEqual(taskView((await show(cwd, "req-1")).tasks[0]), { status: "done", tdd: "green", by: "subagent", isolated: true });
});

test("收尾成功：测试在 worktree 和主工作区里各跑一次", async (t) => {
  const cwd = await subagentProject(t);
  const fake = await writeFakeTest(t);
  await runCli(cwd, ["dispatch", "req-1", "t-1"]);
  await commitInWorktree(cwd, "v2 by subagent\n");

  await land(cwd, fake);

  assert.deepEqual((await readFileUtf8(fake.log)).trim().split("\n"), ["worktree", "main"]);
});

test("收尾成功：用户与合并无关的未提交文件原样保留，不在那个提交里", async (t) => {
  const cwd = await subagentProject(t);
  const fake = await writeFakeTest(t);
  await writeFile(join(cwd, "notes.txt"), "my notes\n", "utf8");
  await writeFile(join(cwd, ".gitignore"), ".happy-code/\n.env\n", "utf8");
  await runCli(cwd, ["dispatch", "req-1", "t-1"]);
  await commitInWorktree(cwd, "v2 by subagent\n");

  await land(cwd, fake);

  assert.deepEqual({
    notes: await readFileUtf8(join(cwd, "notes.txt")),
    gitignore: await readFileUtf8(join(cwd, ".gitignore")),
    // Not trimmed: the leading column of a status line is the index, and its space means "not staged".
    status: (await runGit(cwd, ["status", "--porcelain"])).split("\n").filter(Boolean).sort(),
    committed: (await runGit(cwd, ["show", "--name-only", "--format=", "HEAD"])).trim().split("\n"),
  }, { notes: "my notes\n", gitignore: ".happy-code/\n.env\n", status: [" M .gitignore", "?? notes.txt"], committed: ["app.txt"] });
});

// ---- 收尾：失败 ----

test("收尾失败：分支上没有提交", async (t) => {
  await landingFails(t, () => {}, { message: /no new commit/ });
});

test("收尾失败：worktree 不干净", async (t) => {
  await landingFails(t, (cwd) => writeFile(join(worktreeOf(cwd, "t-1"), "app.txt"), "uncommitted\n", "utf8"), { message: /not clean/ });
});

test("收尾失败：worktree 里测试不过", async (t) => {
  await landingFails(t, (cwd) => commitInWorktree(cwd, "v2 by subagent\n"), { message: /tests failed in the worktree/, exit: ["1", "0"] });
});

test("收尾失败：主工作区里测试不过", async (t) => {
  await landingFails(t, (cwd) => commitInWorktree(cwd, "v2 by subagent\n"), { message: /tests failed in the main workspace/, exit: ["0", "1"] });
});

test("收尾失败：合并冲突，当前分支上只留下它自己的提交", async (t) => {
  const cwd = await landingFails(t, async (project) => {
    await writeFile(join(project, "app.txt"), "v1 changed on main\n", "utf8");
    await runGit(project, ["add", "app.txt"]);
    await runGit(project, ["-c", "commit.gpgsign=false", "commit", "-m", "on main"]);
    await commitInWorktree(project, "v1 changed by subagent\n");
  }, { message: /merge conflict/ }, "2");

  assert.deepEqual({ log: (await runGit(cwd, ["log", "--format=%s"])).trim().split("\n"), app: await readFileUtf8(join(cwd, "app.txt")) }, { log: ["on main", "init"], app: "v1 changed on main\n" });
});

test("收尾失败：回滚分支新增的文件时，连带它带来的空目录一起清掉", async (t) => {
  const cwd = await subagentProject(t);
  const fake = await writeFakeTest(t);
  await runCli(cwd, ["dispatch", "req-1", "t-1"]);
  const worktree = worktreeOf(cwd, "t-1");
  await mkdir(join(worktree, "notes", "deep"), { recursive: true });
  await writeFile(join(worktree, "notes", "deep", "new.txt"), "added by subagent\n", "utf8");
  await runGit(worktree, ["add", "notes"]);
  await runGit(worktree, ["-c", "commit.gpgsign=false", "commit", "-m", "adds a file"]);

  await assert.rejects(land(cwd, fake, "0", "1"), (err) => err.exitCode === 2 && /tests failed in the main workspace/.test(err.message));

  assert.deepEqual({ added: existsSync(join(cwd, "notes", "deep", "new.txt")), dirs: existsSync(join(cwd, "notes")) }, { added: false, dirs: false });
});

test("收尾失败：分支上只有空提交时按收尾失败处理，用户无关的未提交改动不受牵连", async (t) => {
  const cwd = await subagentProject(t);
  const fake = await writeFakeTest(t);
  await runCli(cwd, ["dispatch", "req-1", "t-1"]);
  await runGit(worktreeOf(cwd, "t-1"), ["-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "empty"]);
  await writeFile(join(cwd, "notes.txt"), "my notes\n", "utf8");

  await assert.rejects(land(cwd, fake), (err) => err.exitCode === 2 && /changes no files/.test(err.message));

  assert.deepEqual({
    task: taskView((await show(cwd, "req-1")).tasks[0]),
    commits: (await runGit(cwd, ["log", "--format=%s"])).trim(),
    notes: await readFileUtf8(join(cwd, "notes.txt")),
    staged: (await runGit(cwd, ["diff", "--cached", "--name-only"])).trim(),
  }, { task: { status: "todo", redo: true }, commits: "init", notes: "my notes\n", staged: "" });
});

test("两条需求下的同名任务各有自己的 worktree，对其中一条调用 fail 不影响另一条", async (t) => {
  const cwd = await subagentProject(t);
  const server = await startProjectServer(cwd, t);
  await runPatch(cwd, {
    requirements: [{ id: "req-2", title: "另一条需求", stage: "implement", tasks: [{ id: "t-1", title: "同名任务", status: "todo" }] }],
  });
  await postEvent(server.url, { kind: "stage.approve", id: "req-2", stage: "tasks", executor: "subagent", tasks: [] });
  await runCli(cwd, ["dispatch", "req-1", "t-1"]);
  await runCli(cwd, ["dispatch", "req-2", "t-1"]);

  await runCli(cwd, ["fail", "req-1", "t-1"]);

  const other = (await show(cwd, "req-2")).tasks[0];
  assert.deepEqual({
    directory: existsSync(worktreeOf(cwd, "t-1", "req-2")),
    branch: (await runGit(cwd, ["branch", "--list", "--format=%(refname:short)", "happy-code/req-2/t-1"])).trim(),
    task: { status: other.status, by: other.by, isolated: other.isolated },
  }, { directory: true, branch: "happy-code/req-2/t-1", task: { status: "doing", by: "subagent", isolated: true } });
});

test("land 的测试命令里带 --dir 时，不会被当成 server.mjs 自己的参数", async (t) => {
  const cwd = await subagentProject(t);
  const fake = await writeFakeTest(t);
  await runCli(cwd, ["dispatch", "req-1", "t-1"]);
  await commitInWorktree(cwd, "v2 by subagent\n");

  await runCli(cwd, ["land", "req-1", "t-1", "--", process.execPath, fake.file, "0", "0", fake.log, "--dir", "elsewhere"]);

  assert.equal(taskView((await show(cwd, "req-1")).tasks[0]).status, "done");
});

// ---- 失败命令 ----

test("失败命令：清理 worktree 和分支，任务回到待办并标明重做", async (t) => {
  const cwd = await subagentProject(t);
  await runCli(cwd, ["dispatch", "req-1", "t-1"]);

  await runCli(cwd, ["fail", "req-1", "t-1"]);

  assert.deepEqual({ task: taskView((await show(cwd, "req-1")).tasks[0]), ...(await nothingLeft(cwd)) }, { task: { status: "todo", redo: true }, ...NOTHING_LEFT });
});

test("失败命令：任务没有派发过时，只是标明重做", async (t) => {
  const cwd = await subagentProject(t);

  await runCli(cwd, ["fail", "req-1", "t-1"]);

  assert.deepEqual(taskView((await show(cwd, "req-1")).tasks[0]), { status: "todo", redo: true });
});

// ---- 被用户挡住（#20）----

test("收尾被用户挡住：未提交的改动与合并的文件重叠时什么都不碰，退出码 3", async (t) => {
  const cwd = await subagentProject(t);
  const fake = await writeFakeTest(t);
  await runCli(cwd, ["dispatch", "req-1", "t-1"]);
  await commitInWorktree(cwd, "v2 by subagent\n");
  await writeFile(join(cwd, "app.txt"), "v1 with my edits\n", "utf8");

  await assert.rejects(land(cwd, fake), (err) => err.exitCode === 3 && /blocked by your uncommitted changes/.test(err.message));

  assert.deepEqual({
    app: await readFileUtf8(join(cwd, "app.txt")),
    commits: (await runGit(cwd, ["log", "--format=%s"])).trim(),
    task: taskView((await show(cwd, "req-1")).tasks[0]).status,
    ...(await nothingLeft(cwd)),
    testRuns: existsSync(fake.log),
  }, { app: "v1 with my edits\n", commits: "init", task: "doing", worktrees: 2, branch: BRANCH, directory: true, testRuns: false });
});

test("收尾被用户挡住：暂存区里已有改动时什么都不碰，退出码 3", async (t) => {
  const cwd = await subagentProject(t);
  const fake = await writeFakeTest(t);
  await runCli(cwd, ["dispatch", "req-1", "t-1"]);
  await commitInWorktree(cwd, "v2 by subagent\n");
  await writeFile(join(cwd, "staged.txt"), "staged by me\n", "utf8");
  await runGit(cwd, ["add", "staged.txt"]);

  await assert.rejects(land(cwd, fake), (err) => err.exitCode === 3 && /staged changes/.test(err.message));

  assert.deepEqual({
    staged: (await runGit(cwd, ["diff", "--cached", "--name-only"])).trim(),
    stagedContent: await readFileUtf8(join(cwd, "staged.txt")),
    task: taskView((await show(cwd, "req-1")).tasks[0]).status,
    ...(await nothingLeft(cwd)),
  }, { staged: "staged.txt", stagedContent: "staged by me\n", task: "doing", worktrees: 2, branch: BRANCH, directory: true });
});

// ---- 降级路径（#20）----

test("降级路径：不是 git 仓库时，任务由 patch 记为进行中、由 subagent 实现、未隔离", async (t) => {
  const cwd = await tempProject(t, "happy-code-dispatch-");
  await runPatch(cwd, { requirements: [{ id: "req-1", title: "每日习惯打卡", stage: "implement", tasks: [{ id: "t-1", title: "搭建列表", status: "todo" }] }] });

  await runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-1", status: "doing", by: "subagent", isolated: false }] }] });

  assert.deepEqual(taskView((await show(cwd, "req-1")).tasks[0]), { status: "doing", by: "subagent", isolated: false });
});

test("降级路径：isolated、by、redo 的取值不合法的 patch 被拒绝，且不落盘", async (t) => {
  const cwd = await tempProject(t, "happy-code-dispatch-");
  await runPatch(cwd, { requirements: [{ id: "req-1", title: "每日习惯打卡", stage: "implement", tasks: [{ id: "t-1", title: "搭建列表", status: "todo" }] }] });

  for (const fields of [{ isolated: "yes" }, { by: "robot" }, { redo: "true" }]) {
    await assert.rejects(runPatch(cwd, { requirements: [{ id: "req-1", tasks: [{ id: "t-1", ...fields }] }] }), new RegExp(`t-1: ${Object.keys(fields)[0]} must be`));
  }

  assert.deepEqual(taskView((await show(cwd, "req-1")).tasks[0]), { status: "todo" });
});

test("锁：上一个进程留下的锁文件会被接管，命令照常执行", async (t) => {
  const cwd = await tempProject(t, "happy-code-dispatch-");
  await mkdir(join(cwd, ".happy-code"), { recursive: true });
  // A pid no live process has, so the lock naming it is nobody's.
  const lock = join(cwd, ".happy-code", "lock");
  await writeFile(lock, "2147483647", "utf8");

  await runPatch(cwd, { requirements: [{ id: "req-1", title: "每日习惯打卡" }] });

  assert.deepEqual({ id: (await show(cwd, "req-1")).id, lockLeft: existsSync(lock) }, { id: "req-1", lockLeft: false });
});

test("锁：同时运行的两条命令先后落盘，谁的改动都不丢", async (t) => {
  const cwd = await tempProject(t, "happy-code-dispatch-");
  await runPatch(cwd, { requirements: [{ id: "req-1", title: "每日习惯打卡" }] });

  await Promise.all([
    runPatch(cwd, { requirements: [{ id: "req-1", title: "改过了" }] }),
    runPatch(cwd, { requirements: [{ id: "req-1", thread: [{ who: "agent", text: "另一条命令写的" }] }] }),
  ]);

  const req = await show(cwd, "req-1");
  assert.deepEqual({ title: req.title, thread: req.thread.map((item) => item.text) }, { title: "改过了", thread: ["另一条命令写的"] });
});

const readable = (file) => readFile(file, "utf8").then(() => true, () => false);

/** Waits until `condition` holds, for up to ten seconds; a condition that never holds fails the test. */
async function until(condition) {
  for (let i = 0; i < 200 && !(await condition()); i++) await delay(50);
  if (!(await condition())) throw new Error("Gave up waiting");
}

/**
 * Another program holds `lock` open without sharing for a while, the way one that is looking at
 * the file does: nobody can read or delete it until it lets go. Resolves once it does hold it.
 */
async function holdOpen(t, lock, ms) {
  const holder = spawn("powershell", ["-NoProfile", "-Command",
    `$f = [System.IO.File]::Open('${lock}', 'Open', 'ReadWrite', 'None'); Start-Sleep -Milliseconds ${ms}; $f.Close()`], { stdio: "ignore" });
  t.after(() => holder.kill());
  await until(async () => !(await readable(lock)));
}

/** A stand-in test command that notes it ran, then waits to be let go: it keeps a landing inside the project's lock. */
async function writeWaitingTest(t) {
  const dir = await tempProject(t, "happy-code-dispatch-tools-");
  const file = join(dir, "waiting-test.mjs");
  const started = join(dir, "started");
  const go = join(dir, "go");
  await writeFile(file, [
    "import { appendFileSync, existsSync } from 'node:fs';",
    "const [started, go] = process.argv.slice(2);",
    "appendFileSync(started, 'run');",
    "for (let i = 0; i < 400 && !existsSync(go); i++) await new Promise((done) => setTimeout(done, 50));",
    "process.exit(existsSync(go) ? 0 : 1);",
    "",
  ].join("\n"), "utf8");
  return { file, started, go };
}

const windowsOnly = { skip: process.platform !== "win32" ? "靠 Windows 的文件共享语义" : false };

test("锁：锁文件被别的程序占着、一时读不了也删不掉时，命令等它放开，而不是失败", windowsOnly, async (t) => {
  const cwd = await tempProject(t, "happy-code-dispatch-");
  await runPatch(cwd, { requirements: [{ id: "req-1", title: "每日习惯打卡" }] });
  // A stale lock, held open by another program.
  const lock = join(cwd, ".happy-code", "lock");
  await writeFile(lock, "2147483647", "utf8");
  await holdOpen(t, lock, 2500);

  await runPatch(cwd, { requirements: [{ id: "req-1", title: "等到了" }] });

  assert.deepEqual({ title: (await show(cwd, "req-1")).title, lockLeft: existsSync(lock) }, { title: "等到了", lockLeft: false });
});

test("锁：命令收尾释放锁时文件被别的程序占着，命令不因此失败，剩下的锁由下一条命令接管", windowsOnly, async (t) => {
  const cwd = await subagentProject(t);
  const waiting = await writeWaitingTest(t);
  await runCli(cwd, ["dispatch", "req-1", "t-1"]);
  await commitInWorktree(cwd, "v2 by subagent\n");
  // A landing holds the project's lock from before its tests run until after it has marked the task.
  const lock = join(cwd, ".happy-code", "lock");
  const landing = runCli(cwd, ["land", "req-1", "t-1", "--", process.execPath, waiting.file, waiting.started, waiting.go]);
  await until(() => existsSync(waiting.started));
  await holdOpen(t, lock, 2500);
  await writeFile(waiting.go, "");

  await landing;
  await show(cwd, "req-1");

  assert.deepEqual({ status: taskView((await show(cwd, "req-1")).tasks[0]).status, lockLeft: existsSync(lock) }, { status: "done", lockLeft: false });
});

// ---- 页面缝（#19、#20）----

/** A page on a requirement in Implement whose tasks are in the given states. */
async function implementPage(t, tasks) {
  const ui = await openPage(t, { prefix: "happy-code-dispatch-ui-", activeId: "req-1", requirements: [
    { id: "req-1", title: "每日习惯打卡", stage: "implement", tasks },
  ] });
  await ui.tabSelected("implement");
  return ui;
}

const rowText = (ui, task) => ui.page.locator(`[data-impl-task="${task}"]`).textContent();
const SUBAGENT_DOING = { id: "t-1", title: "搭建列表", status: "doing", by: "subagent", isolated: true };

test("页面 · 编排：由 subagent 实现中的任务标出执行者与独立 worktree", async (t) => {
  const ui = await implementPage(t, [SUBAGENT_DOING]);

  assert.match(await rowText(ui, "t-1"), /subagent · 实现中（独立 worktree）/);
});

test("页面 · 编排：主 agent 实现中的任务标出主 agent", async (t) => {
  const ui = await implementPage(t, [{ id: "t-1", title: "搭建列表", status: "doing", by: "main" }]);

  assert.match(await rowText(ui, "t-1"), /主 agent · 实现中/);
});

test("页面 · 编排：做完的任务标出由谁完成", async (t) => {
  const ui = await implementPage(t, [
    { id: "t-1", title: "搭建列表", status: "done", tdd: "green", by: "main" },
    { id: "t-2", title: "记录打卡", status: "done", tdd: "green", by: "subagent", isolated: true },
  ]);

  assert.deepEqual(
    [await rowText(ui, "t-1"), await rowText(ui, "t-2")].map((text) => text.match(/由[^（]*完成/)?.[0]),
    ["由主 agent 完成", "由 subagent 完成"],
  );
});

test("页面 · 编排：被重做的任务有标记", async (t) => {
  const ui = await implementPage(t, [{ id: "t-1", title: "搭建列表", status: "todo", redo: true }]);

  assert.match(await rowText(ui, "t-1"), /subagent 失败，主 agent 重做/);
});

test("页面 · 编排：未隔离的任务标出未隔离", async (t) => {
  const ui = await implementPage(t, [{ ...SUBAGENT_DOING, isolated: false }]);

  assert.match(await rowText(ui, "t-1"), /subagent · 实现中（未隔离）/);
});

test("页面 · 编排：顶栏显示并行 n / 3", async (t) => {
  const ui = await implementPage(t, [SUBAGENT_DOING, { ...SUBAGENT_DOING, id: "t-2", title: "记录打卡" }]);

  assert.equal(await ui.page.locator("#implement-parallel").textContent(), "并行 2 / 3");
});

test("页面 · 编排：没有 subagent 在做时不显示并行数", async (t) => {
  const ui = await implementPage(t, [{ id: "t-1", title: "搭建列表", status: "doing", by: "main" }]);
  const counter = ui.page.locator("#implement-parallel");

  assert.deepEqual({ present: await counter.count(), visible: await counter.isVisible() }, { present: 1, visible: false });
});

test("页面 · 编排：未隔离地做完的任务仍标出未隔离", async (t) => {
  const ui = await implementPage(t, [{ id: "t-1", title: "搭建列表", status: "done", tdd: "green", by: "subagent", isolated: false }]);

  assert.match(await rowText(ui, "t-1"), /由 subagent （未隔离）完成/);
});

test("页面 · 编排：重做完的任务仍带着重做标记", async (t) => {
  const ui = await implementPage(t, [{ id: "t-1", title: "搭建列表", status: "done", tdd: "green", by: "main", redo: true }]);

  assert.match(await rowText(ui, "t-1"), /subagent 失败，主 agent 重做/);
});

test("页面 · 编排：几个 subagent 同时在做时，每个在做的任务都标为正在执行", async (t) => {
  const ui = await implementPage(t, [SUBAGENT_DOING, { ...SUBAGENT_DOING, id: "t-2", title: "记录打卡" }]);

  assert.deepEqual(await ui.page.locator(".impl-row.current .now-badge").allTextContents(), ["正在执行", "正在执行"]);
});
