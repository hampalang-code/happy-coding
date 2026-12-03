import { createHash, randomUUID } from "node:crypto";
import { open, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { formatRequirementId, isRequirementId, REQUIREMENT_FILE_PATTERN, requirementIdNumber } from "./requirement-id.mjs";
import { isRequirementState, validateTransition } from "./lifecycle.mjs";
import { isGithubRequirement } from "./github-mapping.mjs";
import { isTaskState } from "./task-rules.mjs";
import { collectGitEvidence } from "./evidence.mjs";
import { redactList, redactText } from "./redact.mjs";
import { runTestCommand } from "./test-runner.mjs";
import { criterionIds, currentCriteriaHash, doneBlockers, verificationEvidenceIds } from "./verification-rules.mjs";

/**
 * @typedef {object} Requirement
 * @property {string} id
 * @property {string} title
 * @property {string} problem
 * @property {string} state
 * @property {string[]} acceptanceCriteria
 * @property {string[]} nonGoals
 * @property {string[]} taskDrafts
 * @property {string[]} dependencies
 * @property {string[]} risks
 * @property {number} revision
 * @property {string} createdAt
 * @property {string} updatedAt
 * @property {{provider: "github", number: number, url: string, state: string, importedAt: string, syncedAt?: string, lastSyncedHash?: string, lastCommentSyncedAt?: string} | null} remote
 * @property {{id: string, title: string, state: "todo" | "doing" | "blocked" | "done", assignee: string, createdAt: string, updatedAt: string}[]} tasks
 * @property {string[]} labels
 * @property {boolean} blocked
 * @property {string} blockedReason
 * @property {{status: "failed-verification" | "missing-evidence", reason: string} | null} verification
 * @property {({id: string, type: "git" | "manual" | "agent-summary" | "test" | "github-pr", taskId?: string, createdAt: string, criteria?: string[]} & Record<string, unknown>)[]} evidence
 * @property {boolean} reopened
 * @property {string} reopenedReason
 * @property {{id: string, relation: "spawned-from" | "follow-up" | "related", feedbackId?: string}[]} relatedRequirements
 * @property {{id: string, body: string, source: "local" | "github", author: string, classification: "unclassified" | "discussion" | "defect" | "new-scope", suggestedClassification?: "discussion" | "defect" | "new-scope", confirmedBy?: string, confirmedAt?: string, reason?: string, relatedRequirementId?: string, remoteCommentId?: string, remoteUrl?: string, remoteCreatedAt?: string, syncedAt?: string, untrusted?: boolean, createdAt: string}[]} feedback
 * @property {"requirement" | "design" | "plan" | "tasks" | "done"} stage
 * @property {string} designDoc
 * @property {string} planDoc
 * @property {{state: "idle" | "working" | "waiting", stage: string, message: string, updatedAt: string}} agentStatus
 * @property {{id: string, stage: string, author: "user" | "agent", action: "comment" | "feedback" | "approve" | "update", body: string, edits?: {field: string, before: string, after: string}[], consumed: boolean, createdAt: string}[]} collabMessages
 * @property {string} [sourceHash]
 * @property {boolean} [externalModified]
 */

export class DomainError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {number} status
   * @param {object} [details]
   */
  constructor(code, message, status, details = {}) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export class RequirementStore {
  /** @param {string} cwd */
  constructor(cwd) {
    this.cwd = cwd;
    this.root = join(cwd, ".requirements");
    this.requirementsDir = join(this.root, "requirements");
    this.eventsDir = join(this.root, "events");
    this.locksDir = join(this.root, ".locks");
    this.tempDir = join(this.root, ".tmp");
    this.sequencePath = join(this.root, "sequence");
  }

  async init() {
    await Promise.all([
      mkdir(this.requirementsDir, { recursive: true }),
      mkdir(this.eventsDir, { recursive: true }),
      mkdir(this.locksDir, { recursive: true }),
      mkdir(this.tempDir, { recursive: true }),
    ]);
    try {
      await writeFile(
        join(this.root, ".gitignore"),
        ".locks/\n.tmp/\n.cache/\nlogs/\nlocal.json\n",
        { flag: "wx" },
      );
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
    }
  }

  /**
   * @param {{number: number, title: string, body: string, url: string, state: string}} issue
   */
  async importGithubIssue(issue) {
    if (!Number.isSafeInteger(issue.number) || issue.number < 1) throw new DomainError("VALIDATION_ERROR", "GitHub issue number must be positive", 400);
    const title = requiredText(issue.title, "title");
    const problem = issue.body.trim() ? issue.body.trim() : "GitHub Issue 未提供正文。";
    const url = new URL(issue.url);
    if (url.protocol !== "https:") throw new DomainError("VALIDATION_ERROR", "GitHub issue URL must use HTTPS", 400);
    await this.init();

    return this.withLock(async () => {
      const existing = (await this.list({ includeArchived: true })).find((requirement) => isGithubRequirement(requirement, issue.number));
      if (existing) return { requirement: existing, duplicate: true };
      const id = await this.nextId();
      const now = new Date().toISOString();
      /** @type {Requirement["remote"]} */
      const remote = { provider: "github", number: issue.number, url: url.toString(), state: issue.state, importedAt: now };
      /** @type {Requirement} */
      const requirement = {
        id,
        title,
        problem,
        state: "inbox",
        acceptanceCriteria: [],
        nonGoals: [],
        taskDrafts: [],
        dependencies: [],
        risks: [],
        revision: 1,
        createdAt: now,
        updatedAt: now,
        remote,
        tasks: [],
        labels: [],
        blocked: false,
        blockedReason: "",
        verification: null,
        evidence: [],
        reopened: false,
        reopenedReason: "",
        relatedRequirements: [],
        feedback: [],
        stage: "requirement",
        designDoc: "",
        planDoc: "",
        agentStatus: { state: "idle", stage: "requirement", message: "", updatedAt: "" },
        collabMessages: [],
      };
      const event = {
        eventId: randomUUID(),
        type: "requirement.imported",
        requirementId: id,
        revision: 1,
        actor: "github-import",
        at: now,
        data: remote,
      };
      await this.commit(requirement, event, null);
      return { requirement, duplicate: false };
    });
  }

  /**
   * @param {{title: string, problem: string, actor?: string}} input
   * @returns {Promise<Requirement>}
   */
  async create(input) {
    const title = requiredText(input.title, "title");
    const problem = requiredText(input.problem, "problem");
    await this.init();

    return this.withLock(async () => {
      const id = await this.nextId();
      const now = new Date().toISOString();
      /** @type {Requirement} */
      const requirement = {
        id,
        title,
        problem,
        state: "inbox",
        acceptanceCriteria: [],
        nonGoals: [],
        taskDrafts: [],
        dependencies: [],
        risks: [],
        revision: 1,
        createdAt: now,
        updatedAt: now,
        remote: null,
        tasks: [],
        labels: [],
        blocked: false,
        blockedReason: "",
        verification: null,
        evidence: [],
        reopened: false,
        reopenedReason: "",
        relatedRequirements: [],
        feedback: [],
        stage: "requirement",
        designDoc: "",
        planDoc: "",
        agentStatus: { state: "idle", stage: "requirement", message: "", updatedAt: "" },
        collabMessages: [],
      };
      const event = {
        eventId: randomUUID(),
        type: "requirement.created",
        requirementId: id,
        revision: 1,
        actor: input.actor || "user",
        at: now,
        data: { title, problem },
      };
      await this.commit(requirement, event, null);
      return requirement;
    });
  }

  /**
   * @param {string} id
   * @param {{expectedRevision: number, actor?: string, assignee: string}} input
   */
  async materializeTasks(id, input) {
    const existing = await this.get(id);
    if (existing.tasks.length) return { requirement: existing, duplicate: true };
    const assignee = requiredText(input.assignee, "assignee");
    const requirement = await this.mutate(id, input.expectedRevision, (current) => {
      if (current.state !== "ready") throw new DomainError("INVALID_TRANSITION", "Tasks can only be materialized from ready", 409);
      if (current.tasks.length) return { requirement: current, event: null };
      if (!current.taskDrafts.length) throw new DomainError("TASKS_REQUIRED", "At least one task draft is required", 422);
      const now = new Date().toISOString();
      /** @type {Requirement["tasks"]} */
      const tasks = current.taskDrafts.map((title, index) => ({
        id: `T-${String(index + 1).padStart(3, "0")}`,
        title,
        state: "todo",
        assignee,
        createdAt: now,
        updatedAt: now,
      }));
      const updated = { ...current, tasks, revision: current.revision + 1, updatedAt: now };
      const event = {
        eventId: randomUUID(),
        type: "tasks.materialized",
        requirementId: id,
        revision: updated.revision,
        actor: input.actor || "agent",
        at: now,
        data: { assignee, taskIds: tasks.map((task) => task.id) },
      };
      return { requirement: updated, event };
    });
    return { requirement, duplicate: false };
  }

  /**
   * @param {string} id
   * @param {{note: string, url?: string, criteria?: string[], result: "pass" | "fail" | "info", taskId?: string, expectedRevision: number, actor?: string}} input
   */
  async addManualEvidence(id, input) {
    const note = requiredText(input.note, "note");
    if (!["pass", "fail", "info"].includes(input.result)) throw new DomainError("VALIDATION_ERROR", "Invalid manual verification result", 400);
    if (input.url && new URL(input.url).protocol !== "https:") throw new DomainError("VALIDATION_ERROR", "Manual evidence URL must use HTTPS", 400);
    const evidenceNote = redactText(note);
    /** @type {Requirement["evidence"][number]} */
    const evidence = {
      id: stableEvidenceId("manual", { note: evidenceNote, url: input.url || "", criteria: input.criteria || [], result: input.result, taskId: input.taskId || "" }),
      type: "manual",
      note: evidenceNote,
      criteria: stringList(input.criteria || [], "criteria"),
      ...(input.url ? { url: input.url } : {}),
      result: input.result,
      createdAt: new Date().toISOString(),
      ...(input.taskId ? { taskId: input.taskId } : {}),
    };
    return this.addEvidence(id, evidence, input.expectedRevision, input.actor || "user", input.taskId);
  }

  /**
   * @param {string} id
   * @param {{goal: string, actions: string[], results: string[], openItems: string[], taskId?: string, expectedRevision: number, actor?: string, confirmed?: boolean, transcript?: string}} input
   */
  async addAgentSummaryEvidence(id, input) {
    if (input.transcript !== undefined) throw new DomainError("RAW_TRANSCRIPT_REJECTED", "Raw transcripts are not accepted", 400);
    const goal = redactText(requiredText(input.goal, "goal"));
    const actions = redactList(stringList(input.actions, "actions"));
    const results = redactList(stringList(input.results, "results"));
    const openItems = redactList(stringList(input.openItems, "openItems"));
    /** @type {Requirement["evidence"][number]} */
    const evidence = {
      id: stableEvidenceId("agent", { goal, actions, results, openItems, taskId: input.taskId || "" }),
      type: "agent-summary",
      goal,
      actions,
      results,
      openItems,
      createdAt: new Date().toISOString(),
      ...(input.taskId ? { taskId: input.taskId } : {}),
    };
    if (input.confirmed !== true) return { preview: true, evidence };
    return this.addEvidence(id, evidence, input.expectedRevision, input.actor || "agent", input.taskId);
  }

  /**
   * @param {string} id
   * @param {{sha?: string, branch?: string, taskId?: string, expectedRevision: number, actor?: string}} input
   */
  async addGitEvidence(id, input) {
    const evidence = await collectGitEvidence(this.cwd, id, input);
    return this.addEvidence(id, evidence, input.expectedRevision, input.actor || "agent", input.taskId);
  }

  /**
   * @param {string} id
   * @param {Requirement["evidence"][number]} evidence
   * @param {number} expectedRevision
   * @param {string} actor
   * @param {string} [taskId]
   */
  async addEvidence(id, evidence, expectedRevision, actor, taskId) {
    const existing = await this.get(id);
    const duplicate = existing.evidence.find((item) => item.id === evidence.id);
    if (duplicate) return { requirement: existing, evidence: duplicate, duplicate: true };
    const requirement = await this.mutate(id, expectedRevision, (current) => {
      if (taskId && !current.tasks.some((task) => task.id === taskId)) {
        throw new DomainError("TASK_NOT_FOUND", `Task ${taskId} does not exist on ${id}`, 422);
      }
      const now = new Date().toISOString();
      const item = { ...evidence, createdAt: evidence.createdAt || now, criteriaHash: currentCriteriaHash(current) };
      if (Array.isArray(item.criteria)) {
        for (const criterion of item.criteria) {
          if (!criterionIds(current).includes(criterion)) throw new DomainError("INVALID_ACCEPTANCE_CRITERIA", `Unknown acceptance criterion ${criterion}`, 422);
        }
      }
      if (current.evidence.some((item) => item.id === evidence.id)) return { requirement: current, event: null };
      const requirement = { ...current, evidence: [...current.evidence, item], revision: current.revision + 1, updatedAt: now };
      const event = {
        eventId: randomUUID(),
        type: "evidence.added",
        requirementId: id,
        revision: requirement.revision,
        actor,
        at: now,
        data: item,
      };
      return { requirement, event };
    });
    return { evidence, requirement, duplicate: requirement.revision === existing.revision };
  }

  /**
   * @param {string} id
   * @param {Requirement["evidence"][number]} evidence
   * @param {number} expectedRevision
   * @param {string} actor
   * @param {string} [taskId]
   */
  async upsertGithubPrEvidence(id, evidence, expectedRevision, actor, taskId) {
    let updatedExisting = false;
    const requirement = await this.mutate(id, expectedRevision, (current) => {
      if (taskId && !current.tasks.some((task) => task.id === taskId)) {
        throw new DomainError("TASK_NOT_FOUND", `Task ${taskId} does not exist on ${id}`, 422);
      }
      const now = new Date().toISOString();
      const item = { ...evidence, createdAt: evidence.createdAt || now, criteriaHash: currentCriteriaHash(current) };
      if (Array.isArray(item.criteria)) {
        for (const criterion of item.criteria) {
          if (!criterionIds(current).includes(criterion)) throw new DomainError("INVALID_ACCEPTANCE_CRITERIA", `Unknown acceptance criterion ${criterion}`, 422);
        }
      }
      const exists = current.evidence.some((entry) => entry.id === evidence.id);
      updatedExisting = exists;
      const nextEvidence = exists
        ? [...current.evidence.filter((entry) => entry.id !== evidence.id), item]
        : [...current.evidence, item];
      const nextRequirement = { ...current, evidence: nextEvidence, revision: current.revision + 1, updatedAt: now };
      const event = {
        eventId: randomUUID(),
        type: exists ? "evidence.refreshed" : "evidence.added",
        requirementId: id,
        revision: nextRequirement.revision,
        actor,
        at: now,
        data: item,
      };
      return { requirement: nextRequirement, event };
    });
    return { evidence, requirement, updated: updatedExisting };
  }

  /**
   * @param {string} id
   * @param {{command: string, args?: string[], criteria: string[], timeoutMs?: number, expectedRevision: number, actor?: string, taskId?: string}} input
   */
  async addTestEvidence(id, input) {
    const raw = await runTestCommand(this.cwd, await this.get(id), input);
    const evidence = {
      ...raw,
      command: redactText(String(raw.command)),
      args: redactList(Array.isArray(raw.args) ? raw.args.map((arg) => String(arg)) : []),
      error: raw.error ? redactText(String(raw.error)) : raw.error,
    };
    return this.addEvidence(id, evidence, input.expectedRevision, input.actor || "agent", input.taskId);
  }

  /**
   * @param {string} id
   * @param {{status: "failed-verification" | "missing-evidence", reason: string, expectedRevision: number, actor?: string}} input
   */
  async recordVerification(id, input) {
    return this.mutate(id, input.expectedRevision, (current) => {
      if (!["failed-verification", "missing-evidence"].includes(input.status)) throw new DomainError("VALIDATION_ERROR", "Invalid verification status", 400);
      const reason = requiredText(input.reason, "reason");
      const now = new Date().toISOString();
      const requirement = { ...current, verification: { status: input.status, reason }, revision: current.revision + 1, updatedAt: now };
      const event = {
        eventId: randomUUID(),
        type: "verification.recorded",
        requirementId: id,
        revision: requirement.revision,
        actor: input.actor || "agent",
        reason,
        at: now,
        data: requirement.verification,
      };
      return { requirement, event };
    });
  }

  /**
   * @param {string} id
   * @param {{title: string, assignee?: string, expectedRevision: number, actor?: string, reason?: string}} input
   */
  async createTask(id, input) {
    return this.mutate(id, input.expectedRevision, (current) => {
      const title = requiredText(input.title, "title");
      const assignee = input.assignee || "";
      if (typeof assignee !== "string") throw new DomainError("VALIDATION_ERROR", "assignee must be a string", 400);
      const now = new Date().toISOString();
      const nextNumber = current.tasks.reduce((highest, task) => Math.max(highest, Number(task.id.slice(2)) + 1), 1);
      const task = /** @type {Requirement["tasks"][number]} */ ({ id: `T-${String(nextNumber).padStart(3, "0")}`, title, state: "todo", assignee, createdAt: now, updatedAt: now });
      const requirement = { ...current, tasks: [...current.tasks, task], revision: current.revision + 1, updatedAt: now };
      const event = {
        eventId: randomUUID(),
        type: "task.created",
        requirementId: id,
        revision: requirement.revision,
        actor: input.actor || "agent",
        reason: input.reason || "",
        at: now,
        data: task,
      };
      return { requirement, event };
    });
  }

  /**
   * @param {string} id
   * @param {string} taskId
   * @param {{title?: string, state?: "todo" | "doing" | "blocked" | "done", assignee?: string, expectedRevision: number, actor?: string, reason?: string}} input
   */
  async updateTask(id, taskId, input) {
    return this.mutate(id, input.expectedRevision, (current) => {
      const task = current.tasks.find((item) => item.id === taskId);
      if (!task) throw new DomainError("NOT_FOUND", `Task ${taskId} does not exist on ${id}`, 404);
      const title = input.title === undefined ? task.title : requiredText(input.title, "title");
      const state = input.state === undefined ? task.state : input.state;
      if (!isTaskState(state)) throw new DomainError("VALIDATION_ERROR", "Invalid task state", 400);
      const assignee = input.assignee === undefined ? task.assignee : input.assignee;
      if (typeof assignee !== "string") throw new DomainError("VALIDATION_ERROR", "assignee must be a string", 400);
      const reason = input.reason || "";
      if (typeof reason !== "string") throw new DomainError("VALIDATION_ERROR", "reason must be a string", 400);
      const now = new Date().toISOString();
      const tasks = current.tasks.map((item) => item.id === taskId ? { ...item, title, state, assignee, updatedAt: now } : item);
      const requirement = { ...current, tasks, revision: current.revision + 1, updatedAt: now };
      const event = {
        eventId: randomUUID(),
        type: "task.updated",
        requirementId: id,
        revision: requirement.revision,
        actor: input.actor || "agent",
        reason,
        at: now,
        data: { taskId, title, state, assignee },
      };
      return { requirement, event };
    });
  }

  /**
   * @param {string} id
   * @param {{stage: "requirement" | "design" | "plan", content: string, expectedRevision?: number, actor?: string, reason?: string}} input
   */
  async saveStageDoc(id, input) {
    if (!["requirement", "design", "plan"].includes(input.stage)) {
      throw new DomainError("VALIDATION_ERROR", "stage must be requirement, design, or plan", 400);
    }
    if (typeof input.content !== "string") {
      throw new DomainError("VALIDATION_ERROR", "content must be a string", 400);
    }
    await this.init();
    return this.withLock(async () => {
      const current = await this.get(id);
      const previousSource = await readFile(this.requirementPath(id), "utf8");
      if (input.expectedRevision !== undefined && input.expectedRevision !== current.revision) {
        throw new DomainError("REVISION_CONFLICT", "Requirement has changed since it was read", 409, { requirement: current });
      }
      const now = new Date().toISOString();
      const patch = input.stage === "requirement"
        ? { problem: requiredText(input.content, "content") }
        : input.stage === "design"
          ? { designDoc: input.content }
          : { planDoc: input.content };
      const updated = { ...current, ...patch, revision: current.revision + 1, updatedAt: now };
      const event = {
        eventId: randomUUID(),
        type: "collab.doc-updated",
        requirementId: id,
        revision: updated.revision,
        actor: input.actor || "agent",
        reason: input.reason || "",
        at: now,
        data: { stage: input.stage },
      };
      await this.commit(updated, event, previousSource);
      return updated;
    });
  }

  /**
   * @param {string} id
   * @param {{state: "idle" | "working" | "waiting", stage?: string, message?: string}} input
   */
  async setAgentStatus(id, input) {
    if (!["idle", "working", "waiting"].includes(input.state)) {
      throw new DomainError("VALIDATION_ERROR", "agentStatus.state must be idle, working, or waiting", 400);
    }
    await this.init();
    return this.withLock(async () => {
      const current = await this.get(id);
      const previousSource = await readFile(this.requirementPath(id), "utf8");
      const now = new Date().toISOString();
      const agentStatus = {
        state: input.state,
        stage: input.stage || current.stage || "requirement",
        message: typeof input.message === "string" ? input.message : "",
        updatedAt: now,
      };
      const updated = { ...current, agentStatus, updatedAt: now };
      const event = {
        eventId: randomUUID(),
        type: "collab.agent-status",
        requirementId: id,
        revision: updated.revision,
        actor: "agent",
        at: now,
        data: agentStatus,
      };
      await this.commit(updated, event, previousSource);
      return updated;
    });
  }

  /**
   * @param {string} id
   * @param {{stage: "requirement" | "design" | "plan" | "tasks", action: "feedback" | "approve" | "comment", body?: string, content?: string, actor?: "user" | "agent"}} input
   */
  async submitCollabReply(id, input) {
    if (!["requirement", "design", "plan", "tasks"].includes(input.stage)) {
      throw new DomainError("VALIDATION_ERROR", "Invalid collaboration stage", 400);
    }
    if (!["feedback", "approve", "comment"].includes(input.action)) {
      throw new DomainError("VALIDATION_ERROR", "Invalid collaboration action", 400);
    }
    await this.init();
    return this.withLock(async () => {
      const current = await this.get(id);
      const previousSource = await readFile(this.requirementPath(id), "utf8");
      const now = new Date().toISOString();
      /** @type {{field: string, before: string, after: string}[]} */
      const edits = [];
      let nextProblem = current.problem;
      let nextDesign = current.designDoc;
      let nextPlan = current.planDoc;
      if (typeof input.content === "string") {
        if (input.stage === "requirement" && input.content.trim() && input.content.trim() !== current.problem.trim()) {
          edits.push({ field: "problem", before: current.problem, after: input.content.trim() });
          nextProblem = input.content.trim();
        } else if (input.stage === "design" && input.content !== current.designDoc) {
          edits.push({ field: "designDoc", before: current.designDoc, after: input.content });
          nextDesign = input.content;
        } else if (input.stage === "plan" && input.content !== current.planDoc) {
          edits.push({ field: "planDoc", before: current.planDoc, after: input.content });
          nextPlan = input.content;
        }
      }
      const nextStageMap = /** @type {const} */ ({
        requirement: "design",
        design: "plan",
        plan: "tasks",
        tasks: "done",
      });
      const nextStage = input.action === "approve" ? nextStageMap[input.stage] : current.stage;
      const msgNumber = current.collabMessages.length + 1;
      /** @type {Requirement["collabMessages"][number]} */
      const message = {
        id: `CM-${String(msgNumber).padStart(3, "0")}`,
        stage: input.stage,
        author: input.actor || "user",
        action: input.action,
        body: typeof input.body === "string" ? input.body.trim() : "",
        ...(edits.length ? { edits } : {}),
        consumed: (input.actor || "user") === "agent",
        createdAt: now,
      };
      const updated = {
        ...current,
        problem: nextProblem,
        designDoc: nextDesign,
        planDoc: nextPlan,
        stage: nextStage,
        collabMessages: [...current.collabMessages, message],
        revision: current.revision + 1,
        updatedAt: now,
      };
      const event = {
        eventId: randomUUID(),
        type: "collab.submitted",
        requirementId: id,
        revision: updated.revision,
        actor: message.author,
        reason: message.body,
        at: now,
        data: { messageId: message.id, stage: message.stage, action: message.action, nextStage, editCount: edits.length },
      };
      await this.commit(updated, event, previousSource);
      return { requirement: updated, message };
    });
  }

  /** @param {string} id */
  async consumeCollabMessages(id) {
    await this.init();
    return this.withLock(async () => {
      const current = await this.get(id);
      const pending = current.collabMessages.filter((item) => !item.consumed && item.author === "user");
      if (pending.length === 0) return { requirement: current, messages: [] };
      const previousSource = await readFile(this.requirementPath(id), "utf8");
      const now = new Date().toISOString();
      const consumedIds = new Set(pending.map((item) => item.id));
      const updated = {
        ...current,
        collabMessages: current.collabMessages.map((item) => consumedIds.has(item.id) ? { ...item, consumed: true } : item),
        updatedAt: now,
      };
      const event = {
        eventId: randomUUID(),
        type: "collab.consumed",
        requirementId: id,
        revision: updated.revision,
        actor: "agent",
        at: now,
        data: { messageIds: [...consumedIds] },
      };
      await this.commit(updated, event, previousSource);
      return { requirement: updated, messages: pending };
    });
  }

  /**
   * @param {string} id
   * @param {NonNullable<Requirement["remote"]>} remote
   * @param {{expectedRevision: number, actor?: string, reason?: string, eventType?: "requirement.published" | "requirement.synced"}} input
   */
  async saveRemoteMapping(id, remote, input) {
    return this.mutate(id, input.expectedRevision, (current) => {
      const now = new Date().toISOString();
      const requirement = { ...current, remote, revision: current.revision + 1, updatedAt: now };
      const event = {
        eventId: randomUUID(),
        type: input.eventType || "requirement.synced",
        requirementId: id,
        revision: requirement.revision,
        actor: input.actor || "user",
        reason: input.reason || "",
        at: now,
        data: remote,
      };
      return { requirement, event };
    });
  }

  /**
   * @param {string} id
   * @param {{id: string, author: string, body: string, createdAt: string, url: string}[]} comments
   * @param {{syncedAt: string, actor?: string}} input
   */
  async syncGithubComments(id, comments, input) {
    await this.init();
    return this.withLock(async () => {
      const current = await this.get(id);
      if (current.externalModified) {
        throw new DomainError("REVISION_CONFLICT", "Requirement content changed outside the tracked revision", 409, { requirement: current });
      }
      if (!current.remote) {
        throw new DomainError("REMOTE_NOT_LINKED", `Requirement ${id} is not linked to a GitHub issue`, 409);
      }
      const existingIds = new Set(current.feedback.map((item) => item.remoteCommentId).filter(Boolean));
      const incoming = comments.filter((comment) => !existingIds.has(comment.id));
      if (incoming.length === 0) {
        return { requirement: current, imported: [], skipped: comments.length };
      }
      const previousSource = await readFile(this.requirementPath(id), "utf8");
      let nextNumber = current.feedback.reduce((highest, item) => Math.max(highest, Number(item.id.slice(3)) + 1), 1);
      /** @type {Requirement["feedback"]} */
      const imported = incoming.map((comment) => ({
        id: `FB-${String(nextNumber++).padStart(3, "0")}`,
        body: redactText(comment.body),
        source: "github",
        author: comment.author,
        classification: "unclassified",
        remoteCommentId: comment.id,
        remoteUrl: comment.url,
        remoteCreatedAt: comment.createdAt,
        syncedAt: input.syncedAt,
        untrusted: true,
        createdAt: input.syncedAt,
      }));
      const updated = {
        ...current,
        remote: { ...current.remote, lastCommentSyncedAt: input.syncedAt },
        feedback: [...current.feedback, ...imported],
        revision: current.revision + 1,
        updatedAt: input.syncedAt,
      };
      const event = {
        eventId: randomUUID(),
        type: "feedback.synced",
        requirementId: id,
        revision: updated.revision,
        actor: input.actor || "github-sync",
        at: input.syncedAt,
        data: { count: imported.length, commentIds: imported.map((item) => item.remoteCommentId) },
      };
      await this.commit(updated, event, previousSource);
      return { requirement: updated, imported, skipped: comments.length - imported.length };
    });
  }

  /**
   * @param {string} id
   * @param {{body: string, author?: string, source?: "local" | "github", suggestedClassification?: "discussion" | "defect" | "new-scope", expectedRevision: number, actor?: string}} input
   */
  async addFeedback(id, input) {
    const body = redactText(requiredText(input.body, "body"));
    const source = input.source || "local";
    if (!["local", "github"].includes(source)) throw new DomainError("VALIDATION_ERROR", "Invalid feedback source", 400);
    const suggested = input.suggestedClassification;
    if (suggested !== undefined && !["discussion", "defect", "new-scope"].includes(suggested)) {
      throw new DomainError("VALIDATION_ERROR", "Invalid suggestedClassification", 400);
    }
    const actor = input.actor || "user";
    const author = input.author ? requiredText(input.author, "author") : actor;
    const requirement = await this.mutate(id, input.expectedRevision, (current) => {
      const now = new Date().toISOString();
      const nextNumber = current.feedback.reduce((highest, item) => Math.max(highest, Number(item.id.slice(3)) + 1), 1);
      /** @type {Requirement["feedback"][number]} */
      const item = {
        id: `FB-${String(nextNumber).padStart(3, "0")}`,
        body,
        source,
        author,
        classification: "unclassified",
        ...(suggested ? { suggestedClassification: suggested } : {}),
        createdAt: now,
      };
      const updated = { ...current, feedback: [...current.feedback, item], revision: current.revision + 1, updatedAt: now };
      const event = {
        eventId: randomUUID(),
        type: "feedback.added",
        requirementId: id,
        revision: updated.revision,
        actor,
        at: now,
        data: item,
      };
      return { requirement: updated, event };
    });
    return { requirement, feedback: requirement.feedback[requirement.feedback.length - 1] };
  }

  /**
   * @param {string} id
   * @param {string} feedbackId
   * @param {{classification: "discussion" | "defect" | "new-scope", reason?: string, targetState?: "review" | "clarified" | "planned", title?: string, problem?: string, expectedRevision: number, actor?: string, confirmed?: boolean}} input
   */
  async confirmFeedback(id, feedbackId, input) {
    if (input.actor !== "user" || input.confirmed !== true) {
      throw new DomainError("APPROVAL_REQUIRED", "Confirming feedback requires explicit user confirmation", 403);
    }
    if (!["discussion", "defect", "new-scope"].includes(input.classification)) {
      throw new DomainError("VALIDATION_ERROR", "Invalid feedback classification", 400);
    }
    const reason = input.reason || "";
    if (typeof reason !== "string") throw new DomainError("VALIDATION_ERROR", "reason must be a string", 400);
    await this.init();
    return this.withLock(async () => {
      const current = await this.get(id);
      const previousSource = await readFile(this.requirementPath(id), "utf8");
      if (current.externalModified) {
        throw new DomainError("REVISION_CONFLICT", "Requirement content changed outside the tracked revision", 409, { requirement: current });
      }
      if (!Number.isSafeInteger(input.expectedRevision)) throw new DomainError("VALIDATION_ERROR", "expectedRevision is required", 400);
      if (input.expectedRevision !== current.revision) {
        throw new DomainError("REVISION_CONFLICT", "Requirement has changed since it was read", 409, { requirement: current });
      }
      const target = current.feedback.find((item) => item.id === feedbackId);
      if (!target) throw new DomainError("NOT_FOUND", `Feedback ${feedbackId} does not exist on ${id}`, 404);
      if (target.classification !== "unclassified") {
        throw new DomainError("FEEDBACK_ALREADY_CONFIRMED", `Feedback ${feedbackId} is already confirmed`, 409);
      }
      const now = new Date().toISOString();

      if (input.classification === "discussion") {
        /** @type {Requirement["feedback"][number]} */
        const updatedFeedback = { ...target, classification: "discussion", confirmedBy: "user", confirmedAt: now, ...(reason.trim() ? { reason: reason.trim() } : {}) };
        const updated = {
          ...current,
          feedback: current.feedback.map((item) => item.id === feedbackId ? updatedFeedback : item),
          revision: current.revision + 1,
          updatedAt: now,
        };
        const event = {
          eventId: randomUUID(),
          type: "feedback.confirmed",
          requirementId: id,
          revision: updated.revision,
          actor: "user",
          reason: reason.trim(),
          at: now,
          data: { feedbackId, classification: "discussion" },
        };
        await this.commit(updated, event, previousSource);
        return { requirement: updated, feedback: updatedFeedback, createdRequirement: null };
      }

      if (input.classification === "defect") {
        if (current.state !== "done") {
          throw new DomainError("INVALID_REOPEN", "Only done requirements can be reopened by defect feedback", 409);
        }
        if (!reason.trim()) {
          throw new DomainError("REASON_REQUIRED", "A reason is required when reopening a requirement", 400);
        }
        const targetState = input.targetState || "review";
        if (!["review", "clarified", "planned"].includes(targetState)) {
          throw new DomainError("VALIDATION_ERROR", "targetState must be review, clarified, or planned", 400);
        }
        /** @type {Requirement["feedback"][number]} */
        const updatedFeedback = { ...target, classification: "defect", confirmedBy: "user", confirmedAt: now, reason: reason.trim() };
        const updated = {
          ...current,
          state: targetState,
          reopened: true,
          reopenedReason: reason.trim(),
          feedback: current.feedback.map((item) => item.id === feedbackId ? updatedFeedback : item),
          revision: current.revision + 1,
          updatedAt: now,
        };
        const events = [
          {
            eventId: randomUUID(),
            type: "feedback.confirmed",
            requirementId: id,
            revision: updated.revision,
            actor: "user",
            reason: reason.trim(),
            at: now,
            data: { feedbackId, classification: "defect", targetState },
          },
          {
            eventId: randomUUID(),
            type: "requirement.reopened",
            requirementId: id,
            revision: updated.revision,
            actor: "user",
            reason: reason.trim(),
            at: now,
            data: { from: current.state, to: targetState, feedbackId },
          },
        ];
        await this.commit(updated, events, previousSource);
        return { requirement: updated, feedback: updatedFeedback, createdRequirement: null };
      }

      const newId = await this.nextId();
      const newTitle = input.title && input.title.trim() ? requiredText(input.title, "title") : `跟进: ${current.title}`;
      const newProblem = input.problem && input.problem.trim() ? requiredText(input.problem, "problem") : target.body;
      /** @type {Requirement} */
      const createdRequirement = {
        id: newId,
        title: newTitle,
        problem: newProblem,
        state: "inbox",
        acceptanceCriteria: [],
        nonGoals: [],
        taskDrafts: [],
        dependencies: [],
        risks: [],
        revision: 1,
        createdAt: now,
        updatedAt: now,
        remote: null,
        tasks: [],
        labels: [],
        blocked: false,
        blockedReason: "",
        verification: null,
        evidence: [],
        reopened: false,
        reopenedReason: "",
        relatedRequirements: [{ id, relation: "spawned-from", feedbackId }],
        feedback: [],
        stage: "requirement",
        designDoc: "",
        planDoc: "",
        agentStatus: { state: "idle", stage: "requirement", message: "", updatedAt: "" },
        collabMessages: [],
      };
      const createEvent = {
        eventId: randomUUID(),
        type: "requirement.created",
        requirementId: newId,
        revision: 1,
        actor: "user",
        reason: reason.trim(),
        at: now,
        data: { title: newTitle, problem: newProblem, spawnedFrom: id, feedbackId },
      };
      await this.commit(createdRequirement, createEvent, null);

      /** @type {Requirement["feedback"][number]} */
      const updatedFeedback = {
        ...target,
        classification: "new-scope",
        confirmedBy: "user",
        confirmedAt: now,
        ...(reason.trim() ? { reason: reason.trim() } : {}),
        relatedRequirementId: newId,
      };
      const updated = {
        ...current,
        relatedRequirements: [...current.relatedRequirements, { id: newId, relation: /** @type {const} */ ("follow-up"), feedbackId }],
        feedback: current.feedback.map((item) => item.id === feedbackId ? updatedFeedback : item),
        revision: current.revision + 1,
        updatedAt: now,
      };
      const events = [
        {
          eventId: randomUUID(),
          type: "feedback.confirmed",
          requirementId: id,
          revision: updated.revision,
          actor: "user",
          reason: reason.trim(),
          at: now,
          data: { feedbackId, classification: "new-scope", relatedRequirementId: newId },
        },
        {
          eventId: randomUUID(),
          type: "requirement.linked",
          requirementId: id,
          revision: updated.revision,
          actor: "user",
          reason: reason.trim(),
          at: now,
          data: { relatedRequirementId: newId, relation: "follow-up", feedbackId },
        },
      ];
      try {
        await this.commit(updated, events, previousSource);
      } catch (error) {
        await Promise.allSettled([
          rm(this.requirementPath(newId), { force: true }),
          rm(this.eventsPath(newId), { force: true }),
        ]);
        throw error;
      }
      return { requirement: updated, feedback: updatedFeedback, createdRequirement };
    });
  }

  /**
   * @param {string} id
   * @param {{blocked: boolean, expectedRevision: number, actor?: string, reason?: string}} input
   */
  async setBlocked(id, input) {
    return this.mutate(id, input.expectedRevision, (current) => {
      if (typeof input.blocked !== "boolean") throw new DomainError("VALIDATION_ERROR", "blocked must be a boolean", 400);
      const reason = input.reason || "";
      if (typeof reason !== "string") throw new DomainError("VALIDATION_ERROR", "reason must be a string", 400);
      if (input.blocked && !reason.trim()) throw new DomainError("REASON_REQUIRED", "A reason is required when blocking a requirement", 400);
      const now = new Date().toISOString();
      const requirement = { ...current, blocked: input.blocked, blockedReason: input.blocked ? reason : "", revision: current.revision + 1, updatedAt: now };
      const event = {
        eventId: randomUUID(),
        type: input.blocked ? "requirement.blocked" : "requirement.unblocked",
        requirementId: id,
        revision: requirement.revision,
        actor: input.actor || "agent",
        reason,
        at: now,
        data: { blocked: input.blocked, reason },
      };
      return { requirement, event };
    });
  }

  /**
   * @param {string} id
   * @param {number} expectedRevision
   * @param {(current: Requirement) => {requirement: Requirement, event: ({requirementId: string} & Record<string, unknown>) | null}} mutation
   * @param {{acceptExternal?: boolean}} [options]
   * @returns {Promise<Requirement>}
   */
  async mutate(id, expectedRevision, mutation, options = {}) {
    await this.init();
    return this.withLock(async () => {
      const current = await this.get(id);
      const previousSource = await readFile(this.requirementPath(id), "utf8");
      if (current.externalModified && !options.acceptExternal) {
        throw new DomainError("REVISION_CONFLICT", "Requirement content changed outside the tracked revision", 409, { requirement: current });
      }
      if (!Number.isSafeInteger(expectedRevision)) throw new DomainError("VALIDATION_ERROR", "expectedRevision is required", 400);
      if (expectedRevision !== current.revision) {
        throw new DomainError("REVISION_CONFLICT", "Requirement has changed since it was read", 409, { requirement: current });
      }
      const { requirement, event } = mutation(current);
      if (event === null) return requirement;
      await this.commit(requirement, event, previousSource);
      return requirement;
    });
  }

  /**
   * @param {string} id
   * @param {{title?: string, problem?: string, acceptanceCriteria?: string[], nonGoals?: string[], taskDrafts?: string[], dependencies?: string[], risks?: string[], labels?: string[], expectedRevision: number, actor?: string, reason?: string}} input
   * @returns {Promise<Requirement>}
   */
  async update(id, input) {
    return this.mutate(id, input.expectedRevision, (current) => {
      const title = input.title === undefined ? current.title : requiredText(input.title, "title");
      const problem = input.problem === undefined ? current.problem : requiredText(input.problem, "problem");
      const acceptanceCriteria = input.acceptanceCriteria === undefined ? current.acceptanceCriteria : stringList(input.acceptanceCriteria, "acceptanceCriteria");
      const nonGoals = input.nonGoals === undefined ? current.nonGoals : stringList(input.nonGoals, "nonGoals");
      const taskDrafts = input.taskDrafts === undefined ? current.taskDrafts : stringList(input.taskDrafts, "taskDrafts");
      const dependencies = input.dependencies === undefined ? current.dependencies : stringList(input.dependencies, "dependencies");
      const risks = input.risks === undefined ? current.risks : stringList(input.risks, "risks");
      const labels = input.labels === undefined ? current.labels : stringList(input.labels, "labels");
      const reason = input.reason || "";
      if (typeof reason !== "string") throw new DomainError("VALIDATION_ERROR", "reason must be a string", 400);
      const now = new Date().toISOString();
      const requirement = { ...current, title, problem, acceptanceCriteria, nonGoals, taskDrafts, dependencies, risks, labels, revision: current.revision + 1, updatedAt: now };
      const event = {
        eventId: randomUUID(),
        type: "requirement.updated",
        requirementId: id,
        revision: requirement.revision,
        actor: input.actor || "user",
        reason,
        at: now,
        data: { title, problem, acceptanceCriteria, nonGoals, taskDrafts, dependencies, risks, labels },
      };
      return { requirement, event };
    });
  }

  /**
   * @param {string} id
   * @param {{expectedRevision: number, actor?: string, reason?: string}} input
   */
  async acknowledge(id, input) {
    return this.mutate(id, input.expectedRevision, (current) => {
      if (input.actor !== "user") throw new DomainError("APPROVAL_REQUIRED", "Accepting external changes requires a user", 403);
      const reason = input.reason || "";
      if (typeof reason !== "string") throw new DomainError("VALIDATION_ERROR", "reason must be a string", 400);
      const now = new Date().toISOString();
      const requirement = { ...current, externalModified: false, revision: current.revision + 1, updatedAt: now };
      const event = {
        eventId: randomUUID(),
        type: "requirement.external-accepted",
        requirementId: id,
        revision: requirement.revision,
        actor: "user",
        reason,
        at: now,
        data: { from: current.state },
      };
      return { requirement, event };
    }, { acceptExternal: true });
  }

  /**
   * @param {string} id
   * @param {{expectedRevision: number, actor?: string, reason?: string}} input
   */
  async archive(id, input) {
    return this.mutate(id, input.expectedRevision, (current) => {
      if (input.actor !== "user") throw new DomainError("APPROVAL_REQUIRED", "archive requires an explicit user action", 403);
      if (current.state === "archived") throw new DomainError("INVALID_TRANSITION", "Requirement is already archived", 409);
      const reason = input.reason || "";
      if (typeof reason !== "string") throw new DomainError("VALIDATION_ERROR", "reason must be a string", 400);
      const now = new Date().toISOString();
      const requirement = { ...current, state: "archived", revision: current.revision + 1, updatedAt: now };
      const event = {
        eventId: randomUUID(),
        type: "requirement.archived",
        requirementId: id,
        revision: requirement.revision,
        actor: "user",
        reason,
        at: now,
        data: { from: current.state },
      };
      return { requirement, event };
    });
  }

  /**
   * @param {string} id
   * @param {{to: string, expectedRevision: number, actor?: string, reason?: string, confirmed?: boolean}} input
   */
  async transition(id, input) {
    return this.mutate(id, input.expectedRevision, (current) => {
      const issue = validateTransition(current, input);
      if (issue) throw new DomainError(issue.code, issue.message, issue.status, issue.details);
      const reason = input.reason || "";
      const now = new Date().toISOString();
      const actor = input.actor || "user";
      const requirement = {
        ...current,
        state: input.to,
        ...(input.to === "done" ? { reopened: false, reopenedReason: "" } : {}),
        revision: current.revision + 1,
        updatedAt: now,
      };
      const event = {
        eventId: randomUUID(),
        type: "requirement.transitioned",
        requirementId: id,
        revision: requirement.revision,
        actor,
        reason,
        at: now,
        data: { from: current.state, to: input.to, ...(input.to === "done" ? { evidenceIds: verificationEvidenceIds(current) } : {}) },
      };
      return { requirement, event };
    });
  }

  /** @param {{includeArchived?: boolean}} [options] @returns {Promise<Requirement[]>} */
  async list(options = {}) {
    let files;
    try {
      files = (await readdir(this.requirementsDir)).filter((file) => REQUIREMENT_FILE_PATTERN.test(file));
    } catch (error) {
      if (errorCode(error) === "ENOENT") return [];
      throw error;
    }
    const requirements = [];
    for (const file of files) {
      try {
        const source = await readFile(join(this.requirementsDir, file), "utf8");
        requirements.push(parseRequirement(source, file.slice(0, -3)));
      } catch (error) {
        if (!(error instanceof DomainError)) throw error;
      }
    }
    return requirements.filter((item) => options.includeArchived || item.state !== "archived").sort((a, b) => a.id.localeCompare(b.id));
  }

  /**
   * @param {string} id
   * @returns {Promise<Requirement>}
   */
  async get(id) {
    try {
      return parseRequirement(await readFile(this.requirementPath(id), "utf8"), id);
    } catch (error) {
      if (errorCode(error) === "ENOENT") {
        throw new DomainError("NOT_FOUND", `Requirement ${id} does not exist`, 404);
      }
      throw error;
    }
  }

  /** @param {string} id */
  async events(id) {
    await this.get(id);
    try {
      const source = await readFile(this.eventsPath(id), "utf8");
      return source.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
    } catch (error) {
      if (errorCode(error) === "ENOENT") return [];
      throw error;
    }
  }

  /** @param {string} id */
  requirementPath(id) {
    assertId(id);
    return join(this.requirementsDir, `${id}.md`);
  }

  /** @param {string} id */
  eventsPath(id) {
    assertId(id);
    return join(this.eventsDir, `${id}.jsonl`);
  }

  async nextId() {
    const existing = await this.list({ includeArchived: true });
    const highestExisting = existing.reduce((highest, item) => Math.max(highest, requirementIdNumber(item.id) + 1), 1);
    let allocated = 1;
    try {
      allocated = Number(await readFile(this.sequencePath, "utf8"));
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
    }
    const next = Math.max(highestExisting, Number.isSafeInteger(allocated) ? allocated : 1);
    await this.writeAtomic(this.sequencePath, `${next + 1}\n`);
    return formatRequirementId(next);
  }

  /**
   * @param {Requirement} requirement
   * @param {({requirementId: string} & Record<string, unknown>) | ({requirementId: string} & Record<string, unknown>)[]} event
   * @param {string | null} previousRequirement
   */
  async commit(requirement, event, previousRequirement) {
    requirement.sourceHash = computeRequirementHash(requirement);
    const requirementPath = this.requirementPath(requirement.id);
    const eventsPath = this.eventsPath(requirement.id);
    let previousEvents = "";
    let eventsExisted = true;
    try {
      previousEvents = await readFile(eventsPath, "utf8");
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
      eventsExisted = false;
    }

    const eventLines = (Array.isArray(event) ? event : [event]).map((item) => `${JSON.stringify(item)}\n`).join("");
    try {
      await this.writeAtomic(requirementPath, serializeRequirement(requirement));
      await this.writeAtomic(eventsPath, `${previousEvents}${eventLines}`);
    } catch (error) {
      try {
        if (previousRequirement === null) await rm(requirementPath, { force: true });
        else await this.writeAtomic(requirementPath, previousRequirement);
        if (eventsExisted) await this.writeAtomic(eventsPath, previousEvents);
        else await rm(eventsPath, { force: true });
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], "Failed to roll back requirement transaction");
      }
      throw error;
    }
  }

  /**
   * @param {string} path
   * @param {string} content
   */
  async writeAtomic(path, content) {
    const temporary = join(this.tempDir, `${randomUUID()}.tmp`);
    await writeFile(temporary, content, "utf8");
    try {
      await rename(temporary, path);
    } finally {
      await rm(temporary, { force: true });
    }
  }

  /** @template T @param {() => Promise<T>} operation @returns {Promise<T>} */
  async withLock(operation) {
    const lockPath = join(this.locksDir, "write.lock");
    const started = Date.now();
    let handle;
    while (!handle) {
      try {
        handle = await open(lockPath, "wx");
      } catch (error) {
        if (errorCode(error) !== "EEXIST" || Date.now() - started > 10_000) throw error;
        await delay(20);
      }
    }
    try {
      return await operation();
    } finally {
      await handle.close();
      await rm(lockPath, { force: true });
    }
  }
}

/** @param {Requirement} requirement */
function serializeRequirement(requirement) {
  return [
    "---",
    `id: ${requirement.id}`,
    `title: ${JSON.stringify(requirement.title)}`,
    `state: ${requirement.state}`,
    ...(requirement.sourceHash ? [`contentHash: ${requirement.sourceHash}`] : []),
    `acceptanceCriteria: ${JSON.stringify(requirement.acceptanceCriteria)}`,
    `nonGoals: ${JSON.stringify(requirement.nonGoals)}`,
    `taskDrafts: ${JSON.stringify(requirement.taskDrafts)}`,
    `dependencies: ${JSON.stringify(requirement.dependencies)}`,
    `risks: ${JSON.stringify(requirement.risks)}`,
    `tasks: ${JSON.stringify(requirement.tasks)}`,
    `labels: ${JSON.stringify(requirement.labels)}`,
    `blocked: ${requirement.blocked}`,
    `blockedReason: ${JSON.stringify(requirement.blockedReason)}`,
    `verification: ${JSON.stringify(requirement.verification)}`,
    `evidence: ${JSON.stringify(requirement.evidence)}`,
    `reopened: ${requirement.reopened}`,
    `reopenedReason: ${JSON.stringify(requirement.reopenedReason)}`,
    `relatedRequirements: ${JSON.stringify(requirement.relatedRequirements)}`,
    `feedback: ${JSON.stringify(requirement.feedback)}`,
    `stage: ${requirement.stage}`,
    `designDoc: ${JSON.stringify(requirement.designDoc)}`,
    `planDoc: ${JSON.stringify(requirement.planDoc)}`,
    `agentStatus: ${JSON.stringify(requirement.agentStatus)}`,
    `collabMessages: ${JSON.stringify(requirement.collabMessages)}`,
    `remote: ${JSON.stringify(requirement.remote)}`,
    `revision: ${requirement.revision}`,
    `createdAt: ${JSON.stringify(requirement.createdAt)}`,
    `updatedAt: ${JSON.stringify(requirement.updatedAt)}`,
    "---",
    "",
    `# ${requirement.title}`,
    "",
    "## Problem",
    "",
    requirement.problem.trim(),
    "",
  ].join("\n");
}

/** @param {string} prefix @param {unknown} value */
function stableEvidenceId(prefix, value) {
  return `${prefix}:${createHash("sha256").update(JSON.stringify(value)).digest("hex")}`;
}

/** @param {Requirement} requirement */
function computeRequirementHash(requirement) {
  return hashSource(serializeRequirement({ ...requirement, sourceHash: undefined }));
}

/** @param {string} source */
function hashSource(source) {
  return createHash("sha256").update(source).digest("hex");
}

/**
 * @param {string} source
 * @param {string} expectedId
 * @returns {Requirement}
 */
export function parseRequirement(source, expectedId) {
  const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  if (!match) throw new DomainError("INVALID_MARKDOWN", `${expectedId} has no valid front matter`, 422);
  const storedHash = source.match(/^contentHash:\s*(\S+)\s*$/m)?.[1];
  const canonicalSource = source.replace(/^contentHash:.*\r?\n/m, "");
  const sourceHash = hashSource(canonicalSource);
  const externalModified = Boolean(storedHash && storedHash !== sourceHash);
  /** @type {Record<string, string>} */
  const fields = {};
  for (const line of match[1].split(/\r?\n/)) {
    const separator = line.indexOf(":");
    if (separator === -1) throw new DomainError("INVALID_MARKDOWN", `${expectedId} has invalid front matter`, 422);
    fields[line.slice(0, separator)] = line.slice(separator + 1).trim();
  }
  try {
    const id = fields.id;
    const title = JSON.parse(fields.title);
    const body = source.slice(match[0].length);
    const problemMarker = /^## Problem\r?\n\r?\n/m.exec(body);
    const problem = problemMarker ? body.slice(problemMarker.index + problemMarker[0].length).trim() : undefined;
    const state = fields.state;
    const revision = Number(fields.revision);
    const createdAt = JSON.parse(fields.createdAt);
    const updatedAt = JSON.parse(fields.updatedAt);
    const acceptanceCriteria = parseStringList(fields.acceptanceCriteria, "acceptanceCriteria");
    const nonGoals = parseStringList(fields.nonGoals, "nonGoals");
    const taskDrafts = parseStringList(fields.taskDrafts, "taskDrafts");
    const dependencies = parseStringList(fields.dependencies, "dependencies");
    const risks = parseStringList(fields.risks, "risks");
    const tasks = parseTasks(fields.tasks);
    const labels = parseStringList(fields.labels, "labels");
    const blocked = fields.blocked === undefined ? false : fields.blocked === "true" ? true : fields.blocked === "false" ? false : null;
    const blockedReason = fields.blockedReason === undefined ? "" : JSON.parse(fields.blockedReason);
    const verification = fields.verification === undefined ? null : parseVerification(fields.verification);
    const evidence = parseEvidence(fields.evidence);
    const reopened = fields.reopened === undefined ? false : fields.reopened === "true" ? true : fields.reopened === "false" ? false : null;
    const reopenedReason = fields.reopenedReason === undefined ? "" : JSON.parse(fields.reopenedReason);
    const relatedRequirements = fields.relatedRequirements === undefined ? [] : JSON.parse(fields.relatedRequirements);
    const feedback = fields.feedback === undefined ? [] : JSON.parse(fields.feedback);
    const stage = /** @type {"requirement" | "design" | "plan" | "tasks" | "done"} */ (fields.stage === undefined ? "requirement" : fields.stage);
    const designDoc = fields.designDoc === undefined ? "" : JSON.parse(fields.designDoc);
    const planDoc = fields.planDoc === undefined ? "" : JSON.parse(fields.planDoc);
    const agentStatus = fields.agentStatus === undefined
      ? { state: /** @type {const} */ ("idle"), stage: "requirement", message: "", updatedAt: "" }
      : JSON.parse(fields.agentStatus);
    const collabMessages = fields.collabMessages === undefined ? [] : JSON.parse(fields.collabMessages);
    const remote = fields.remote === undefined ? null : parseRemote(JSON.parse(fields.remote));
    if (
      id !== expectedId ||
      !isRequirementState(state) ||
      !Number.isSafeInteger(revision) ||
      revision < 1 ||
      typeof blocked !== "boolean" ||
      typeof blockedReason !== "string" ||
      typeof reopened !== "boolean" ||
      typeof reopenedReason !== "string" ||
      !Array.isArray(relatedRequirements) ||
      !Array.isArray(feedback) ||
      !["requirement", "design", "plan", "tasks", "done"].includes(stage) ||
      typeof designDoc !== "string" ||
      typeof planDoc !== "string" ||
      !Array.isArray(collabMessages)
    ) {
      throw new Error("Invalid requirement fields");
    }
    return {
      id: expectedId,
      title: requiredText(title, "title"),
      problem: requiredText(problem, "problem"),
      state,
      acceptanceCriteria,
      nonGoals,
      taskDrafts,
      dependencies,
      risks,
      tasks,
      labels,
      blocked,
      blockedReason,
      verification,
      evidence,
      reopened,
      reopenedReason,
      relatedRequirements,
      feedback,
      stage,
      designDoc,
      planDoc,
      agentStatus,
      collabMessages,
      revision,
      createdAt: requiredText(createdAt, "createdAt"),
      updatedAt: requiredText(updatedAt, "updatedAt"),
      remote,
      sourceHash,
      externalModified,
    };
  } catch (error) {
    if (error instanceof DomainError) throw error;
    throw new DomainError("INVALID_MARKDOWN", `${expectedId} contains invalid requirement data`, 422);
  }
}

/** @param {string} id */
function assertId(id) {
  if (!isRequirementId(id)) throw new DomainError("INVALID_ID", "Requirement ID must look like REQ-0001", 400);
}

/** @param {string | undefined} source @returns {Requirement["evidence"]} */
function parseEvidence(source) {
  if (source === undefined) return [];
  const value = JSON.parse(source);
  if (!Array.isArray(value)) throw new DomainError("INVALID_EVIDENCE", "evidence must be an array", 422);
  const ids = new Set();
  return value.map((item) => {
    if (!item || typeof item !== "object" || !["git", "manual", "agent-summary", "test", "github-pr"].includes(item.type) || ids.has(item.id)) {
      throw new DomainError("INVALID_EVIDENCE", "Invalid evidence metadata", 422);
    }
    ids.add(item.id);
    return {
      ...item,
      id: requiredText(item.id, "evidence.id"),
      type: item.type,
      createdAt: requiredText(item.createdAt, "evidence.createdAt"),
      ...(item.taskId === undefined ? {} : { taskId: requiredText(item.taskId, "evidence.taskId") }),
    };
  });
}

/** @param {string} source @returns {Requirement["verification"]} */
function parseVerification(source) {
  const value = JSON.parse(source);
  if (value === null) return null;
  if (typeof value !== "object" || Array.isArray(value) || !["failed-verification", "missing-evidence"].includes(value.status) || typeof value.reason !== "string" || !value.reason.trim()) {
    throw new DomainError("INVALID_VERIFICATION", "Invalid verification metadata", 422);
  }
  return { status: value.status, reason: value.reason };
}

/** @param {string | undefined} source @returns {Requirement["tasks"]} */
function parseTasks(source) {
  if (source === undefined) return [];
  const value = JSON.parse(source);
  if (!Array.isArray(value)) throw new DomainError("INVALID_TASKS", "tasks must be an array", 422);
  const ids = new Set();
  return value.map((task) => {
    if (!task || typeof task !== "object" || !/^T-\d{3}$/.test(task.id) || ids.has(task.id) || !isTaskState(task.state) || typeof task.assignee !== "string") {
      throw new DomainError("INVALID_TASKS", "Invalid task metadata", 422);
    }
    ids.add(task.id);
    return {
      id: task.id,
      title: requiredText(task.title, "task.title"),
      state: task.state,
      assignee: task.assignee,
      createdAt: requiredText(task.createdAt, "task.createdAt"),
      updatedAt: requiredText(task.updatedAt, "task.updatedAt"),
    };
  });
}

/** @param {unknown} value @returns {Requirement["remote"]} */
function parseRemote(value) {
  try {
    if (value === null) return null;
    if (typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid remote");
    const remote = /** @type {{provider: string, number: number, url: string, state: string, importedAt: string, syncedAt?: string, lastSyncedHash?: string, lastCommentSyncedAt?: string}} */ (value);
    if (remote.provider !== "github" || !Number.isSafeInteger(remote.number) || remote.number < 1 || !["OPEN", "CLOSED"].includes(remote.state)) throw new Error("Invalid remote");
    const url = new URL(remote.url);
    if (url.protocol !== "https:") throw new Error("Invalid remote URL");
    requiredText(remote.importedAt, "importedAt");
    return {
      provider: "github",
      number: remote.number,
      url: url.toString(),
      state: remote.state,
      importedAt: remote.importedAt,
      ...(typeof remote.syncedAt === "string" ? { syncedAt: remote.syncedAt } : {}),
      ...(typeof remote.lastSyncedHash === "string" ? { lastSyncedHash: remote.lastSyncedHash } : {}),
      ...(typeof remote.lastCommentSyncedAt === "string" ? { lastCommentSyncedAt: remote.lastCommentSyncedAt } : {}),
    };
  } catch {
    throw new DomainError("INVALID_REMOTE", "Invalid GitHub remote metadata", 422);
  }
}

/** @param {string | undefined} source @param {string} field */
function parseStringList(source, field) {
  return source === undefined ? [] : stringList(JSON.parse(source), field);
}

/** @param {unknown} value @param {string} field @returns {string[]} */
function stringList(value, field) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item.trim())) {
    throw new DomainError("VALIDATION_ERROR", `${field} must be an array of non-empty strings`, 400);
  }
  return value.map((item) => item.trim());
}

/** @param {unknown} error */
function errorCode(error) {
  return typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
}

/** @param {unknown} value @param {string} field */
function requiredText(value, field) {
  if (typeof value !== "string" || !value.trim()) {
    throw new DomainError("VALIDATION_ERROR", `${field} is required`, 400);
  }
  return value.trim();
}
