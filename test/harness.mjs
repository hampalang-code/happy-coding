// Shared helpers for the tests: the skill's command line, its HTTP interface, and a real browser.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

export const serverScript = fileURLToPath(new URL("../skills/happy-coding/server.mjs", import.meta.url));

/**
 * What a test still has to stop, last-started first. A test gets a single `after` hook here and
 * every helper adds to its list: node:test runs a test's `after` hooks in registration order and
 * skips the rest once one fails (checked on Node 24 and 26), so separate hooks could leave a
 * server running.
 * @type {WeakMap<import("node:test").TestContext, (() => unknown)[]>}
 */
const teardowns = new WeakMap();

/** @param {import("node:test").TestContext} t @returns {(() => unknown)[]} */
function stopsOf(t) {
  const stops = teardowns.get(t);
  if (!stops) throw new Error("Start with tempProject(t): it owns the cleanup of a test.");
  return stops;
}

/** @param {unknown} err */
const messageOf = (err) => (err instanceof Error ? err.message : String(err));

/**
 * An empty project directory. Whatever is started in it afterwards is stopped first, then the
 * directory is removed, when the test ends, however it ends.
 * @param {import("node:test").TestContext} t @param {string} prefix
 */
export async function tempProject(t, prefix) {
  let stops = teardowns.get(t);
  if (!stops) {
    stops = [];
    teardowns.set(t, stops);
    t.after(async () => {
      const errors = [];
      for (const stop of stops.reverse()) {
        try {
          await stop();
        } catch (err) {
          // Next to a failing test body node:test does not show an after hook's error: say it here too.
          console.error(`cleanup failed: ${messageOf(err)}`);
          errors.push(messageOf(err));
        }
      }
      if (errors.length > 0) throw new Error(errors.join("; "));
    });
  }
  const cwd = await mkdtemp(join(tmpdir(), prefix));
  stops.push(async () => {
    try {
      await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (err) {
      throw new Error(`The temporary project ${cwd} could not be removed: ${messageOf(err)}`);
    }
  });
  return cwd;
}

/** A run of a command: its result, and the child behind it for a caller that may still have to kill it. */
/** @typedef {Promise<string> & { child: import("node:child_process").ChildProcessWithoutNullStreams }} Run */

/**
 * Runs `command` in `cwd`; settles with stdout, or rejects with stderr, with the exit code on
 * the error as `exitCode` for a command whose failures are part of its contract.
 * @param {string} command @param {string[]} args @param {string} cwd @param {string} [input] @returns {Run}
 */
function run(command, args, cwd, input) {
  const child = spawn(command, args, { cwd, stdio: ["pipe", "pipe", "pipe"] });
  const done = new Promise((resolve, reject) => {
    let out = "";
    let err = "";
    child.stdout.on("data", (c) => { out += String(c); });
    child.stderr.on("data", (c) => { err += String(c); });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) return resolve(out);
      const failure = /** @type {Error & { exitCode: number | null }} */ (new Error(err || `exit ${code}`));
      failure.exitCode = code;
      reject(failure);
    });
    child.stdin.end(input ?? "");
  });
  return Object.assign(done, { child });
}

/** Runs the skill's CLI in `cwd`. @param {string} cwd @param {string[]} args @param {string} [input] @returns {Run} */
export const runCli = (cwd, args, input) => run(process.execPath, [serverScript, ...args], cwd, input);

/** Runs git in `cwd`. @param {string} cwd @param {string[]} args @returns {Run} */
export const runGit = (cwd, args) => run("git", args, cwd);

/**
 * An empty project directory that is a git repository with one commit, as a project has to be
 * before a task can be dispatched to a subagent. `app.txt` is a file to change and to conflict over.
 * @param {import("node:test").TestContext} t @param {string} prefix
 */
export async function gitProject(t, prefix) {
  const cwd = await tempProject(t, prefix);
  await runGit(cwd, ["init", "-b", "main"]);
  await runGit(cwd, ["config", "user.name", "happy-coding test"]);
  await runGit(cwd, ["config", "user.email", "happy-coding@example.invalid"]);
  // The repository states its own line endings, so a checkout does not depend on the machine's git config.
  await runGit(cwd, ["config", "core.autocrlf", "false"]);
  await writeFile(join(cwd, ".gitignore"), ".happy-coding/\n", "utf8");
  await writeFile(join(cwd, "app.txt"), "v1\n", "utf8");
  await runGit(cwd, ["add", "."]);
  await runGit(cwd, ["-c", "commit.gpgsign=false", "commit", "-m", "init"]);
  return cwd;
}

export const runPatch = (cwd, patch) => runCli(cwd, ["patch"], JSON.stringify(patch)).then(JSON.parse);

/** The requirement as the page sees it: the user's messages merged into the thread. */
export const show = async (cwd, id) => JSON.parse(await runCli(cwd, ["show", id]));

/**
 * The page server of the project in `cwd`, as `ensure` starts it. It is stopped with the test.
 * @param {string} cwd @param {import("node:test").TestContext} t
 */
export async function startProjectServer(cwd, t) {
  const stops = stopsOf(t);
  const child = spawn(process.execPath, [serverScript, "serve", "--port", "0"], { cwd, stdio: ["ignore", "pipe", "pipe"] });
  const closed = new Promise((resolve) => child.once("close", resolve));
  stops.push(async () => {
    try {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await closed;
    } catch (err) {
      throw new Error(`The page server (pid ${child.pid}) could not be stopped: ${messageOf(err)}`);
    }
  });
  return new Promise((resolve, reject) => {
    let out = "";
    let err = "";
    // A server that never answers, or dies on start, must fail the test rather than stall it.
    const timer = setTimeout(() => reject(new Error("The page server did not report its address in time")), 10_000);
    child.stderr.on("data", (c) => { err += String(c); });
    child.stdout.on("data", (c) => {
      out += String(c);
      const nl = out.indexOf("\n");
      if (nl === -1) return;
      clearTimeout(timer);
      try {
        resolve(JSON.parse(out.slice(0, nl)));
      } catch (parseError) {
        reject(parseError);
      }
    });
    child.once("error", (spawnError) => { clearTimeout(timer); reject(spawnError); });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`The page server exited before it reported its address: ${err.trim() || `exit ${code}`}`));
    });
  });
}

/** What the page writes to events.jsonl. */
export async function postEvent(url, payload) {
  const res = await fetch(`${url}/api/event`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  return { status: res.status, body: await res.json() };
}

export const fetchState = async (url) => (await (await fetch(`${url}/api/state`)).json()).state;

/**
 * A real page on a project with these requirements, opened on `activeId` when given. A page
 * action that cannot be done fails after 8 s rather than Playwright's 30 s, so a red test is quick.
 * @param {import("node:test").TestContext} t
 * @param {{ prefix: string, requirements: unknown[], activeId?: string }} project
 */
export async function openPage(t, project) {
  const ui = await startBrowser(t, project.prefix);
  ui.page.setDefaultTimeout(8000);
  await runPatch(ui.cwd, { ...(project.activeId ? { activeId: project.activeId } : {}), requirements: project.requirements });
  await ui.open();
  return ui;
}

/**
 * A real server, a real browser, and one `wait` per page action, for one test. A test needs no
 * try/finally of its own: everything started here is stopped with the test, and a script error
 * raised by the page fails the test.
 * @param {import("node:test").TestContext} t @param {string} prefix
 */
export async function startBrowser(t, prefix) {
  const cwd = await tempProject(t, prefix);
  const server = await startProjectServer(cwd, t);
  const stops = stopsOf(t);
  // The bundled Chromium by default; HAPPY_CODING_BROWSER points the suite at another
  // Chromium-based browser (the one the user actually opens the page in).
  const browserPath = process.env.HAPPY_CODING_BROWSER;
  const browser = await chromium.launch(browserPath
    ? { executablePath: browserPath, args: ["--no-first-run", "--no-default-browser-check"] }
    : {});
  stops.push(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  // The page polls inside a try/catch, so a script error would otherwise fail silently.
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));
  // First of the browser's steps, so it runs last: the list is complete by then.
  stops.push(() => {
    if (pageErrors.length > 0) throw new Error(`The page raised a script error: ${pageErrors.join(" | ")}`);
  });
  /** The `wait` runs started so far; one still pending is killed when the test ends. */
  const waits = [];
  stops.push(async () => {
    for (const done of waits) done.child.kill("SIGKILL");
    await Promise.allSettled(waits);
  });

  /** The agent blocks in `wait`; the promise settles with what the page sent. */
  const startWait = (label) => {
    const run = runCli(cwd, ["wait", "--message", "等待你在页面操作", "--timeout", "20000"]);
    waits.push(run);
    // A wait still pending when the test fails is killed in cleanup; that must not surface as an error of its own.
    const settled = run.catch((err) => { throw new Error(`${label}: ${err.message}`); }).then(JSON.parse);
    settled.catch(() => {});
    return settled;
  };

  const harness = {
    cwd,
    page,
    pageErrors,
    /** The message of every confirm() and prompt() the page showed. */
    dialogs: [],
    /** While true a confirm() is accepted; a step that expects the warning sets it. */
    acceptDialogs: false,
    /** What a prompt() is answered with; null dismisses it. */
    promptText: /** @type {string | null} */ (null),
    startWait,
    /** One page action, one event back, marked handled the way an agent answers. */
    async expectPageEvent(label, action) {
      const pending = startWait(label);
      await action();
      const result = await pending;
      await runPatch(cwd, { agent: { handled: result.handledThrough } });
      return { ...result.latest, seq: result.handledThrough, count: result.events.length };
    },
    /** Resolves once the tab of that stage is the selected one. */
    tabSelected: (tab) => page.waitForFunction(
      (name) => document.querySelector(`[data-tab="${name}"]`)?.getAttribute("aria-selected") === "true",
      tab,
      { timeout: 8000 },
    ),
    /** Polls the served state until the predicate holds. */
    async stateEventually(predicate, what) {
      for (let i = 0; i < 50; i += 1) {
        const state = await fetchState(server.url);
        if (predicate(state)) return state;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return assert.fail(`state never reached: ${what}`);
    },
    /** Loads the page; nothing has been sent or answered yet. */
    open: () => page.goto(server.url, { waitUntil: "networkidle" }),
    /** What the page showed when a step went wrong: call it from a catch block, before rethrowing. */
    async diagnose() {
      await page.screenshot({ path: join(tmpdir(), "happy-coding-fail.png") }).catch(() => {});
      console.error("toast:", await page.locator("#toast").textContent().catch(() => "?"), "| stage:", await page.locator("#detail-stage").textContent().catch(() => "?"));
      console.error("agent:", await page.locator("#agent-status-msg").textContent().catch(() => "?"), "| pageErrors:", JSON.stringify(pageErrors));
      console.error("dialogs:", JSON.stringify(harness.dialogs));
    },
  };
  // A dialog is accepted only when a step says so: confirm() on approval is a warning, dismissed by default.
  page.on("dialog", async (dialog) => {
    harness.dialogs.push(dialog.message());
    if (dialog.type() === "prompt") return harness.promptText === null ? dialog.dismiss() : dialog.accept(harness.promptText);
    return harness.acceptDialogs ? dialog.accept() : dialog.dismiss();
  });
  return harness;
}
