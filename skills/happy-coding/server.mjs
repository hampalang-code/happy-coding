#!/usr/bin/env node
import http from "node:http";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { appendFile, lstat, mkdir, readFile, rename, rmdir, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const htmlPath = join(__dirname, "index.html");

/** The pipeline a requirement walks: Grilling → PRD → Design → Spec → Plan → Build → Review. */
const STAGES = ["grill", "prd", "design", "spec", "plan", "build", "review", "done"];
/** Who may do a task: the main agent, or a subagent it dispatches. */
const EXECUTORS = ["main", "subagent"];
/** How Build begins once the Plan is approved: at once, or when the user clicks 开始实现. */
const START_MODES = ["auto", "manual"];
/** Where a subagent does its task: in a git worktree of its own, or in the main workspace on the current branch. */
const ISOLATIONS = ["worktree", "current-branch"];
/** The click on 开始实现: as the page sends it now, and as it sent it while the stage was called Implement. */
const START_EVENTS = ["build.start", "implement.start"];
/** Who does a task when nobody chose, how Build then starts, and where a subagent then works. */
const DEFAULT_EXECUTOR = "main";
const DEFAULT_START = "auto";
const DEFAULT_ISOLATION = "worktree";
/** The values as a message quotes them: `"a", "b" or "c"`. @param {readonly string[]} values */
const quotedOr = (values) => values.map((value) => `"${value}"`).join(", ").replace(/, ([^,]+)$/, " or $1");
const EXECUTOR_LIST = quotedOr(EXECUTORS);
const START_MODE_LIST = quotedOr(START_MODES);
const ISOLATION_LIST = quotedOr(ISOLATIONS);
/** Task fields that name who does it or where: a patch with `null` drops them, back to what the user chose. */
const ERASABLE_TASK_FIELDS = ["by", "isolated", "worktree", "onBranch", "baseline"];
/** A task's size, by how many files it is likely to touch. A bigger task is split further before it is planned. */
const TASK_SIZES = ["XS", "S", "M", "L"];
const TASK_SIZE_LIST = quotedOr(TASK_SIZES);
/** Task fields that are a list of lines, and those that are one piece of text. */
/** @type {readonly ["acceptance", "verify", "files"]} */
const TASK_LISTS = ["acceptance", "verify", "files"];
/** @type {readonly ["detail", "note", "seam", "tddReason"]} */
const TASK_TEXTS = ["detail", "note", "seam", "tddReason"];

/**
 * @typedef {"main" | "subagent"} Executor
 * @typedef {"auto" | "manual"} StartMode
 * @typedef {"worktree" | "current-branch"} Isolation
 * @typedef {{executor: Executor, start: StartMode, isolation: Isolation}} Settings
 * @typedef {{id: string, scope?: "design", round?: number, title: string, body?: string, options?: {k: string, text: string}[], rec?: {option?: string, text?: string, why?: string}, deps?: string[], status?: "open" | "answered", answer?: {option?: string, text?: string, accept?: boolean}}} GrillQuestion
 * @typedef {"XS" | "S" | "M" | "L"} TaskSize
 * @typedef {{head: string, dirty: Record<string, string | null>}} Baseline
 * @typedef {{id: string, title: string, status: "todo" | "doing" | "done", detail?: string, acceptance?: string[], verify?: string[], files?: string[], size?: TaskSize, note?: string, seam?: string, dependsOn?: string[], tdd?: "red" | "green" | "not-applicable", tddReason?: string, by?: Executor, redo?: boolean, isolated?: boolean, worktree?: {branch: string, base: string}, onBranch?: string, baseline?: Baseline}} TaskItem
 * @typedef {{command: string, passed: number, failed: number, at: string}} SuiteResult
 * @typedef {"critical" | "important" | "suggestion"} Severity
 * @typedef {"correctness" | "readability" | "architecture" | "security" | "performance"} Dimension
 * @typedef {{id: string, severity: Severity, dimension: Dimension, title: string, detail: string, file?: string, taskIds?: string[], agentNote?: AgentNote}} ReviewFinding
 * @typedef {{testsReviewed?: boolean, buildVerified?: boolean, securityChecked?: boolean, notes?: string}} Verification
 * @typedef {{id: string, at: string, reviewer: "main" | "subagent", fixedPoint?: string, verdict?: "APPROVE" | "REQUEST CHANGES", overview: string, findings: ReviewFinding[], wellDone: string[], verification?: Verification, decision?: {action: "rework" | "pass", findingIds: string[], at: string}}} ReviewReport
 * @typedef {{stance: "agree" | "disputed", text: string}} AgentNote
 * @typedef {{id?: string, who: "user" | "agent", stage?: string, action?: string, text: string, at?: string}} ThreadItem
 * @typedef {{id: string, title: string, stage: string, grillReady?: boolean, designReady?: boolean, questions: GrillQuestion[], prd: string, design: string, spec: string, plan: string, tasks: TaskItem[], suite?: SuiteResult, reviews: ReviewReport[], build?: {started: boolean, enteredAfter: number}, thread: ThreadItem[], updatedAt: string}} RequirementItem
 * @typedef {{project: string, agent: {status: "idle" | "working" | "waiting", message: string, handled: number, since: string}, activeId: string | null, requirements: RequirementItem[], settings: Settings}} State
 */

/** @param {string} dataDir @returns {State} */
function defaultState(dataDir) {
  return {
    project: basename(dirname(dataDir)) || "project",
    agent: { status: "idle", message: "", handled: 0, since: new Date().toISOString() },
    activeId: null,
    requirements: [],
    settings: { executor: DEFAULT_EXECUTOR, start: DEFAULT_START, isolation: DEFAULT_ISOLATION },
  };
}

/**
 * Reads state.json with what the page sent folded in and the user's choices derived, so every
 * reader (agent command, page, gate) sees the same thing.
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
  return deriveChoices(foldPageEdits(migrate(/** @type {State} */ (state)), events), events);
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

/** Events the agent still has to react to: the new ones. */
/** @param {{agent?: {handled?: number}}} state @param {any[]} events */
function pendingEvents(state, events) {
  return events.filter((e) => e && e.seq > (state.agent?.handled || 0));
}

/**
 * Older state files named the PRD `requirement`, gave the task list a stage of its own, ended
 * in a converge loop and called Build Implement, checked every document with a checklist, chose
 * an executor per requirement and per task, and wrote a review as one list of findings. Bring
 * each of those up to date. Rewritten in memory; the next write persists it.
 * @param {State} state @returns {State}
 */
function migrate(state) {
  state.requirements = Array.isArray(state.requirements) ? state.requirements : [];
  // The remembered executor is the project's setting now.
  delete /** @type {any} */ (state).defaults;
  for (const req of state.requirements) {
    const legacy = /** @type {any} */ (req);
    if (legacy.stage === "requirement") req.stage = "prd";
    if (legacy.stage === "tasks") req.stage = "plan";
    // Build was called Implement once: the stage and the field that remembers when it was entered.
    if (legacy.stage === "implement") req.stage = "build";
    if (legacy.implement) {
      if (req.build === undefined) req.build = legacy.implement;
      delete legacy.implement;
    }
    // The loop that followed Review is gone: its check against the Spec is the Review's Spec axis now.
    // Converged needs nothing more; anything else starts again at Build, where Review follows.
    if (legacy.stage === "converge") {
      const last = Array.isArray(legacy.convergeReports) ? legacy.convergeReports.at(-1) : undefined;
      req.stage = last?.verdict === "Converged" ? "done" : "build";
    }
    if (typeof req.prd !== "string") req.prd = typeof legacy.requirement === "string" ? legacy.requirement : "";
    delete legacy.requirement;
    delete legacy.checklist;
    delete legacy.loopApproval;
    delete legacy.convergeReports;
    req.questions = Array.isArray(req.questions) ? req.questions : [];
    if (typeof req.design !== "string") req.design = "";
    if (typeof req.spec !== "string") req.spec = "";
    if (typeof req.plan !== "string") req.plan = "";
    req.tasks = Array.isArray(req.tasks) ? req.tasks : [];
    // Who does a task is a setting of the project now, not of the task.
    for (const task of req.tasks) delete /** @type {any} */ (task).assignee;
    req.reviews = (Array.isArray(req.reviews) ? req.reviews : []).map(migrateReport);
    req.thread = Array.isArray(req.thread) ? req.thread : [];
    for (const item of req.thread) if (item.stage === "implement") item.stage = "build";
  }
  return state;
}

/** The stages whose tab is a document the user can edit and send. */
const DOCUMENT_STAGES = ["prd", "design", "spec", "plan"];
/** What the Plan tab lets the user change on a task that exists. Its progress, its test seam and its dispatch are the agent's. */
const TASK_EDIT_FIELDS = ["title", "detail", "acceptance", "verify", "dependsOn", "files", "size"];

/**
 * What the page sent and the agent has not handled yet is already part of the state: the user's
 * edits to documents, the shape of the task list, and the requirements they created, renamed and
 * deleted. Until the agent handles the event, a poll never shows the user their own edit undone,
 * and every write saves what was folded — the write that raises `agent.handled` included.
 *
 * Each event is folded as a patch through the same gates the agent's patches go by. An edit the
 * server would refuse from the agent is not folded either — a list that does not validate, a task
 * marked done without its tests, a task moved while a manual start is waited for: the event stays
 * the agent's to answer. An event the agent handled is the agent's alone: it overrides nothing
 * any more.
 * @param {State} state @param {any[]} events @returns {State}
 */
function foldPageEdits(state, events) {
  const handled = state.agent?.handled || 0;
  for (const event of events) {
    if (!event || !(event.seq > handled)) continue;
    const item = pageEditOf(event, state);
    if (!item) continue;
    const before = new Map(state.requirements.map((r) => [r.id, r.updatedAt]));
    try {
      // Stamped with when it was sent, so that reading twice gives the same state.
      const next = applyPatch(state, { requirements: [item] }, events, typeof event.at === "string" ? event.at : undefined);
      for (const req of next.requirements) {
        const written = before.get(req.id) || "";
        // An edit sent before the agent's last write does not make the requirement look older than that write.
        if (written > req.updatedAt) req.updatedAt = written;
      }
      state = next;
    } catch {
      // Refused, as the agent's own patch for it would be.
    }
  }
  return state;
}

/**
 * The patch that mirrors what the page sent, by the rule SKILL.md gives for mirroring each kind
 * of event. A task the state already has brings only what the user can edit on the Plan tab, so
 * the page's snapshot of it never sets a status, a test result or anything else of the agent's back.
 * @param {any} event @param {State} state @returns {any} */
function pageEditOf(event, state) {
  if (typeof event.id !== "string" || !event.id.trim()) return null;
  if (event.kind === "req.create") return typeof event.title === "string" ? { id: event.id, title: event.title } : null;
  const req = state.requirements.find((r) => r.id === event.id);
  if (!req) return null;
  if (event.kind === "req.delete") return { id: event.id, delete: true };
  if (event.kind === "req.rename") return typeof event.title === "string" ? { id: event.id, title: event.title } : null;
  /** @type {any} */
  const item = { id: event.id };
  let edits = false;
  if (typeof event.content === "string" && DOCUMENT_STAGES.includes(event.stage)) {
    item[event.stage] = event.content;
    edits = true;
  }
  if (Array.isArray(event.tasks) && (event.stage === "plan" || event.kind === "task.veto")) {
    const existing = new Set(req.tasks.map((task) => task.id));
    const removed = (Array.isArray(event.removedTaskIds) ? event.removedTaskIds : []).map((/** @type {string} */ id) => ({ id, delete: true }));
    const edited = event.tasks.map((/** @type {any} */ task) => {
      if (!existing.has(task?.id)) return task;
      const fields = TASK_EDIT_FIELDS.filter((field) => task[field] !== undefined);
      return { id: task.id, ...Object.fromEntries(fields.map((field) => [field, task[field]])) };
    });
    item.tasks = [...removed, ...edited];
    edits = true;
  }
  return edits ? item : null;
}

/**
 * What a choice of a setting in an event amounts to, if it carries a valid one. The choice is made
 * in the top bar now; before that the Task tab and the start banner sent it with their own events,
 * so those count too.
 * @param {any} event @returns {{executor?: Executor, start?: StartMode, isolation?: Isolation}}
 */
function settingChoice(event) {
  if (!event || typeof event !== "object") return {};
  const current = event.kind === "settings.change";
  const legacy = START_EVENTS.includes(event.kind) || ((event.kind === "stage.approve" || event.kind === "stage.send") && event.stage === "tasks");
  if (!current && !legacy) return {};
  return {
    ...(EXECUTORS.includes(event.executor) ? { executor: /** @type {Executor} */ (event.executor) } : {}),
    ...(START_MODES.includes(event.start) ? { start: /** @type {StartMode} */ (event.start) } : {}),
    ...(current && ISOLATIONS.includes(event.isolation) ? { isolation: /** @type {Isolation} */ (event.isolation) } : {}),
  };
}

/**
 * The user's choices belong to the user: they are made in the page and arrive as events. The server
 * derives them on every read, so there is nothing for the agent to write and nothing to get wrong.
 *
 * - `settings` are the project's, and every requirement's tasks go by them: the latest executor and
 *   start mode chosen anywhere.
 * - `enteredAfter` on a requirement is the last event there was when it last entered Build. The
 *   server records it on every entry, so coming back to Build asks for a fresh start.
 * - `started` says whether that entry may run. It does when the start mode in force at the entry was
 *   `auto`, so switching to manual never stops a round that is running; or when the user clicked
 *   开始实现 since the entry; or when they switched to `auto` since, which counts as starting this
 *   round (and switching back to manual later applies to the next entry).
 * @param {State} state @param {any[]} events @returns {State}
 */
function deriveChoices(state, events) {
  /** @param {any[]} list @returns {Executor | undefined} */
  const lastExecutor = (list) => /** @type {Executor | undefined} */ (list.map(settingChoice).findLast((choice) => choice.executor)?.executor);
  /** @param {any[]} list @returns {StartMode | undefined} */
  const lastStart = (list) => /** @type {StartMode | undefined} */ (list.map(settingChoice).findLast((choice) => choice.start)?.start);
  /** @param {any[]} list @returns {Isolation | undefined} */
  const lastIsolation = (list) => /** @type {Isolation | undefined} */ (list.map(settingChoice).findLast((choice) => choice.isolation)?.isolation);
  const sent = events.filter((e) => e);
  for (const req of state.requirements) {
    const enteredAfter = req.build?.enteredAfter ?? 0;
    const since = sent.filter((e) => e.seq > enteredAfter);
    req.build = {
      started: (lastStart(sent.filter((e) => e.seq <= enteredAfter)) ?? DEFAULT_START) === "auto"
        || since.some((e) => (START_EVENTS.includes(e.kind) && e.id === req.id) || settingChoice(e).start === "auto"),
      enteredAfter,
    };
  }
  state.settings = { executor: lastExecutor(sent) ?? DEFAULT_EXECUTOR, start: lastStart(sent) ?? DEFAULT_START, isolation: lastIsolation(sent) ?? DEFAULT_ISOLATION };
  return state;
}

/**
 * @param {State} state @param {Record<string, any>} patch
 * @param {any[]} [events] The events there are when the patch is applied: entering Build is recorded against them and the user's choices are derived before gating.
 * @param {string} [at] What counts as now; a folded page edit is stamped with the time it was sent, so reading twice gives the same state.
 * @returns {State} */
function applyPatch(state, patch, events = [], at) {
  const eventCount = events.length;
  const beforeTasks = new Map(state.requirements.map((r) => [r.id, r.tasks]));
  const now = at ?? new Date().toISOString();
  const next = structuredClone(state);
  if ("settings" in patch || "defaults" in patch) {
    throw new Error("settings is derived by the server from the page's events and cannot be patched");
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
      if ("build" in item) {
        throw new Error(`Requirement ${item.id}: build is derived by the server from the page's events and cannot be patched`);
      }
      if (idx === -1) {
        if (typeof item.title !== "string" || !item.title.trim()) {
          throw new Error(`New requirement ${item.id} requires title`);
        }
        const tasks = mergeTasks([], item.tasks);
        assertTasksValid(tasks);
        const questions = assertQuestionsValid([], item.questions);
        /** @type {RequirementItem} */
        const created = {
          id: item.id,
          title: item.title.trim(),
          stage: item.stage || "grill",
          grillReady: Boolean(item.grillReady),
          designReady: Boolean(item.designReady),
          questions,
          prd: typeof item.prd === "string" ? item.prd : "",
          design: typeof item.design === "string" ? item.design : "",
          spec: typeof item.spec === "string" ? item.spec : "",
          plan: typeof item.plan === "string" ? item.plan : "",
          tasks,
          ...suiteField(item.suite, now),
          reviews: mergeReviews([], item.reviews, now),
          thread: Array.isArray(item.thread) ? item.thread.map((/** @type {ThreadItem} */ m) => ({ ...m, at: m.at || now })) : [],
          updatedAt: now,
        };
        // A requirement born in Build has entered it now.
        if (created.stage === "build") created.build = { started: false, enteredAfter: eventCount };
        assertBuildAllowed(created);
        next.requirements.push(created);
        if (!next.activeId) next.activeId = created.id;
      } else {
        const cur = next.requirements[idx];
        const appended = Array.isArray(item.thread)
          ? item.thread.map((/** @type {ThreadItem} */ m) => ({ ...m, at: m.at || now }))
          : [];
        const questions = assertQuestionsValid(cur.questions || [], item.questions);
        const tasks = mergeTasks(cur.tasks, item.tasks);
        assertTasksValid(tasks);
        const updated = {
          ...cur,
          ...(item.title !== undefined ? { title: String(item.title).trim() } : {}),
          ...(item.stage !== undefined ? { stage: item.stage } : {}),
          ...(item.grillReady !== undefined ? { grillReady: Boolean(item.grillReady) } : {}),
          ...(item.designReady !== undefined ? { designReady: Boolean(item.designReady) } : {}),
          questions,
          ...(item.prd !== undefined ? { prd: String(item.prd) } : {}),
          ...(item.design !== undefined ? { design: String(item.design) } : {}),
          ...(item.spec !== undefined ? { spec: String(item.spec) } : {}),
          ...(item.plan !== undefined ? { plan: String(item.plan) } : {}),
          tasks,
          ...(item.suite === null ? { suite: undefined } : suiteField(item.suite, now)),
          ...(item.reviews !== undefined ? { reviews: mergeReviews(cur.reviews, item.reviews, now) } : {}),
          thread: [...cur.thread, ...appended],
          updatedAt: now,
        };
        // Entering Build is the server's to notice: a manual start counts from here.
        if (item.stage === "build" && cur.stage !== "build") {
          updated.build = { started: false, ...cur.build, enteredAfter: eventCount };
        }
        assertBuildAllowed(/** @type {RequirementItem} */ (updated));
        assertDesignInterviewed(cur, /** @type {RequirementItem} */ (updated), events);
        next.requirements[idx] = /** @type {RequirementItem} */ (updated);
      }
    }
    // Derive before checking the manual-start gate so re-entering Build and starting a task
    // in the same patch sees the newly reset `started: false`.
    deriveChoices(next, events);
    for (const req of next.requirements) assertNotWaitingForStart(beforeTasks.get(req.id) || [], req);
  }
  return next;
}

/**
 * Questions merge by id: an entry with a known id changes what it names, an unknown one is appended.
 * A question names the questions its answer depends on, and those must exist, as a task's must.
 * A question of the design interview says so in `scope`; anything else there would take it out of
 * both interviews' panels, so it refuses the patch.
 * @param {GrillQuestion[]} current @param {any} incoming @returns {GrillQuestion[]}
 */
function assertQuestionsValid(current, incoming) {
  const questions = [...current];
  if (!Array.isArray(incoming)) return questions;
  for (const q of incoming) {
    if (!q || typeof q.id !== "string") continue;
    const at = questions.findIndex((existing) => existing.id === q.id);
    if (at === -1) questions.push({ status: "open", ...q });
    else questions[at] = { ...questions[at], ...q };
  }
  const ids = new Set(questions.map((question) => question.id));
  for (const question of questions) {
    const deps = question.deps === undefined ? [] : question.deps;
    if (!Array.isArray(deps) || deps.some((dep) => typeof dep !== "string" || !ids.has(dep))) {
      throw new Error(`Question ${question.id}: deps must list ids of questions in this requirement`);
    }
    if (question.scope !== undefined && question.scope !== "design") {
      throw new Error(`Question ${question.id}: scope must be "design"`);
    }
  }
  return questions;
}

/** Whether a requirement has a Design document yet. @param {RequirementItem} req */
const hasDesign = (req) => Boolean(typeof req.design === "string" && req.design.trim());

/**
 * The Design is written once the user has confirmed the design interview: the first document a
 * requirement gets needs the page's `grill.finish` for that interview. The confirmation of the
 * first interview, the one before the PRD, does not count. A design that is rewritten afterwards
 * is not held back, nor is a requirement that was created with one.
 * @param {RequirementItem} cur @param {RequirementItem} next @param {any[]} events */
function assertDesignInterviewed(cur, next, events) {
  if (hasDesign(cur) || !hasDesign(next)) return;
  const confirmed = events.some((e) => e && e.kind === "grill.finish" && e.stage === "design" && e.id === next.id);
  if (!confirmed) {
    throw new Error(`Requirement ${next.id} is waiting for the user to confirm the design interview: ask the design tree's questions in rounds and wait for 确认共识，生成 Design before writing the design document`);
  }
}

/**
 * Tasks must be finishable and small enough to do: valid TDD state, dependencies that exist and do
 * not loop, a size a task can have, and the Plan's fields in the shape the page edits them in.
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
    if (task.size !== undefined && !TASK_SIZES.includes(task.size)) {
      throw new Error(`Task ${task.id}: size must be ${TASK_SIZE_LIST}: a bigger task is split further`);
    }
    for (const field of TASK_LISTS) {
      const lines = task[field];
      if (lines !== undefined && (!Array.isArray(lines) || lines.some((/** @type {any} */ line) => typeof line !== "string"))) {
        throw new Error(`Task ${task.id}: ${field} must be a list of lines`);
      }
    }
    for (const field of TASK_TEXTS) {
      if (task[field] !== undefined && typeof task[field] !== "string") throw new Error(`Task ${task.id}: ${field} must be text`);
    }
    if (task.by !== undefined && !EXECUTORS.includes(task.by)) {
      throw new Error(`Task ${task.id}: by must be ${EXECUTOR_LIST}`);
    }
    for (const flag of /** @type {const} */ (["redo", "isolated"])) {
      if (task[flag] !== undefined && typeof task[flag] !== "boolean") {
        throw new Error(`Task ${task.id}: ${flag} must be true or false`);
      }
    }
    if (task.worktree !== undefined && !(typeof task.worktree?.branch === "string" && typeof task.worktree?.base === "string")) {
      throw new Error(`Task ${task.id}: worktree needs the branch and the commit it started from`);
    }
    if (task.onBranch !== undefined && typeof task.onBranch !== "string") throw new Error(`Task ${task.id}: onBranch must be text`);
    const baseline = /** @type {any} */ (task.baseline);
    if (baseline !== undefined && !(typeof baseline?.head === "string" && typeof baseline.dirty === "object" && baseline.dirty !== null && !Array.isArray(baseline.dirty))) {
      throw new Error(`Task ${task.id}: baseline needs the commit and the uncommitted files it started from`);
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
 * Tasks merge by id, so one task moves forward (`{ id, status: "doing" }`) or a finding the user
 * accepted is appended without resending the whole list and losing the other tasks' fields.
 * `{ id, delete: true }` removes one. `{ id, by: null }` drops what a command set, so the task is
 * back to what the user chose. The merged list must still be valid: a dependency whose task is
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
    // `null` drops a field a command set earlier, so the task is back to what the user chose.
    /** @type {any} */
    const merged = at === -1 ? { status: "todo" } : { ...list[at] };
    for (const [field, value] of Object.entries(entry)) {
      if (value === null && ERASABLE_TASK_FIELDS.includes(field)) delete merged[field];
      else merged[field] = value;
    }
    if (at === -1) {
      if (typeof entry.title !== "string" || !entry.title.trim()) throw new Error(`New task ${entry.id} needs a title`);
      list.push(merged);
    } else {
      list[at] = merged;
    }
  }
  return list;
}

/** Build needs something to do: the Plan's task list. @param {RequirementItem} req */
function assertBuildAllowed(req) {
  if (req.stage !== "build") return;
  if (!req.tasks.length) throw new Error("Build needs at least one task");
}

/**
 * With a manual start nothing leaves "todo" until the user clicks 开始实现. `started` is derived
 * from the page's own events, so the agent cannot start on its own. Setting the stage to Build
 * is free: that is what makes the page ask.
 * @param {TaskItem[]} beforeTasks @param {RequirementItem} after */
function assertNotWaitingForStart(beforeTasks, after) {
  if (after.build?.started !== false) return;
  const was = new Map(beforeTasks.map((task) => [task.id, task.status]));
  const moved = after.tasks.filter((task) => task.status !== "todo" && (!was.has(task.id) || was.get(task.id) === "todo"));
  if (moved.length) {
    throw new Error(`Requirement ${after.id} is waiting for the user to start Build: set agent.status to "waiting", say so in agent.message, and wait. ${moved.map((task) => task.id).join(", ")} cannot leave "todo" before build.start`);
  }
}

/** @param {any} value @param {string} now @returns {Record<string, unknown>} */
function suiteField(value, now) {
  if (value === undefined || value === null) return {};
  if (!value || typeof value !== "object" || typeof value.command !== "string" || !Number.isSafeInteger(value.passed) || !Number.isSafeInteger(value.failed)) {
    throw new Error("suite needs a command and integer passed and failed counts");
  }
  return { suite: { command: value.command, passed: value.passed, failed: value.failed, at: typeof value.at === "string" ? value.at : now } };
}

/**
 * Reviews are a history: a patch appends a new report, or records the user's decision on a known
 * one by id. The server stamps ids and times.
 * @param {ReviewReport[]} current @param {any} incoming @param {string} now @returns {ReviewReport[]} */
function mergeReviews(current, incoming, now) {
  if (incoming === undefined) return [...current];
  if (!Array.isArray(incoming)) throw new Error("reviews must be an array");
  const list = [...current];
  for (const entry of incoming) {
    if (!entry || typeof entry !== "object") throw new Error("reviews entries must be objects");
    const at = typeof entry.id === "string" ? list.findIndex((r) => r.id === entry.id) : -1;
    if (at === -1) {
      list.push(validateReview(entry, `R-${String(list.length + 1).padStart(3, "0")}`, now));
      continue;
    }
    const decision = entry.decision;
    if (!decision || !["rework", "pass"].includes(decision.action) || !Array.isArray(decision.findingIds)) {
      throw new Error(`Only a decision { action: "rework" | "pass", findingIds: [...] } may be merged into report ${entry.id}; anything else is a new report`);
    }
    list[at] = { ...list[at], decision: { action: decision.action, findingIds: decision.findingIds.map(String), at: now } };
  }
  return list;
}

/** What code-reviewer looks at a change through. */
const DIMENSIONS = ["correctness", "readability", "architecture", "security", "performance"];
const DIMENSION_LIST = quotedOr(DIMENSIONS);
/** How bad a finding is, as code-reviewer sorts them: a critical one must be fixed before the change is merged, an important one should be, a suggestion is there for later. */
const SEVERITIES = ["critical", "important", "suggestion"];
const SEVERITY_LIST = quotedOr(SEVERITIES);
/** What a reviewer concludes about a change. */
const VERDICTS = ["APPROVE", "REQUEST CHANGES"];
const VERDICT_LIST = quotedOr(VERDICTS);

/**
 * A report is code-reviewer's: what the reviewer concludes, an overview of the change, findings
 * that each say how bad they are and which dimension they are about, what was done well, and
 * how the reviewer made sure. The server stamps the report's id and numbers its findings.
 * @param {any} entry @param {string} id @param {string} now @returns {ReviewReport} */
function validateReview(entry, id, now) {
  if (!Array.isArray(entry.findings)) throw new Error(`Review ${id} needs a findings array`);
  if (!VERDICTS.includes(entry.verdict)) throw new Error(`Review ${id}: verdict must be ${VERDICT_LIST}`);
  const reviewer = reviewerOf(entry, `Review ${id}`);
  const findings = entry.findings.map((/** @type {any} */ f, /** @type {number} */ index) => {
    const where = `Review ${id}: finding ${index + 1}`;
    if (!f || typeof f.title !== "string" || !f.title.trim()) throw new Error(`${where} needs a title`);
    if (!SEVERITIES.includes(f.severity)) throw new Error(`${where} severity must be ${SEVERITY_LIST}`);
    if (!DIMENSIONS.includes(f.dimension)) throw new Error(`${where} dimension must be ${DIMENSION_LIST}`);
    return {
      id: `${id}-${index + 1}`,
      severity: f.severity,
      dimension: f.dimension,
      title: f.title.trim(),
      detail: typeof f.detail === "string" ? f.detail : "",
      ...(typeof f.file === "string" && f.file ? { file: f.file } : {}),
      ...(Array.isArray(f.taskIds) ? { taskIds: f.taskIds.map(String) } : {}),
      ...agentNoteField(f.agentNote, where),
    };
  });
  // code-reviewer's rule 4: don't approve code with Critical issues.
  if (entry.verdict === "APPROVE" && findings.some((/** @type {ReviewFinding} */ f) => f.severity === "critical")) {
    throw new Error(`Review ${id}: a report with a critical finding cannot be APPROVE; the verdict must be "REQUEST CHANGES"`);
  }
  return {
    id,
    at: now,
    reviewer,
    ...(typeof entry.fixedPoint === "string" && entry.fixedPoint ? { fixedPoint: entry.fixedPoint } : {}),
    verdict: entry.verdict,
    overview: typeof entry.overview === "string" ? entry.overview : "",
    findings,
    wellDone: wellDoneField(entry.wellDone, `Review ${id}`),
    ...verificationField(entry.verification, `Review ${id}`),
  };
}

/**
 * What was done well, as code-reviewer's rule 5 asks the reviewer to name. A report that names
 * nothing is kept as it is.
 * @param {any} value @param {string} where @returns {string[]} */
function wellDoneField(value, where) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((/** @type {any} */ line) => typeof line !== "string")) {
    throw new Error(`${where}: wellDone must be a list of lines`);
  }
  return value;
}

/**
 * How the reviewer made sure, as code-reviewer's Verification Story tells it. A report that says
 * nothing is kept as it is; a flag it does give is true or false.
 * @param {any} value @param {string} where @returns {{verification?: Verification}} */
function verificationField(value, where) {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${where}: verification must be an object`);
  /** @type {any} */
  const verification = {};
  for (const flag of ["testsReviewed", "buildVerified", "securityChecked"]) {
    if (value[flag] === undefined) continue;
    if (typeof value[flag] !== "boolean") throw new Error(`${where}: verification.${flag} must be true or false`);
    verification[flag] = value[flag];
  }
  if (value.notes !== undefined && typeof value.notes !== "string") throw new Error(`${where}: verification.notes must be text`);
  return { verification: { ...verification, ...(typeof value.notes === "string" ? { notes: value.notes } : {}) } };
}

/**
 * Where a finding of the two-axis review belongs. Its Standards axis reported a breach of a
 * documented standard, or a smell that was a judgement call; its Spec axis, and the one list
 * before it, were about whether the code does what the Spec asked.
 * @type {Record<string, Dimension>} */
const OLD_DIMENSIONS = { violation: "readability", judgement: "architecture" };
/** @type {Record<string, Severity>} */
const OLD_SEVERITIES = { high: "critical", medium: "important", low: "suggestion" };

/**
 * A report as an older version saved it: one list of findings, made against the Spec; later two
 * axes, Standards and Spec. Both become one list again, each finding on the dimension it was
 * about and at code-reviewer's level. No verdict was given at the time, so there is none, and
 * nothing was said about what was done well or how the reviewer made sure.
 * @param {any} old @returns {ReviewReport} */
function migrateReport(old) {
  if (!old.reviewer) old.reviewer = "main";
  // A report on the five dimensions carries its verdict.
  if (Array.isArray(old.findings) && typeof old.verdict === "string") return old;
  const standards = Array.isArray(old.standards?.findings) ? old.standards.findings : [];
  const spec = Array.isArray(old.spec?.findings) ? old.spec.findings : Array.isArray(old.findings) ? old.findings : [];
  const { findings, standards: _standards, spec: _spec, summary, ...rest } = old;
  /** @param {unknown} text */
  const said = (text) => (typeof text === "string" && text.trim() ? text.trim() : "");
  // Each summary keeps the name of the axis it summed up.
  const specSummary = said(old.spec ? old.spec.summary : summary);
  const overview = [
    said(old.standards?.summary) ? `Standards：${said(old.standards?.summary)}` : "",
    specSummary ? `${old.spec ? "Spec：" : ""}${specSummary}` : "",
  ].filter(Boolean).join("\n");
  /** @param {any[]} list @param {(category: string | undefined) => Dimension} dimensionOf */
  const moved = (list, dimensionOf) => list.map((/** @type {any} */ f) => {
    const { category, ...finding } = f;
    return { ...finding, severity: OLD_SEVERITIES[f.severity] ?? "important", dimension: dimensionOf(category) };
  });
  return /** @type {ReviewReport} */ ({
    ...rest,
    overview,
    findings: [...moved(standards, (category) => (category ? OLD_DIMENSIONS[category] : undefined) ?? "readability"), ...moved(spec, () => "correctness")],
    wellDone: [],
  });
}

/**
 * Who wrote a report: a subagent that only reports, or by default the main agent reviewing its
 * own work. The page tells the two apart, so the choice is checked against the two who work here.
 * Anything but an unset or a valid `reviewer` refuses the whole patch.
 * @param {any} entry @param {string} name @returns {"main" | "subagent"} */
function reviewerOf(entry, name) {
  const reviewer = entry.reviewer === undefined ? "main" : entry.reviewer;
  if (!EXECUTORS.includes(reviewer)) throw new Error(`${name}: reviewer must be ${EXECUTOR_LIST}`);
  return reviewer;
}

/** The stances the main agent may take on a finding or a gap of a review subagent. */
const STANCES = ["agree", "disputed"];

/**
 * The main agent's verdict on one finding of a review subagent: it agrees, or it calls the finding
 * a false positive, and either way it says why. A report keeps every finding, so the note never replaces one.
 * @param {any} note @param {string} where @returns {{agentNote?: AgentNote}}
 */
function agentNoteField(note, where) {
  if (note === undefined) return {};
  if (!note || typeof note !== "object" || !STANCES.includes(note.stance)) {
    throw new Error(`${where} agentNote stance must be ${STANCES.map((stance) => `"${stance}"`).join(" or ")}`);
  }
  if (typeof note.text !== "string" || !note.text.trim()) throw new Error(`${where} agentNote needs its reason in text`);
  return { agentNote: { stance: note.stance, text: note.text.trim() } };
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
        .filter((e) => e && e.id === req.id && e.kind !== "req.delete")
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
      .map((/** @type {any} */ a) => `${String(a?.id || "").toUpperCase()} ${[a?.option, a?.accept === true ? "采纳推荐" : "", a?.text].filter(Boolean).join("：")}`);
    if (event.kind === "grill.finish") return parts.length ? `结束访谈，回答 ${parts.join("；")}` : "结束访谈";
    return parts.length ? `已作答 ${parts.join("；")}` : "";
  }
  // Keep in sync with STAGE_NAME and the approve handlers in index.html.
  if (event.kind === "stage.approve") return `已批准「${STAGE_NAME[event.stage] || event.stage || ""}」`;
  if (START_EVENTS.includes(event.kind)) return "开始实现";
  if (Array.isArray(event.tasks)) return "已同步任务调整";
  if (event.kind === "review.decide") return event.action === "pass" ? "审查结论：通过，完成" : `审查结论：要改（${Array.isArray(event.findingIds) ? event.findingIds.length : 0} 条发现）`;
  return "已提交编辑";
}

/** The page's name for each stage, used in the thread text of an approval. The two stages that are gone stay, so an older approval still reads right. */
/** @type {Record<string, string>} */
const STAGE_NAME = {
  grill: "Grilling", prd: "PRD", design: "Design", spec: "Spec", plan: "Plan",
  implement: "Build", build: "Build", review: "Review", tasks: "Task", converge: "Converge",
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
        // An executor, a start mode or an isolation that is not one would silently count as "no choice": reject it here instead.
        if (body.executor !== undefined && !EXECUTORS.includes(body.executor)) {
          return sendJson(res, 400, { error: `executor must be ${EXECUTOR_LIST}` });
        }
        if (body.start !== undefined && !START_MODES.includes(body.start)) {
          return sendJson(res, 400, { error: `start must be ${START_MODE_LIST}` });
        }
        if (body.isolation !== undefined && !ISOLATIONS.includes(body.isolation)) {
          return sendJson(res, 400, { error: `isolation must be ${ISOLATION_LIST}` });
        }
        if (body.kind === "settings.change" && body.executor === undefined && body.start === undefined && body.isolation === undefined) {
          return sendJson(res, 400, { error: "settings.change needs an executor, a start or an isolation" });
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

// ---- Dispatching to subagents: git work the agent does not improvise ----

/** A failure of the dispatch commands, carrying the exit code their contract gives it. */
class CommandError extends Error {
  /** @param {string} message @param {number} [exitCode] */
  constructor(message, exitCode = 1) {
    super(message);
    this.exitCode = exitCode;
  }
}

/**
 * Runs git in `cwd`: resolves with stdout, or rejects with stderr. `input` is what its stdin is given.
 * @param {string} cwd @param {string[]} args @param {string} [input]
 */
function git(cwd, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn("git", ["-c", "core.quotepath=false", ...args], { cwd, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (c) => { out += String(c); });
    child.stderr.on("data", (c) => { err += String(c); });
    // A command that exits before reading its input closes the pipe first; that is not a failure of ours.
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? "");
    child.once("error", (problem) => reject(new CommandError(`git could not be started: ${problem.message}`)));
    child.once("close", (code) => (code === 0 ? resolve(out) : reject(new CommandError(err.trim() || out.trim()))));
  });
}

/** What a git command printed as NUL-separated entries. @param {string} cwd @param {string[]} args */
const gitList = async (cwd, args) => (await git(cwd, args)).split("\0").filter(Boolean);

/** The directory git calls the root of the repository `project` is in. @param {string} project */
const repoRoot = async (project) => (await git(project, ["rev-parse", "--show-toplevel"])).trim();

/**
 * Runs the project's test command. No shell: it is an executable and its arguments, so a wrapper
 * such as `npm` gives way to what it runs (`node --test …`).
 * @param {string[]} testCommand @param {string} cwd @returns {Promise<{code: number, output: string}>}
 */
function runTest(testCommand, cwd) {
  const [command, ...args] = testCommand;
  return new Promise((resolve) => {
    /** @type {{code: number, output: string}} */
    const result = { code: -1, output: "" };
    if (!command) return resolve({ ...result, output: "no test command was given" });
    // Only the tail is kept: it is what a failure message shows.
    const note = (/** @type {string} */ text) => { result.output = (result.output + text).slice(-2000); };
    const child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (c) => note(String(c)));
    child.stderr.on("data", (c) => note(String(c)));
    child.once("error", (problem) => { note(`\n${problem.message}`); resolve(result); });
    child.once("close", (code) => resolve({ code: code ?? -1, output: result.output }));
  });
}

/** How long a command waits for a lock another live process holds before it gives up. */
const LOCK_WAIT_MS = 30_000;
/** Recursion depth of `withLock` in this process: a command that already holds the lock may call `patchState`. */
let lockDepth = 0;

/** True while the process `pid` is one that can be running and can still be signalled, which is how "still running" is asked of it. @param {number} pid */
function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Runs `critical` while this process holds the project's lock, so two commands that read the state
 * and write it back never lose each other's changes, and two landings never interleave in the main
 * workspace. The lock names its holder; one left behind by a process that is gone is taken over.
 *
 * Windows lets another program hold the file open for a moment — an antivirus looking at a file
 * that was just written, say. A command then waits to take the lock, and is not failed by being
 * unable to remove it on its way out: what stays behind names a process that is gone, and the
 * next command takes it over.
 * @param {string} dataDir @param {() => Promise<T>} critical @returns {Promise<T>} @template T
 */
async function withLock(dataDir, critical) {
  if (lockDepth > 0) return critical();
  const file = join(dataDir, "lock");
  await mkdir(dataDir, { recursive: true });
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      await writeFile(file, String(process.pid), { flag: "wx" });
      break;
    } catch (/** @type {any} */ err) {
      if (err?.code !== "EEXIST") throw err;
      // Who holds it. A file that cannot be read is held by another program, and is not ours this moment either.
      const text = await readFile(file, "utf8").then((raw) => raw, () => null);
      const holder = text === null ? NaN : Number(text);
      if (text !== null && !isAlive(holder)) {
        // A lock nobody holds any more is free: take it, and let the next attempt race for it fairly.
        await rm(file, { force: true }).catch(() => {});
        continue;
      }
      if (Date.now() > deadline) {
        const who = Number.isInteger(holder) ? ` (pid ${holder})` : "";
        throw new CommandError(`Another happy-coding command${who} is writing ${dataDir}: wait for it and run this again`, 1);
      }
      await delay(50);
    }
  }
  lockDepth++;
  try {
    return await critical();
  } finally {
    lockDepth--;
    // Retried while another program still has the file open; what still stays is taken over as stale.
    await rm(file, { force: true, recursive: true, maxRetries: 10, retryDelay: 50 }).catch(() => {});
  }
}

/** Applies a patch the way `patch` does, gates included, and saves the state. @param {string} dataDir @param {Record<string, any>} patch */
async function patchState(dataDir, patch) {
  return withLock(dataDir, async () => {
    const [state, events] = await Promise.all([readState(dataDir), readEvents(dataDir)]);
    const next = applyPatch(state, patch, events);
    await writeState(dataDir, next);
    return next;
  });
}

/** @param {State} state @param {string} reqId @returns {RequirementItem} */
function requirementOf(state, reqId) {
  const req = state.requirements.find((r) => r.id === reqId);
  if (!req) throw new CommandError(`No requirement ${reqId}`);
  return req;
}

/** @param {RequirementItem} req @param {string} taskId @returns {TaskItem} */
function taskOf(req, taskId) {
  const task = req.tasks.find((t) => t.id === taskId);
  if (!task) throw new CommandError(`No task ${taskId} in ${req.id}`);
  return task;
}

const NOT_A_GIT_PROJECT = 'Not a git repository with commits, and dispatch needs both. Take the degraded path: record the task with patch as { "status": "doing", "by": "subagent", "isolated": false }, let the subagent work in the main workspace one task at a time, and tell the user it is not isolated';

/** @param {string} project */
async function assertGitProject(project) {
  const inside = await git(project, ["rev-parse", "--is-inside-work-tree"]).then((out) => out.trim() === "true", () => false);
  const hasCommits = inside && await git(project, ["rev-parse", "--verify", "--quiet", "HEAD"]).then(() => true, () => false);
  if (!hasCommits) throw new CommandError(NOT_A_GIT_PROJECT);
}

/** Removes a task's worktree and branch. One git cannot remove, say a file is held open, has its directory removed and is pruned. @param {string} root @param {string} worktree @param {string} branch */
async function dropWorktree(root, worktree, branch) {
  await git(root, ["worktree", "remove", "--force", worktree]).catch(() => {});
  await rm(worktree, { recursive: true, force: true }).catch(() => {});
  await git(root, ["worktree", "prune"]).catch(() => {});
  await git(root, ["branch", "-D", branch]).catch(() => {});
}

/** A file the branch added, and the directories it brought with them that are empty without it. @param {string} root @param {string} path */
async function removeAddedFile(root, path) {
  const normRoot = resolve(root);
  const file = resolve(normRoot, path);
  await rm(file, { force: true });
  for (let dir = dirname(file); dir.startsWith(normRoot) && dir !== normRoot; dir = dirname(dir)) {
    const emptied = await rmdir(dir).then(() => true, () => false);
    if (!emptied) break;
  }
}

/**
 * Puts each of these paths back as HEAD has it, in the index and the working tree alike, and
 * removes those HEAD does not know, with the directories they brought. Only these paths are
 * touched, so what the user staged elsewhere stays staged; none of them is staged here.
 * @param {string} root @param {string[]} changed */
async function restorePaths(root, changed) {
  if (!changed.length) return;
  /** @type {string[]} */
  const kept = [];
  for (const path of changed) {
    if (await git(root, ["cat-file", "-e", `HEAD:${path}`]).then(() => true, () => false)) kept.push(path);
  }
  // Out of the index first, so a file HEAD does not know has no copy left once it is removed.
  await git(root, ["reset", "-q", "--", ...changed]);
  if (kept.length) await git(root, ["checkout", "HEAD", "--", ...kept]);
  for (const path of changed) {
    if (!kept.includes(path)) await removeAddedFile(root, path);
  }
}

/**
 * Puts the current branch back as it was before a squash merge that is still only staged: the
 * index to HEAD, and every path the branch changed to its committed content, or gone if the
 * branch had added it. Only those paths are touched, and none of them held the user's work: that
 * was checked before the merge.
 * @param {string} root @param {string[]} changed */
async function undoMerge(root, changed) {
  await restorePaths(root, changed);
  // A squash leaves its message for the next commit. Do not leave that in the user's repository.
  const message = await git(root, ["rev-parse", "--git-path", "SQUASH_MSG"]).then((out) => out.trim(), () => "");
  if (message) await rm(resolve(root, message), { force: true });
}

/** The paths a branch changed since `base`, deletions and renames counted on both sides. @param {string} root @param {string} base @param {string} branch */
const changedPaths = (root, base, branch) => gitList(root, ["diff", "--no-renames", "--name-only", "-z", base, branch]);

/**
 * What git sees as uncommitted in `root`, each entry as its porcelain v1 gives it with `-z`: the
 * two status columns and the path, of a file changed, staged, deleted or untracked — a directory's
 * files one by one. Those under `own` are left out, when given.
 * @param {string} root @param {(path: string) => boolean} [own] @returns {Promise<{status: string, path: string}[]>}
 */
async function dirtyEntries(root, own) {
  /** @type {{status: string, path: string}[]} */
  const entries = (await gitList(root, ["status", "--porcelain=v1", "-z", "-uall", "--no-renames"])).map((/** @type {string} */ entry) => ({ status: entry.slice(0, 2), path: entry.slice(3) }));
  return own ? entries.filter((entry) => !own(entry.path)) : entries;
}

/**
 * The files among them that are uncommitted in the working tree alone, nothing of them staged.
 * What is staged is the user's: a subagent on the current branch never stages, so anything the
 * index holds beside HEAD was put there by the user, and is theirs to commit or unstage.
 * @param {{status: string, path: string}[]} entries */
const unstagedPaths = (entries) => entries.filter((entry) => entry.status === "??" || entry.status.startsWith(" ")).map((entry) => entry.path);

/**
 * Whether a file in the repository is the skill's own data: state, events, worktrees. A landing
 * on the current branch never commits them and a failure never puts them back, whatever a subagent
 * left there. None are when the data directory is outside the repository.
 * @param {string} root @param {string} dataDir @returns {(path: string) => boolean} */
function ownWithin(root, dataDir) {
  const own = relative(root, dataDir).split(sep).join("/");
  if (own === "" || own === ".." || own.startsWith("../")) return () => false;
  return (path) => path === own || path.startsWith(`${own}/`);
}

/**
 * What each of these files holds, as the blob git would give it: null for one that is not a file
 * git can read, a submodule say, which is then never found changed.
 * @param {string} root @param {string[]} paths @returns {Promise<Record<string, string | null>>} */
async function blobsOf(root, paths) {
  /** @type {Record<string, string | null>} */
  const blobs = Object.fromEntries(paths.map((path) => [path, null]));
  const files = [];
  for (const path of paths) {
    if (await lstat(join(root, path)).then((info) => info.isFile(), () => false)) files.push(path);
  }
  if (!files.length) return blobs;
  const hashes = (await git(root, ["hash-object", "--stdin-paths"], `${files.join("\n")}\n`)).trim().split("\n");
  files.forEach((path, at) => { blobs[path] = hashes[at] ?? null; });
  return blobs;
}

/**
 * Nothing is committed onto the current branch, and no task starts on one, while the user has
 * anything staged: the commit would take it along. It is theirs to commit or unstage.
 * @param {string} root @param {string} doing @param {string} then What becomes of the task meanwhile */
async function assertNothingStaged(root, doing, then) {
  const staged = await gitList(root, ["diff", "--cached", "--name-only", "-z"]);
  if (staged.length) {
    throw new CommandError(`${doing} is blocked by the staged changes in your index (${staged.join(", ")}): nothing was touched. Commit or unstage them yourself; ${then}`, 3);
  }
}

/**
 * A landing may merge into the current branch only where the user has nothing going: the merge
 * would overwrite their uncommitted changes, and the commit would take whatever they staged. With
 * either in the way nothing is touched, and the task waits for them.
 * @param {string} root @param {string} taskId @param {string[]} changed */
async function assertNothingOfTheUsers(root, taskId, changed) {
  await assertNothingStaged(root, `Landing ${taskId}`, "the task stays dispatched until then");
  const dirty = (await gitList(root, ["status", "--porcelain=v1", "-z", "--", ...changed])).map((/** @type {string} */ entry) => entry.slice(3));
  if (dirty.length) {
    throw new CommandError(`Landing ${taskId} is blocked by your uncommitted changes to ${dirty.join(", ")}: nothing was touched. Commit or move them yourself; the task stays dispatched until then`, 3);
  }
}

/**
 * Gives a task to a subagent on the current branch: nothing is created. What is uncommitted at
 * that moment is recorded with the task, so that landing commits only what the task changes and
 * a failure puts back only that. The index has to be empty: the commit at landing would take
 * whatever is staged.
 * @param {string} dataDir @param {string} reqId @param {string} taskId @param {string} root @param {string} base */
async function dispatchOnBranch(dataDir, reqId, taskId, root, base) {
  await assertNothingStaged(root, `Dispatching ${taskId}`, "dispatch again once they are gone");
  const branch = (await git(root, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
  const baseline = { head: base, dirty: await blobsOf(root, (await dirtyEntries(root, ownWithin(root, dataDir))).map((entry) => entry.path)) };
  await patchState(dataDir, {
    requirements: [{ id: reqId, tasks: [{ id: taskId, status: "doing", by: "subagent", isolated: false, onBranch: branch, baseline }] }],
  });
  console.log(JSON.stringify({ workspace: root, branch, base }));
}

/**
 * A subagent working in the main workspace without isolation runs alone: nothing is dispatched
 * beside it, since both would edit the same files and the first to land would commit them all. A
 * task bound for the current branch waits for every other subagent task, in a worktree or not:
 * landing that one merges into the workspace this one works in. Main-agent tasks are the agent's
 * to order. The gate is the whole project's: the workspace is one.
 * @param {State} state @param {string} reqId @param {string} taskId */
function assertRunningAlone(state, reqId, taskId) {
  /** @param {(task: TaskItem) => boolean} which @returns {string} */
  const inProgress = (which) => state.requirements
    .flatMap((req) => req.tasks.filter((task) => task.status === "doing" && task.by === "subagent" && which(task)).map((task) => `${task.id} of ${req.id}`))
    .join(", ");
  const unisolated = inProgress((task) => task.isolated === false);
  if (unisolated) {
    throw new CommandError(`Task ${taskId} of ${reqId} cannot be dispatched: ${unisolated} is being done in the main workspace, where only one task runs at a time. Wait until it lands or fails`);
  }
  const running = state.settings.isolation === "current-branch" ? inProgress(() => true) : "";
  if (running) {
    throw new CommandError(`Task ${taskId} of ${reqId} would work on the current branch, where only one task runs at a time, and ${running} is still in progress. Wait until it lands or fails`);
  }
}

/**
 * Gives a task to a subagent: in a worktree of its own, or on the current branch when that is
 * where the project sends subagents. Every check comes before anything is created, so a refused
 * dispatch leaves the repository as it was. The Plan's worktree setup is not run here: it is the
 * project's, and the agent runs it.
 * @param {string} dataDir @param {string} reqId @param {string} taskId */
async function dispatch(dataDir, reqId, taskId) {
  const state = await readState(dataDir);
  const req = requirementOf(state, reqId);
  const task = taskOf(req, taskId);
  if (req.stage !== "build") throw new CommandError(`Requirement ${reqId} is not in the build stage (it is at "${req.stage}")`);
  if (task.status !== "todo") throw new CommandError(`Task ${taskId} is not todo (it is "${task.status}")`);
  if (state.settings.executor !== "subagent") throw new CommandError(`Task ${taskId} is the main agent's under the project's executor; dispatch is for subagent tasks`);
  if (!req.build?.started) {
    throw new CommandError(`Task ${taskId} cannot be dispatched: requirement ${reqId} is waiting for the user to start Build`);
  }
  const waiting = (task.dependsOn || []).filter((dep) => req.tasks.find((t) => t.id === dep)?.status !== "done");
  if (waiting.length) throw new CommandError(`Task ${taskId} waits for ${waiting.join(", ")} to be done`);
  assertRunningAlone(state, reqId, taskId);
  await assertGitProject(dirname(dataDir));
  const root = await repoRoot(dirname(dataDir));
  const base = (await git(root, ["rev-parse", "HEAD"])).trim();
  if (state.settings.isolation === "current-branch") return dispatchOnBranch(dataDir, reqId, taskId, root, base);
  const branch = `happy-coding/${reqId}/${taskId}`;
  const worktree = join(dataDir, "worktrees", `${reqId}-${taskId}`);
  const taken = existsSync(worktree)
    || (await git(root, ["branch", "--list", branch])).trim() !== ""
    || (await git(root, ["worktree", "list", "--porcelain"])).includes(`branch refs/heads/${branch}\n`);
  if (taken) throw new CommandError(`Task ${taskId} still has a worktree or branch from an earlier dispatch: remove ${worktree} and ${branch} first`);
  await git(root, ["worktree", "add", "-b", branch, worktree, base]);
  try {
    await patchState(dataDir, {
      requirements: [{ id: reqId, tasks: [{ id: taskId, status: "doing", by: "subagent", isolated: true, worktree: { branch, base } }] }],
    });
  } catch (err) {
    await dropWorktree(root, worktree, branch);
    throw err;
  }
  console.log(JSON.stringify({ worktree, branch, base }));
}

/** The files that were already uncommitted when a task was dispatched, and hold something else now. @param {string} root @param {Baseline} baseline @returns {Promise<string[]>} */
async function touchedSince(root, baseline) {
  const now = await blobsOf(root, Object.keys(baseline.dirty));
  return Object.keys(baseline.dirty).filter((path) => baseline.dirty[path] !== null && now[path] !== baseline.dirty[path]);
}

/**
 * Lands a dispatched task: the branch is tested in its worktree, squashed into the current branch,
 * tested there, and only then committed as `<task>: <title>`. Anything that fails leaves the
 * current branch as it was and hands the task back to be redone. What the user has not committed
 * is never touched, staged or committed.
 * @param {string} dataDir @param {string} reqId @param {string} taskId @param {string[]} testCommand */
async function land(dataDir, reqId, taskId, testCommand) {
  const project = dirname(dataDir);
  const req = requirementOf(await readState(dataDir), reqId);
  const task = taskOf(req, taskId);
  // On the current branch a task counts as dispatched for as long as it is doing with its baseline.
  const onBranch = task.status === "doing" ? task.baseline : undefined;
  if (!task.worktree && !onBranch) throw new CommandError(`Task ${taskId} in ${reqId} is not dispatched: there is nothing to land`);
  if (!testCommand.length) throw new CommandError("Usage: node server.mjs land <requirement> <task> -- <test command>");
  const root = await repoRoot(project);
  if (onBranch) return landOnBranch(dataDir, reqId, task, onBranch, testCommand, root);
  const { branch, base } = /** @type {NonNullable<TaskItem["worktree"]>} */ (task.worktree);
  const worktree = join(dataDir, "worktrees", `${reqId}-${taskId}`);
  // Back to todo for the main agent to redo: nothing is left of the dispatch that was.
  const giveBack = async (/** @type {string} */ why) => {
    await dropWorktree(root, worktree, branch);
    await patchState(dataDir, { requirements: [{ id: reqId, tasks: [{ id: taskId, status: "todo", redo: true, by: null, isolated: null, worktree: null }] }] });
    throw new CommandError(`Landing ${taskId} failed: ${why}. The current branch is as it was, the worktree and branch are gone, and the task is back to todo, to be redone`, 2);
  };
  if ((await git(worktree, ["status", "--porcelain"])).trim()) return giveBack("its worktree is not clean");
  if ((await git(root, ["rev-list", "--count", `${base}..${branch}`])).trim() === "0") return giveBack("its branch has no new commit");
  const changed = await changedPaths(root, base, branch);
  if (!changed.length) return giveBack("its branch changes no files");
  // Asked before any test runs, so a user in the middle of something is told at once…
  await assertNothingOfTheUsers(root, taskId, changed);
  const inWorktree = await runTest(testCommand, worktree);
  if (inWorktree.code !== 0) return giveBack(`the tests failed in the worktree\n${inWorktree.output}`);
  // …and again right before the merge, which is the moment that matters.
  await assertNothingOfTheUsers(root, taskId, changed);
  const squashed = await git(root, ["merge", "--squash", branch]).then(() => true, () => false);
  if (!squashed) {
    await undoMerge(root, changed);
    return giveBack("the merge conflicts with commits on the current branch");
  }
  const inMain = await runTest(testCommand, root);
  if (inMain.code !== 0) {
    await undoMerge(root, changed);
    return giveBack(`the tests failed in the main workspace\n${inMain.output}`);
  }
  try {
    await git(root, ["commit", "-q", "-m", `${taskId}: ${task.title}`]);
  } catch (refused) {
    await undoMerge(root, changed);
    return giveBack(`the commit was refused\n${refused instanceof Error ? refused.message : String(refused)}`);
  }
  await dropWorktree(root, worktree, branch);
  await patchState(dataDir, { requirements: [{ id: reqId, tasks: [{ id: taskId, status: "done", tdd: "green", worktree: null }] }] });
  console.log(JSON.stringify({ ok: true, task: taskId, commit: (await git(root, ["rev-parse", "HEAD"])).trim() }));
}

/**
 * Lands a task that was done on the current branch. Only what became uncommitted after its
 * dispatch is committed, as `<task>: <title>`: a file that already held the user's changes is
 * left as it is, and named when the task changed it as well. Whatever fails puts the task's own
 * changes back, and hands it back to be redone. Nothing of the user's is touched, staged or
 * committed: what is staged is theirs, so nothing lands while anything is.
 * @param {string} dataDir @param {string} reqId @param {TaskItem} task @param {Baseline} baseline @param {string[]} testCommand @param {string} root */
async function landOnBranch(dataDir, reqId, task, baseline, testCommand, root) {
  const taskId = task.id;
  // Asked before anything else, so nothing the user staged is ever put back.
  await assertNothingStaged(root, `Landing ${taskId}`, "the task stays dispatched until then");
  const changed = unstagedPaths(await dirtyEntries(root, ownWithin(root, dataDir))).filter((path) => !(path in baseline.dirty));
  const touched = await touchedSince(root, baseline);
  /** @param {string} why */
  const giveBack = async (why) => {
    // Read again: the test run may have left files of its own behind.
    const left = unstagedPaths(await dirtyEntries(root, ownWithin(root, dataDir))).filter((path) => !(path in baseline.dirty));
    await restorePaths(root, [...new Set([...changed, ...left])]);
    await patchState(dataDir, { requirements: [{ id: reqId, tasks: [{ id: taskId, status: "todo", redo: true, by: null, isolated: null, onBranch: null, baseline: null }] }] });
    const apart = touched.length ? `, except in ${touched.join(", ")}, which already held your uncommitted changes before the dispatch` : "";
    throw new CommandError(`Landing ${taskId} failed: ${why}. The files the task changed are back as they were${apart}, and the task is back to todo, to be redone`, 2);
  };
  if (!changed.length && !touched.length) return giveBack("it changes no files");
  const inMain = await runTest(testCommand, root);
  if (inMain.code !== 0) return giveBack(`the tests failed in the main workspace\n${inMain.output}`);
  // Asked again right before the commit, which is the moment that matters.
  await assertNothingStaged(root, `Landing ${taskId}`, "the task stays dispatched until then");
  if (changed.length) {
    try {
      await git(root, ["add", "-A", "--", ...changed]);
      await git(root, ["commit", "-q", "-m", `${taskId}: ${task.title}`]);
    } catch (refused) {
      return giveBack(`the commit was refused\n${refused instanceof Error ? refused.message : String(refused)}`);
    }
  }
  await patchState(dataDir, { requirements: [{ id: reqId, tasks: [{ id: taskId, status: "done", tdd: "green", baseline: null }] }] });
  const commit = changed.length ? (await git(root, ["rev-parse", "HEAD"])).trim() : "";
  console.log(JSON.stringify({ ok: true, task: taskId, ...(commit ? { commit } : {}), ...(touched.length ? { leftUncommitted: touched } : {}) }));
}

/**
 * Ends a dispatch without a landing: the subagent failed or timed out, or its worktree could not
 * run the tests. The worktree and branch go, and the task is back to todo to be redone. For a
 * task done on the current branch, what it left in the workspace is put back as it was at its
 * dispatch; what the user had uncommitted before is left alone.
 * @param {string} dataDir @param {string} reqId @param {string} taskId */
async function fail(dataDir, reqId, taskId) {
  const project = dirname(dataDir);
  const req = requirementOf(await readState(dataDir), reqId);
  const task = taskOf(req, taskId);
  const root = await repoRoot(project).catch(() => project);
  const baseline = task.status === "doing" ? task.baseline : undefined;
  if (baseline) await restorePaths(root, unstagedPaths(await dirtyEntries(root, ownWithin(root, dataDir))).filter((path) => !(path in baseline.dirty)));
  await dropWorktree(root, join(dataDir, "worktrees", `${reqId}-${taskId}`), `happy-coding/${reqId}/${taskId}`);
  await patchState(dataDir, { requirements: [{ id: reqId, tasks: [{ id: taskId, status: "todo", redo: true, by: null, isolated: null, worktree: null, onBranch: null, baseline: null }] }] });
  console.log(JSON.stringify({ ok: true, task: taskId, redo: true }));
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
  const sep = args.indexOf("--");
  const end = sep === -1 ? args.length : sep;
  const i = args.slice(0, end).indexOf(flag);
  return i === -1 ? undefined : args[i + 1];
}

/**
 * Where a project keeps the skill's data: the directory `--dir` names, or `.happy-coding` at the
 * project's root. A project that used the skill while it was called happy-code has `.happy-code`
 * instead: the first command after the rename moves it, once, so that nothing the user made is
 * left behind. A project that has both keeps the new one.
 * @param {string | undefined} given @returns {Promise<string>}
 */
async function dataDirOf(given) {
  if (given) return given;
  const dir = join(process.cwd(), ".happy-coding");
  const before = join(process.cwd(), ".happy-code");
  if (!existsSync(dir) && existsSync(before)) {
    // A command that started at the same moment may have moved it first.
    await rename(before, dir).catch((/** @type {any} */ err) => { if (err?.code !== "ENOENT") throw err; });
  }
  return dir;
}

const [cmd = "help", ...args] = process.argv.slice(2);

try {
  const dataDir = await dataDirOf(opt(args, "--dir"));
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
    const next = await patchState(dataDir, patch);
    console.log(JSON.stringify({ ok: true, requirements: next.requirements.length, handled: next.agent.handled }));
  } else if (cmd === "poll") {
    const [state, events] = await Promise.all([readState(dataDir), readEvents(dataDir)]);
    console.log(JSON.stringify({ events: pendingEvents(state, events), handled: state.agent?.handled || 0 }));
  } else if (cmd === "wait") {
    const timeoutMs = Number(opt(args, "--timeout") || 1_800_000);
    const message = opt(args, "--message") || "等待你在页面中编辑或发送反馈";
    await patchState(dataDir, { agent: { status: "waiting", message } });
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
      await patchState(dataDir, { agent: { status: "idle", message: "等待超时" } });
      throw new Error("WAIT_TIMEOUT");
    }
    await patchState(dataDir, { agent: { status: "working", message: "已收到你的反馈，正在处理…" } });
    console.log(JSON.stringify({ events: pending, latest: pending[pending.length - 1], handledThrough: pending[pending.length - 1].seq }));
  } else if (cmd === "show") {
    const [state, events] = await Promise.all([readState(dataDir), readEvents(dataDir)]);
    const req = projectThread(state, events).requirements.find((r) => r.id === args[0]);
    if (!req) throw new Error(`No requirement ${args[0] || "(give an id)"}`);
    // The project's settings ride along: who does the next task, and whether Build waits for the user.
    console.log(JSON.stringify({ ...req, settings: state.settings }, null, 2));
  } else if (cmd === "dispatch") {
    // Held for the whole command: the worktree and the state that names it appear together or not at all.
    await withLock(dataDir, () => dispatch(dataDir, String(args[0]), String(args[1])));
  } else if (cmd === "fail") {
    await withLock(dataDir, () => fail(dataDir, String(args[0]), String(args[1])));
  } else if (cmd === "land") {
    const sep = args.indexOf("--");
    if (sep === -1) throw new CommandError("Usage: node server.mjs land <requirement> <task> -- <test command>");
    await withLock(dataDir, () => land(dataDir, String(args[0]), String(args[1]), args.slice(sep + 1)));
  } else {
    console.log("Usage: node server.mjs <serve|ensure|patch|wait|poll|show|dispatch|land|fail> [--dir <path>]");
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  // A dispatch command names the exit code its contract gives its failure; everything else is a 1.
  process.exitCode = /** @type {any} */ (err)?.exitCode ?? 1;
}
