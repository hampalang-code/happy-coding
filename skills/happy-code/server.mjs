#!/usr/bin/env node
import http from "node:http";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const htmlPath = join(__dirname, "index.html");

/**
 * @typedef {{id: string, round?: number, title: string, body?: string, options?: {k: string, text: string}[], rec?: {option: string, why?: string}, status?: "open" | "answered", answer?: {option?: string, text?: string}}} GrillQuestion
 * @typedef {{id: string, title: string, status: "todo" | "doing" | "done", note?: string}} TaskItem
 * @typedef {{id?: string, who: "user" | "agent", stage?: string, action?: string, text: string, at?: string}} ThreadItem
 * @typedef {{id: string, title: string, stage: "grill" | "requirement" | "design" | "plan" | "tasks" | "done", questions: GrillQuestion[], requirement: string, design: string, plan: string, tasks: TaskItem[], thread: ThreadItem[], updatedAt: string}} RequirementItem
 * @typedef {{project: string, agent: {status: "idle" | "working" | "waiting", message: string, handled: number, since: string}, activeId: string | null, requirements: RequirementItem[]}} State
 */

/** @param {string} dataDir @returns {State} */
function defaultState(dataDir) {
  return {
    project: basename(dirname(dataDir)) || "project",
    agent: { status: "idle", message: "", handled: 0, since: new Date().toISOString() },
    activeId: null,
    requirements: [],
  };
}

/** @param {string} dataDir @returns {Promise<State>} */
async function readState(dataDir) {
  try {
    return JSON.parse(await readFile(join(dataDir, "state.json"), "utf8"));
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
      return defaultState(dataDir);
    }
    throw err;
  }
}

/** @param {string} dataDir @param {State} state */
async function writeState(dataDir, state) {
  await mkdir(dataDir, { recursive: true });
  const tmp = join(dataDir, `.state-${randomUUID()}.tmp`);
  await writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  try {
    await rename(tmp, join(dataDir, "state.json"));
  } finally {
    await rm(tmp, { force: true });
  }
}

/** @param {string} dataDir */
async function readEvents(dataDir) {
  try {
    const raw = await readFile(join(dataDir, "events.jsonl"), "utf8");
    return raw.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") return [];
    throw err;
  }
}

/** @param {string} dataDir @param {Record<string, any>} payload */
async function appendEvent(dataDir, payload) {
  await mkdir(dataDir, { recursive: true });
  const existing = await readEvents(dataDir);
  const event = {
    seq: existing.length + 1,
    at: new Date().toISOString(),
    ...payload,
  };
  await appendFile(join(dataDir, "events.jsonl"), `${JSON.stringify(event)}\n`, "utf8");
  return event;
}

/** @param {State} state @param {Record<string, any>} patch @returns {State} */
function applyPatch(state, patch) {
  const now = new Date().toISOString();
  const next = structuredClone(state);
  if (typeof patch.project === "string") next.project = patch.project;
  if (patch.activeId !== undefined) next.activeId = patch.activeId;
  if (patch.agent && typeof patch.agent === "object") {
    next.agent = {
      ...next.agent,
      ...patch.agent,
      ...(patch.agent.status !== undefined && !patch.agent.since ? { since: now } : {}),
    };
  }
  if (Array.isArray(patch.requirements)) {
    for (const item of patch.requirements) {
      if (!item || typeof item.id !== "string" || !item.id.trim()) {
        throw new Error("Each requirement patch must include a non-empty id");
      }
      const idx = next.requirements.findIndex((r) => r.id === item.id);
      if (item.delete === true) {
        if (idx !== -1) next.requirements.splice(idx, 1);
        if (next.activeId === item.id) next.activeId = next.requirements[0]?.id || null;
        continue;
      }
      if (idx === -1) {
        if (typeof item.title !== "string" || !item.title.trim()) {
          throw new Error(`New requirement ${item.id} requires title`);
        }
        /** @type {RequirementItem} */
        const created = {
          id: item.id,
          title: item.title.trim(),
          stage: item.stage || "grill",
          questions: Array.isArray(item.questions) ? item.questions : [],
          requirement: typeof item.requirement === "string" ? item.requirement : "",
          design: typeof item.design === "string" ? item.design : "",
          plan: typeof item.plan === "string" ? item.plan : "",
          tasks: Array.isArray(item.tasks) ? item.tasks : [],
          thread: Array.isArray(item.thread) ? item.thread.map((/** @type {ThreadItem} */ m) => ({ ...m, at: m.at || now })) : [],
          updatedAt: now,
        };
        next.requirements.push(created);
        if (!next.activeId) next.activeId = created.id;
      } else {
        const cur = next.requirements[idx];
        const appended = Array.isArray(item.thread)
          ? item.thread.map((/** @type {ThreadItem} */ m) => ({ ...m, at: m.at || now }))
          : [];
        const questions = [...(cur.questions || [])];
        if (Array.isArray(item.questions)) {
          for (const q of item.questions) {
            if (!q || typeof q.id !== "string") continue;
            const qi = questions.findIndex((existing) => existing.id === q.id);
            if (qi === -1) questions.push({ status: "open", ...q });
            else questions[qi] = { ...questions[qi], ...q };
          }
        }
        next.requirements[idx] = {
          ...cur,
          ...(item.title !== undefined ? { title: String(item.title).trim() } : {}),
          ...(item.stage !== undefined ? { stage: item.stage } : {}),
          questions,
          ...(item.requirement !== undefined ? { requirement: String(item.requirement) } : {}),
          ...(item.design !== undefined ? { design: String(item.design) } : {}),
          ...(item.plan !== undefined ? { plan: String(item.plan) } : {}),
          ...(Array.isArray(item.tasks) ? { tasks: item.tasks } : {}),
          thread: [...cur.thread, ...appended],
          updatedAt: now,
        };
      }
    }
  }
  return next;
}

/** @param {string} dataDir @param {number} port */
async function startServer(dataDir, port) {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/") {
        const html = await readFile(htmlPath, "utf8");
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        return res.end(html);
      }
      if (req.method === "GET" && url.pathname === "/api/health") {
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === "GET" && url.pathname === "/api/state") {
        const [state, events] = await Promise.all([readState(dataDir), readEvents(dataDir)]);
        const pending = events.filter((e) => e.seq > (state.agent?.handled || 0));
        return sendJson(res, 200, { state, pendingCount: pending.length });
      }
      if (req.method === "POST" && url.pathname === "/api/event") {
        const body = await readJson(req);
        if (!body || typeof body.kind !== "string") return sendJson(res, 400, { error: "kind is required" });
        const event = await appendEvent(dataDir, body);
        return sendJson(res, 201, { event });
      }
      return sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      return sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(undefined));
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("No TCP address");
  return { server, url: `http://127.0.0.1:${addr.port}`, port: addr.port };
}

/** @param {http.ServerResponse} res @param {number} status @param {unknown} body */
function sendJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

/** @param {http.IncomingMessage} req */
async function readJson(req) {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return raw ? JSON.parse(raw) : {};
}

async function readStdin() {
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  return raw;
}

/** @param {string[]} args @param {string} flag */
function opt(args, flag) {
  const i = args.indexOf(flag);
  return i === -1 ? undefined : args[i + 1];
}

const [cmd = "help", ...args] = process.argv.slice(2);
const dataDir = opt(args, "--dir") || join(process.cwd(), ".happy-code");

try {
  if (cmd === "serve") {
    const port = Number(opt(args, "--port") || 0);
    const running = await startServer(dataDir, port);
    console.log(JSON.stringify({ url: running.url, pid: process.pid, dir: dataDir }));
    const close = () => { running.server.close(() => process.exit(0)); running.server.closeAllConnections(); };
    process.once("SIGINT", close);
    process.once("SIGTERM", close);
  } else if (cmd === "ensure") {
    const serverFile = join(dataDir, "server.json");
    let existing = null;
    try {
      const saved = JSON.parse(await readFile(serverFile, "utf8"));
      if (saved?.url && (await fetch(`${saved.url}/api/health`)).ok) existing = saved;
    } catch { /* start fresh */ }
    if (existing) {
      console.log(JSON.stringify({ ...existing, started: false }));
    } else {
      const self = fileURLToPath(import.meta.url);
      const child = spawn(process.execPath, [self, "serve", "--port", "0", "--dir", dataDir], {
        cwd: process.cwd(),
        detached: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
      /** @type {{url: string, pid: number}} */
      const info = await new Promise((resolve, reject) => {
        let out = "";
        const timer = setTimeout(() => reject(new Error("Timed out starting server")), 10_000);
        child.stdout.on("data", (chunk) => {
          out += String(chunk);
          const nl = out.indexOf("\n");
          if (nl !== -1) {
            clearTimeout(timer);
            try { resolve(JSON.parse(out.slice(0, nl))); } catch (e) { reject(e); }
          }
        });
        child.once("error", (e) => { clearTimeout(timer); reject(e); });
      });
      child.stdout.destroy();
      child.unref();
      await mkdir(dataDir, { recursive: true });
      await writeFile(serverFile, JSON.stringify({ url: info.url, pid: info.pid }, null, 2), "utf8");
      console.log(JSON.stringify({ url: info.url, pid: info.pid, started: true }));
    }
  } else if (cmd === "patch") {
    const filePath = opt(args, "--file");
    const raw = filePath ? await readFile(filePath, "utf8") : await readStdin();
    const patch = JSON.parse(raw);
    const next = applyPatch(await readState(dataDir), patch);
    await writeState(dataDir, next);
    console.log(JSON.stringify({ ok: true, requirements: next.requirements.length, handled: next.agent.handled }));
  } else if (cmd === "poll") {
    const [state, events] = await Promise.all([readState(dataDir), readEvents(dataDir)]);
    const pending = events.filter((e) => e.seq > (state.agent?.handled || 0));
    console.log(JSON.stringify({ events: pending, handled: state.agent?.handled || 0 }));
  } else if (cmd === "wait") {
    const timeoutMs = Number(opt(args, "--timeout") || 1_800_000);
    const message = opt(args, "--message") || "等待你在页面中编辑或发送反馈";
    const initial = await readState(dataDir);
    await writeState(dataDir, applyPatch(initial, { agent: { status: "waiting", message } }));
    const deadline = Date.now() + timeoutMs;
    /** @type {any[]} */
    let pending = [];
    while (Date.now() < deadline) {
      const [state, events] = await Promise.all([readState(dataDir), readEvents(dataDir)]);
      pending = events.filter((e) => e.seq > (state.agent?.handled || 0));
      if (pending.length > 0) break;
      await delay(250);
    }
    if (pending.length === 0) {
      const latestState = await readState(dataDir);
      await writeState(dataDir, applyPatch(latestState, { agent: { status: "idle", message: "等待超时" } }));
      throw new Error("WAIT_TIMEOUT");
    }
    const latestState = await readState(dataDir);
    await writeState(dataDir, applyPatch(latestState, { agent: { status: "working", message: "已收到你的反馈，正在处理…" } }));
    console.log(JSON.stringify({ events: pending, latest: pending[pending.length - 1] }));
  } else {
    console.log("Usage: node server.mjs <serve|ensure|patch|wait|poll> [--dir <path>]");
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
}
