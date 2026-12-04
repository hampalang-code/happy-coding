#!/usr/bin/env node
import http from "node:http";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const htmlPath = join(__dirname, "index.html");

/** The pipeline a requirement walks: 访谈 → PRD → 设计 → Spec → Plan → Task → Implement → Review → Converge. */
const STAGES = ["grill", "prd", "design", "spec", "plan", "tasks", "implement", "review", "converge", "done"];
/** The converge loop (Converge finds gaps → Implement → Review → Converge) may run this far on its own. */
const CONVERGE_LOOP_LIMIT = 3;
/** Events the page owns outright. The server folds them into state.json and never hands them to the agent. */
const PAGE_ONLY_KINDS = new Set(["checklist.toggle"]);
/** Who may do a task: the main agent, or a subagent it dispatches. */
const EXECUTORS = ["main", "subagent"];
/** The allowed executors as a message quotes them. */
const EXECUTOR_LIST = EXECUTORS.map((executor) => `"${executor}"`).join(" or ");
/** How Implement begins once the task list is approved: at once, or when the user clicks 开始实现. */
const START_MODES = ["auto", "manual"];
const START_MODE_LIST = START_MODES.map((mode) => `"${mode}"`).join(" or ");
/** Who does a task when nobody chose. */
const DEFAULT_EXECUTOR = "main";
const DEFAULT_START = "auto";
/** The events on which the user chooses an executor or a start mode. Every field of `implement` is derived from them. */
const IMPLEMENT_CHOICE_KINDS = new Set(["stage.approve", "stage.send", "implement.start"]);

/**
 * @typedef {"main" | "subagent"} Executor
 * @typedef {"auto" | "manual"} StartMode
 * @typedef {{id: string, round?: number, title: string, body?: string, options?: {k: string, text: string}[], rec?: {option: string, why?: string}, status?: "open" | "answered", answer?: {option?: string, text?: string}}} GrillQuestion
 * @typedef {{id: string, stage: string, text: string, checked: boolean, resolved?: string}} ChecklistItem
 * @typedef {{id: string, title: string, status: "todo" | "doing" | "done", note?: string, seam?: string, dependsOn?: string[], assignee?: Executor, tdd?: "red" | "green" | "not-applicable", tddReason?: string}} TaskItem
 * @typedef {{command: string, passed: number, failed: number, at: string}} SuiteResult
 * @typedef {{id: string, severity: "high" | "medium" | "low", title: string, detail: string, taskIds?: string[]}} ReviewFinding
 * @typedef {{id: string, at: string, summary: string, findings: ReviewFinding[], decision?: {action: "rework" | "pass", findingIds: string[], at: string}}} ReviewReport
 * @typedef {{id: string, title: string, detail: string, taskIds?: string[]}} ConvergeGap
 * @typedef {{id: string, at: string, verdict: "Converged" | "Not converged", summary: string, gaps: ConvergeGap[]}} ConvergeReport
 * @typedef {{id?: string, who: "user" | "agent", stage?: string, action?: string, text: string, at?: string}} ThreadItem
 * @typedef {{id: string, title: string, stage: string, grillReady?: boolean, questions: GrillQuestion[], prd: string, design: string, spec: string, plan: string, checklist: ChecklistItem[], tasks: TaskItem[], suite?: SuiteResult, reviews: ReviewReport[], convergeReports: ConvergeReport[], loopApproval?: {note: string, afterReport: number}, implement?: {executor: Executor, start: StartMode, started: boolean, enteredAfter: number}, thread: ThreadItem[], updatedAt: string}} RequirementItem
 * @typedef {{project: string, agent: {status: "idle" | "working" | "waiting", message: string, handled: number, since: string}, activeId: string | null, requirements: RequirementItem[], defaults?: {executor: Executor}}} State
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

/**
 * Reads state.json with the page's checklist ticks folded in and the executor fields derived, so
 * every reader (agent command, page, gate) sees the same thing.
 * @param {string} dataDir @returns {Promise<State>}
 */
async function readState(dataDir) {
  /** @type {any} */
  let state;
  try {
    state = JSON.parse(await readFile(join(dataDir, "state.json"), "utf8"));
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") state = defaultState(dataDir);
    else throw err;
  }
  const events = await readEvents(dataDir);
  return deriveImplement(foldChecklist(migrate(/** @type {State} */ (state)), events), events);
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

/** Events the agent still has to react to: new ones, minus the kinds the page owns. */
/** @param {{agent?: {handled?: number}}} state @param {any[]} events */
function pendingEvents(state, events) {
  return events.filter((e) => e && e.seq > (state.agent?.handled || 0) && !PAGE_ONLY_KINDS.has(e.kind));
}

/** Older state files named the PRD `requirement`. Fill in what later versions added. Rewritten in memory; the next write persists it. */
/** @param {State} state @returns {State} */
function migrate(state) {
  state.requirements = Array.isArray(state.requirements) ? state.requirements : [];
  for (const req of state.requirements) {
    const legacy = /** @type {any} */ (req);
    if (legacy.stage === "requirement") req.stage = "prd";
    if (typeof req.prd !== "string") req.prd = typeof legacy.requirement === "string" ? legacy.requirement : "";
    delete legacy.requirement;
    req.questions = Array.isArray(req.questions) ? req.questions : [];
    if (typeof req.design !== "string") req.design = "";
    if (typeof req.spec !== "string") req.spec = "";
    if (typeof req.plan !== "string") req.plan = "";
    req.checklist = Array.isArray(req.checklist) ? req.checklist : [];
    req.tasks = Array.isArray(req.tasks) ? req.tasks : [];
    req.reviews = Array.isArray(req.reviews) ? req.reviews : [];
    req.convergeReports = Array.isArray(req.convergeReports) ? req.convergeReports : [];
    req.thread = Array.isArray(req.thread) ? req.thread : [];
  }
  return state;
}

/**
 * A checklist tick belongs to the user, so the page records it in events.jsonl and no agent
 * turn is spent on it. Fold the ticks in whenever the state is read; the next write persists them.
 * @param {State} state @param {any[]} events @returns {State}
 */
function foldChecklist(state, events) {
  for (const req of state.requirements) {
    for (const e of events) {
      if (!e || e.kind !== "checklist.toggle" || e.id !== req.id) continue;
      const item = req.checklist.find((c) => c.id === e.itemId);
      if (item) item.checked = e.checked === true;
    }
  }
  return state;
}

/**
 * `implement` belongs to the user: its fields are chosen on the page and arrive as events. The
 * server derives them from the events on every read, so there is nothing for the agent to write
 * and nothing to get wrong.
 *
 * - `executor` is the requirement's latest choice. A requirement that never chose follows the
 *   latest choice made before it was created: a new one starts on what the user picked last, while
 *   a requirement that already exists never changes under a choice made for another one.
 * - `start` is the requirement's latest choice, `auto` when there is none.
 * - `enteredAfter` is the last event there was when the requirement last entered Implement. The
 *   server records it on every entry, so coming back to Implement asks for a fresh start.
 * - `started` is always true with `auto`; with `manual` once an `implement.start` came after `enteredAfter`.
 * @param {State} state @param {any[]} events @returns {State}
 */
function deriveImplement(state, events) {
  const choices = events.filter((e) => e && IMPLEMENT_CHOICE_KINDS.has(e.kind) && (e.kind === "implement.start" || e.stage === "tasks"));
  /** @param {any[]} list @returns {Executor | undefined} */
  const lastExecutor = (list) => /** @type {Executor | undefined} */ (list.findLast((e) => EXECUTORS.includes(e.executor))?.executor);
  /** @param {any[]} list @returns {StartMode | undefined} */
  const lastStart = (list) => /** @type {StartMode | undefined} */ (list.findLast((e) => START_MODES.includes(e.start))?.start);
  for (const req of state.requirements) {
    // A requirement made any other way than in the page has no creation event, so nothing was chosen before it.
    const createdSeq = events.find((e) => e && e.kind === "req.create" && e.id === req.id)?.seq ?? 0;
    const own = choices.filter((e) => e.id === req.id);
    const start = lastStart(own) ?? DEFAULT_START;
    const enteredAfter = req.implement?.enteredAfter ?? 0;
    req.implement = {
      executor: lastExecutor(own) ?? lastExecutor(choices.filter((e) => e.seq < createdSeq)) ?? DEFAULT_EXECUTOR,
      start,
      started: start === "auto" || events.some((e) => e && e.kind === "implement.start" && e.id === req.id && e.seq > enteredAfter),
      enteredAfter,
    };
  }
  state.defaults = { executor: lastExecutor(choices) ?? DEFAULT_EXECUTOR };
  return state;
}

/**
 * @param {State} state @param {Record<string, any>} patch
 * @param {any[]} [events] The events there are when the patch is applied: entering Implement is recorded against them and `implement` is derived before gating.
 * @returns {State} */
function applyPatch(state, patch, events = []) {
  const eventCount = events.length;
  const beforeTasks = new Map(state.requirements.map((r) => [r.id, r.tasks]));
  const now = new Date().toISOString();
  const next = structuredClone(state);
  if ("defaults" in patch) {
    throw new Error("defaults is derived by the server from the page's events and cannot be patched");
  }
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
      if (item.stage !== undefined && !STAGES.includes(item.stage)) {
        throw new Error(`Requirement ${item.id}: unknown stage "${item.stage}". Stages: ${STAGES.join(", ")}`);
      }
      if ("implement" in item) {
        throw new Error(`Requirement ${item.id}: implement is derived by the server from the page's events and cannot be patched`);
      }
      if (idx === -1) {
        if (typeof item.title !== "string" || !item.title.trim()) {
          throw new Error(`New requirement ${item.id} requires title`);
        }
        const tasks = mergeTasks([], item.tasks);
        assertTasksValid(tasks);
        const checklist = mergeChecklist([], item.checklist);
        /** @type {RequirementItem} */
        const created = {
          id: item.id,
          title: item.title.trim(),
          stage: item.stage || "grill",
          grillReady: Boolean(item.grillReady),
          questions: Array.isArray(item.questions) ? item.questions : [],
          prd: typeof item.prd === "string" ? item.prd : "",
          design: typeof item.design === "string" ? item.design : "",
          spec: typeof item.spec === "string" ? item.spec : "",
          plan: typeof item.plan === "string" ? item.plan : "",
          checklist,
          tasks,
          ...suiteField(item.suite, now),
          reviews: mergeReports([], item.reviews, "R", now, validateReview),
          convergeReports: mergeReports([], item.convergeReports, "C", now, validateConvergeReport),
          ...loopApprovalField(item.loopApproval),
          thread: Array.isArray(item.thread) ? item.thread.map((/** @type {ThreadItem} */ m) => ({ ...m, at: m.at || now })) : [],
          updatedAt: now,
        };
        // A requirement born in Implement has entered it now.
        if (created.stage === "implement") created.implement = { executor: DEFAULT_EXECUTOR, start: DEFAULT_START, started: false, enteredAfter: eventCount };
        assertImplementAllowed(created);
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
        const tasks = mergeTasks(cur.tasks, item.tasks);
        assertTasksValid(tasks);
        const updated = {
          ...cur,
          ...(item.title !== undefined ? { title: String(item.title).trim() } : {}),
          ...(item.stage !== undefined ? { stage: item.stage } : {}),
          ...(item.grillReady !== undefined ? { grillReady: Boolean(item.grillReady) } : {}),
          questions,
          ...(item.prd !== undefined ? { prd: String(item.prd) } : {}),
          ...(item.design !== undefined ? { design: String(item.design) } : {}),
          ...(item.spec !== undefined ? { spec: String(item.spec) } : {}),
          ...(item.plan !== undefined ? { plan: String(item.plan) } : {}),
          checklist: mergeChecklist(cur.checklist, item.checklist),
          tasks,
          ...(item.suite === null ? { suite: undefined } : suiteField(item.suite, now)),
          ...(item.reviews !== undefined ? { reviews: mergeReports(cur.reviews, item.reviews, "R", now, validateReview) } : {}),
          ...(item.convergeReports !== undefined ? { convergeReports: mergeReports(cur.convergeReports, item.convergeReports, "C", now, validateConvergeReport) } : {}),
          ...loopApprovalField(item.loopApproval),
          thread: [...cur.thread, ...appended],
          updatedAt: now,
        };
        // Entering Implement is the server's to notice: a manual start counts from here.
        if (item.stage === "implement" && cur.stage !== "implement") {
          updated.implement = { executor: DEFAULT_EXECUTOR, start: DEFAULT_START, started: false, ...cur.implement, enteredAfter: eventCount };
        }
        assertImplementAllowed(/** @type {RequirementItem} */ (updated));
        next.requirements[idx] = /** @type {RequirementItem} */ (updated);
      }
    }
    // Derive before checking the manual-start gate so re-entering Implement and starting a task
    // in the same patch sees the newly reset `started: false`.
    deriveImplement(next, events);
    for (const req of next.requirements) assertNotWaitingForStart(beforeTasks.get(req.id) || [], req);
  }
  return next;
}

/**
 * Tasks must be finishable: valid TDD state, and dependencies that exist and do not loop.
 * Throwing here rejects the whole patch, so a rejected task never reaches state.json.
 * @param {TaskItem[]} tasks */
function assertTasksValid(tasks) {
  const ids = new Set(tasks.map((task) => task.id));
  if (ids.size !== tasks.length) throw new Error("Task ids must be unique");
  for (const task of tasks) {
    if (typeof task.id !== "string" || !task.id.trim()) throw new Error("Each task needs an id");
    if (task.status !== "todo" && task.status !== "doing" && task.status !== "done") {
      throw new Error(`Task ${task.id}: status must be "todo", "doing" or "done"`);
    }
    if (task.tdd !== undefined && !["red", "green", "not-applicable"].includes(task.tdd)) {
      throw new Error(`Task ${task.id}: tdd must be "red", "green" or "not-applicable"`);
    }
    if (task.tdd === "not-applicable" && !(typeof task.tddReason === "string" && task.tddReason.trim())) {
      throw new Error(`Task ${task.id}: tddReason is required when tdd is "not-applicable"`);
    }
    if (task.assignee !== undefined && !EXECUTORS.includes(task.assignee)) {
      throw new Error(`Task ${task.id}: assignee must be ${EXECUTOR_LIST}`);
    }
    if (task.status === "done" && task.tdd !== "green" && task.tdd !== "not-applicable") {
      throw new Error(`Task ${task.id} is done but its tests have not passed: set tdd to "green", or to "not-applicable" with a tddReason`);
    }
    const deps = task.dependsOn === undefined ? [] : task.dependsOn;
    if (!Array.isArray(deps) || deps.some((dep) => typeof dep !== "string" || !ids.has(dep))) {
      throw new Error(`Task ${task.id}: dependsOn must list ids of tasks in this requirement`);
    }
  }
  const finished = new Set();
  const visiting = new Set();
  /** @param {TaskItem} task @param {string[]} path */
  const visit = (task, path) => {
    if (finished.has(task.id)) return;
    if (visiting.has(task.id)) throw new Error(`Task dependency cycle: ${[...path, task.id].join(" → ")}`);
    visiting.add(task.id);
    for (const dep of task.dependsOn || []) {
      const target = tasks.find((t) => t.id === dep);
      if (target) visit(target, [...path, task.id]);
    }
    visiting.delete(task.id);
    finished.add(task.id);
  };
  for (const task of tasks) visit(task, []);
}

/**
 * Tasks merge by id, so one task moves forward (`{ id, status: "doing" }`) or a converge gap is
 * appended without resending the whole list and losing the other task's fields. `{ id, delete: true }`
 * removes one; `{ id, assignee: null }` drops the per-task executor, so the task follows the
 * requirement's default again. The merged list must still be valid: a dependency whose task is
 * gone rejects the patch.
 * @param {TaskItem[]} current @param {any} incoming @returns {TaskItem[]}
 */
function mergeTasks(current, incoming) {
  if (!Array.isArray(incoming)) return current;
  const list = [...current];
  for (const entry of incoming) {
    if (!entry || typeof entry.id !== "string" || !entry.id.trim()) throw new Error("Each task needs an id");
    const at = list.findIndex((t) => t.id === entry.id);
    if (entry.delete === true) {
      if (at !== -1) list.splice(at, 1);
      continue;
    }
    // `assignee: null` drops the per-task executor, so the task follows the requirement's default again.
    const { assignee, ...fields } = entry;
    if (at === -1) {
      if (typeof entry.title !== "string" || !entry.title.trim()) throw new Error(`New task ${entry.id} needs a title`);
      list.push({ status: "todo", ...fields, ...(assignee ? { assignee } : {}) });
    } else {
      const merged = { ...list[at], ...fields };
      if (assignee === null) delete merged.assignee;
      else if (assignee !== undefined) merged.assignee = assignee;
      list[at] = merged;
    }
  }
  return list;
}

/**
 * Implement starts only when the user has confirmed every review-checklist item, by ticking it
 * or by answering the agent's question about it, and when the converge loop is still allowed to run.
 * @param {RequirementItem} req */
function assertImplementAllowed(req) {
  if (req.stage !== "implement") return;
  if (!req.tasks.length) throw new Error("Implement needs at least one task");
  const open = req.checklist.filter((c) => !c.checked && !c.resolved);
  if (open.length) {
    throw new Error(`Checklist not confirmed yet (${open.map((c) => c.id).join(", ")}): ask the user in the page about each unchecked item before implementing`);
  }
  const rounds = req.convergeReports.filter((r) => r.verdict !== "Converged").length;
  if (rounds >= CONVERGE_LOOP_LIMIT && req.loopApproval?.afterReport !== rounds) {
    throw new Error(`The converge loop has run ${rounds} rounds without converging. Wait for the user; to continue on their explicit instruction, patch loopApproval: { note, afterReport: ${rounds} }`);
  }
}

/**
 * With a manual start nothing leaves "todo" until the user clicks 开始实现. `started` is derived
 * from the page's own event, so the agent cannot start on its own. Setting the stage to Implement
 * is free: that is what makes the page ask.
 * @param {TaskItem[]} beforeTasks @param {RequirementItem} after */
function assertNotWaitingForStart(beforeTasks, after) {
  if (after.implement?.start !== "manual" || after.implement.started) return;
  const was = new Map(beforeTasks.map((task) => [task.id, task.status]));
  const moved = after.tasks.filter((task) => task.status !== "todo" && (!was.has(task.id) || was.get(task.id) === "todo"));
  if (moved.length) {
    throw new Error(`Requirement ${after.id} is waiting for the user to start Implement: set agent.status to "waiting", say so in agent.message, and wait. ${moved.map((task) => task.id).join(", ")} cannot leave "todo" before implement.start`);
  }
}

/**
 * Checklist items merge by id. Only the user ticks: a patch may add items or record the user's
 * answer in `resolved`, never set `checked`.
 * @param {ChecklistItem[]} current @param {any} incoming */
function mergeChecklist(current, incoming) {
  const list = [...current];
  if (!Array.isArray(incoming)) return list;
  for (const entry of incoming) {
    if (!entry || typeof entry.id !== "string" || !entry.id.trim()) throw new Error("Each checklist entry needs an id");
    if ("checked" in entry) {
      throw new Error(`Checklist item ${entry.id}: only the user can tick it. Record their answer with "resolved" instead`);
    }
    const at = list.findIndex((c) => c.id === entry.id);
    if (at === -1) {
      if (typeof entry.text !== "string" || !entry.text.trim() || typeof entry.stage !== "string") {
        throw new Error(`New checklist item ${entry.id} needs a stage and text`);
      }
      list.push({ id: entry.id, stage: entry.stage, text: entry.text.trim(), checked: false, ...(entry.resolved ? { resolved: String(entry.resolved) } : {}) });
    } else {
      list[at] = {
        ...list[at],
        ...(entry.text !== undefined ? { text: String(entry.text) } : {}),
        ...(entry.resolved !== undefined ? { resolved: String(entry.resolved) } : {}),
      };
    }
  }
  return list;
}

/** @param {any} value @param {string} now @returns {Record<string, unknown>} */
function suiteField(value, now) {
  if (value === undefined || value === null) return {};
  if (!value || typeof value !== "object" || typeof value.command !== "string" || !Number.isSafeInteger(value.passed) || !Number.isSafeInteger(value.failed)) {
    throw new Error("suite needs a command and integer passed and failed counts");
  }
  return { suite: { command: value.command, passed: value.passed, failed: value.failed, at: typeof value.at === "string" ? value.at : now } };
}

/** The user's go-ahead for one more converge round past the limit. `null` withdraws it. */
/** @param {any} value @returns {Record<string, unknown>} */
function loopApprovalField(value) {
  if (value === undefined) return {};
  if (value === null) return { loopApproval: undefined };
  if (!value || typeof value.note !== "string" || !value.note.trim() || !Number.isSafeInteger(value.afterReport)) {
    throw new Error("loopApproval needs the user's note and afterReport (the number of not-converged rounds so far)");
  }
  return { loopApproval: { note: value.note.trim(), afterReport: value.afterReport } };
}

/**
 * Reviews and converge reports are a history: a patch appends a new report, or records the
 * user's decision on a known one by id. The server stamps ids and times.
 * @template T
 * @param {T[]} current @param {any} incoming @param {"R" | "C"} prefix @param {string} now
 * @param {(entry: any, id: string, now: string) => T} validate @returns {T[]} */
function mergeReports(current, incoming, prefix, now, validate) {
  const name = prefix === "R" ? "reviews" : "convergeReports";
  if (incoming === undefined) return [...current];
  if (!Array.isArray(incoming)) throw new Error(`${name} must be an array`);
  const list = [...current];
  for (const entry of incoming) {
    if (!entry || typeof entry !== "object") throw new Error(`${name} entries must be objects`);
    const at = typeof entry.id === "string" ? list.findIndex((r) => /** @type {any} */ (r).id === entry.id) : -1;
    if (at === -1) {
      list.push(validate(entry, `${prefix}-${String(list.length + 1).padStart(3, "0")}`, now));
      continue;
    }
    const decision = entry.decision;
    if (!decision || !["rework", "pass"].includes(decision.action) || !Array.isArray(decision.findingIds)) {
      throw new Error(`Only a decision { action: "rework" | "pass", findingIds: [...] } may be merged into report ${entry.id}; anything else is a new report`);
    }
    const existing = /** @type {any} */ (list[at]);
    list[at] = { ...existing, decision: { action: decision.action, findingIds: decision.findingIds.map(String), at: now } };
  }
  return list;
}

/** @param {any} entry @param {string} id @param {string} now @returns {ReviewReport} */
function validateReview(entry, id, now) {
  if (!Array.isArray(entry.findings)) throw new Error(`Review ${id} needs a findings array`);
  /** @type {ReviewFinding[]} */
  const findings = entry.findings.map((/** @type {any} */ f, /** @type {number} */ index) => {
    if (!f || typeof f.title !== "string" || !f.title.trim()) throw new Error(`Review ${id}: finding ${index + 1} needs a title`);
    const severity = f.severity ?? "medium";
    if (!["high", "medium", "low"].includes(severity)) throw new Error(`Review ${id}: finding ${index + 1} severity must be high, medium or low`);
    return {
      id: typeof f.id === "string" ? f.id : `${id}-${index + 1}`,
      severity,
      title: f.title.trim(),
      detail: typeof f.detail === "string" ? f.detail : "",
      ...(Array.isArray(f.taskIds) ? { taskIds: f.taskIds.map(String) } : {}),
    };
  });
  return { id, at: now, summary: typeof entry.summary === "string" ? entry.summary : "", findings };
}

/** @param {any} entry @param {string} id @param {string} now @returns {ConvergeReport} */
function validateConvergeReport(entry, id, now) {
  if (entry.verdict !== "Converged" && entry.verdict !== "Not converged") throw new Error(`Converge report ${id}: verdict must be "Converged" or "Not converged"`);
  const gaps = (Array.isArray(entry.gaps) ? entry.gaps : []).map((/** @type {any} */ g) => ({
    title: String(g?.title ?? ""),
    detail: typeof g?.detail === "string" ? g.detail : "",
    ...(Array.isArray(g?.taskIds) ? { taskIds: g.taskIds.map(String) } : {}),
  }));
  return { id, at: now, verdict: entry.verdict, summary: typeof entry.summary === "string" ? entry.summary : "", gaps };
}

/**
 * The page never writes state.json, so the user's replies exist only in events.jsonl.
 * Merge them into each requirement's thread when the state is served; state.json keeps agent items only.
 * @param {State} state @param {any[]} events @returns {State}
 */
function projectThread(state, events) {
  return {
    ...state,
    requirements: state.requirements.map((req) => {
      const fromEvents = events
        // A checklist tick is the user's own bookkeeping; it does not belong in the conversation.
        .filter((e) => e && e.id === req.id && e.kind !== "req.delete" && !PAGE_ONLY_KINDS.has(e.kind))
        .map((e) => ({ who: /** @type {const} */ ("user"), stage: e.stage || "prd", action: String(e.kind), text: eventText(e), at: e.at }));
      const thread = [...req.thread, ...fromEvents];
      thread.sort((a, b) => String(a.at || "").localeCompare(String(b.at || "")));
      return { ...req, thread };
    }),
  };
}

/** @param {any} event @returns {string} */
function eventText(event) {
  if (typeof event.text === "string" && event.text.trim()) return event.text;
  if (event.kind === "req.create") return `新建需求「${event.title}」`;
  if (event.kind === "req.rename") return `重命名为「${event.title}」`;
  if (event.kind === "grill.send" || event.kind === "grill.finish") {
    // Keep in sync with grillSummary() in index.html.
    const parts = (Array.isArray(event.answers) ? event.answers : [])
      .map((/** @type {any} */ a) => `${String(a?.id || "").toUpperCase()} ${[a?.option, a?.text].filter(Boolean).join("：")}`);
    if (event.kind === "grill.finish") return parts.length ? `结束访谈，回答 ${parts.join("；")}` : "结束访谈";
    return parts.length ? `已作答 ${parts.join("；")}` : "";
  }
  // Keep in sync with STAGE_NAME and the approve handlers in index.html.
  // Before the tasks check: an approval from the task tab carries the list too.
  if (event.kind === "stage.approve") return `已批准「${STAGE_NAME[event.stage] || event.stage || ""}」`;
  if (event.kind === "implement.start") return "开始实现";
  if (Array.isArray(event.tasks)) return "已同步任务调整";
  if (event.kind === "review.decide") return event.action === "pass" ? "审查结论：通过，进入收敛" : `审查结论：要改（${Array.isArray(event.findingIds) ? event.findingIds.length : 0} 条发现）`;
  if (event.kind === "converge.continue") return "要求继续收敛循环";
  if (event.kind === "checklist.answer") return `确认清单项「${event.itemId}」`;
  return "已提交编辑";
}

/** The page's name for each stage, used in the thread text of an approval. */
/** @type {Record<string, string>} */
const STAGE_NAME = {
  grill: "访谈", prd: "PRD", design: "设计", spec: "Spec", plan: "Plan",
  tasks: "任务清单", implement: "Implement", review: "Review", converge: "Converge",
};

/** @param {string} dataDir @param {number} port */
async function startServer(dataDir, port) {
  const build = await selfBuild();
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/") {
        const html = await readFile(htmlPath, "utf8");
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        return res.end(html);
      }
      if (req.method === "GET" && url.pathname === "/api/health") {
        return sendJson(res, 200, { ok: true, build, pid: process.pid, script: __dirname });
      }
      if (req.method === "GET" && url.pathname === "/api/state") {
        const [state, events] = await Promise.all([readState(dataDir), readEvents(dataDir)]);
        return sendJson(res, 200, { state: projectThread(state, events), pendingCount: pendingEvents(state, events).length });
      }
      if (req.method === "POST" && url.pathname === "/api/event") {
        const body = await readJson(req);
        if (!body || typeof body.kind !== "string") return sendJson(res, 400, { error: "kind is required" });
        if (body.kind === "checklist.toggle" && (typeof body.id !== "string" || typeof body.itemId !== "string" || typeof body.checked !== "boolean")) {
          return sendJson(res, 400, { error: "checklist.toggle needs id, itemId and checked" });
        }
        // An executor that is not one would silently count as "no choice": reject it here instead.
        if (body.executor !== undefined && !EXECUTORS.includes(body.executor)) {
          return sendJson(res, 400, { error: `executor must be ${EXECUTOR_LIST}` });
        }
        if (body.start !== undefined && !START_MODES.includes(body.start)) {
          return sendJson(res, 400, { error: `start must be ${START_MODE_LIST}` });
        }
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

/** Hash of this file: lets `ensure` tell a server running older code from a current one. */
async function selfBuild() {
  return createHash("sha256").update(await readFile(fileURLToPath(import.meta.url))).digest("hex").slice(0, 12);
}

/** @param {unknown} url */
async function probe(url) {
  if (typeof url !== "string") return null;
  try {
    const res = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1500) });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

/** @param {{pid: number, url: string}} saved */
async function stopServer(saved) {
  try { process.kill(saved.pid); } catch { /* already gone */ }
  for (let i = 0; i < 30 && (await probe(saved.url))?.ok; i += 1) await delay(100);
}

/**
 * Start this project's page server, or reuse the running one. The page is read from disk on
 * every request, but the server code is not: a server started from an older server.mjs is replaced.
 * @param {string} dataDir */
async function ensureServer(dataDir) {
  const serverFile = join(dataDir, "server.json");
  const build = await selfBuild();
  /** @type {{url: string, pid: number} | null} */
  let stale = null;
  let foreign = false;
  try {
    const saved = JSON.parse(await readFile(serverFile, "utf8"));
    const health = await probe(saved.url);
    if (health?.ok) {
      if (health.build === build) {
        console.log(JSON.stringify({ url: saved.url, pid: saved.pid, started: false }));
        return;
      }
      // A pid read from disk is only stopped once the process behind it says it is this skill's server.
      if (health.pid === saved.pid && health.script === __dirname) stale = saved;
      else foreign = true;
    }
  } catch { /* no server.json, or nothing answers: start fresh */ }
  if (foreign) throw new Error("The saved server url is answered by another process; stop it yourself, then run ensure again");
  if (stale) await stopServer(stale);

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
  console.log(JSON.stringify({ url: info.url, pid: info.pid, started: true, ...(stale ? { restarted: true } : {}) }));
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
    await ensureServer(dataDir);
  } else if (cmd === "patch") {
    const filePath = opt(args, "--file");
    const raw = filePath ? await readFile(filePath, "utf8") : await readStdin();
    const patch = JSON.parse(raw);
    const [state, events] = await Promise.all([readState(dataDir), readEvents(dataDir)]);
    const next = applyPatch(state, patch, events);
    await writeState(dataDir, next);
    console.log(JSON.stringify({ ok: true, requirements: next.requirements.length, handled: next.agent.handled }));
  } else if (cmd === "poll") {
    const [state, events] = await Promise.all([readState(dataDir), readEvents(dataDir)]);
    console.log(JSON.stringify({ events: pendingEvents(state, events), handled: state.agent?.handled || 0 }));
  } else if (cmd === "wait") {
    const timeoutMs = Number(opt(args, "--timeout") || 1_800_000);
    const message = opt(args, "--message") || "等待你在页面中编辑或发送反馈";
    await writeState(dataDir, applyPatch(await readState(dataDir), { agent: { status: "waiting", message } }));
    const deadline = Date.now() + timeoutMs;
    /** @type {any[]} */
    let pending = [];
    while (Date.now() < deadline) {
      const [state, events] = await Promise.all([readState(dataDir), readEvents(dataDir)]);
      pending = pendingEvents(state, events);
      if (pending.length > 0) break;
      await delay(250);
    }
    if (pending.length === 0) {
      await writeState(dataDir, applyPatch(await readState(dataDir), { agent: { status: "idle", message: "等待超时" } }));
      throw new Error("WAIT_TIMEOUT");
    }
    await writeState(dataDir, applyPatch(await readState(dataDir), { agent: { status: "working", message: "已收到你的反馈，正在处理…" } }));
    console.log(JSON.stringify({ events: pending, latest: pending[pending.length - 1], handledThrough: pending[pending.length - 1].seq }));
  } else if (cmd === "show") {
    const [state, events] = await Promise.all([readState(dataDir), readEvents(dataDir)]);
    const req = projectThread(state, events).requirements.find((r) => r.id === args[0]);
    if (!req) throw new Error(`No requirement ${args[0] || "(give an id)"}`);
    // The remembered default rides along: it is what a requirement created next will start on.
    console.log(JSON.stringify({ ...req, defaults: state.defaults }, null, 2));
  } else {
    console.log("Usage: node server.mjs <serve|ensure|patch|wait|poll|show> [--dir <path>]");
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
}
