import { createHash, randomUUID } from "node:crypto";
import { open, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { formatRequirementId, isRequirementId, REQUIREMENT_FILE_PATTERN, requirementIdNumber } from "./requirement-id.mjs";
import { isRequirementState, validateTransition } from "./lifecycle.mjs";
import { isGithubRequirement } from "./github-mapping.mjs";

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
 * @property {{provider: "github", number: number, url: string, state: string, importedAt: string} | null} remote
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
   * @param {number} expectedRevision
   * @param {(current: Requirement) => {requirement: Requirement, event: {requirementId: string} & Record<string, unknown>}} mutation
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
      await this.commit(requirement, event, previousSource);
      return requirement;
    });
  }

  /**
   * @param {string} id
   * @param {{title?: string, problem?: string, acceptanceCriteria?: string[], nonGoals?: string[], taskDrafts?: string[], dependencies?: string[], risks?: string[], expectedRevision: number, actor?: string, reason?: string}} input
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
      const reason = input.reason || "";
      if (typeof reason !== "string") throw new DomainError("VALIDATION_ERROR", "reason must be a string", 400);
      const now = new Date().toISOString();
      const requirement = { ...current, title, problem, acceptanceCriteria, nonGoals, taskDrafts, dependencies, risks, revision: current.revision + 1, updatedAt: now };
      const event = {
        eventId: randomUUID(),
        type: "requirement.updated",
        requirementId: id,
        revision: requirement.revision,
        actor: input.actor || "user",
        reason,
        at: now,
        data: { title, problem, acceptanceCriteria, nonGoals, taskDrafts, dependencies, risks },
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
      const requirement = { ...current, state: input.to, revision: current.revision + 1, updatedAt: now };
      const event = {
        eventId: randomUUID(),
        type: "requirement.transitioned",
        requirementId: id,
        revision: requirement.revision,
        actor,
        reason,
        at: now,
        data: { from: current.state, to: input.to },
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
   * @param {{requirementId: string} & Record<string, unknown>} event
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

    try {
      await this.writeAtomic(requirementPath, serializeRequirement(requirement));
      await this.writeAtomic(eventsPath, `${previousEvents}${JSON.stringify(event)}\n`);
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
    const remote = fields.remote === undefined ? null : parseRemote(JSON.parse(fields.remote));
    if (id !== expectedId || !isRequirementState(state) || !Number.isSafeInteger(revision) || revision < 1) {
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

/** @param {unknown} value @returns {Requirement["remote"]} */
function parseRemote(value) {
  try {
    if (value === null) return null;
    if (typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid remote");
    const remote = /** @type {{provider: string, number: number, url: string, state: string, importedAt: string}} */ (value);
    if (remote.provider !== "github" || !Number.isSafeInteger(remote.number) || remote.number < 1 || !["OPEN", "CLOSED"].includes(remote.state)) throw new Error("Invalid remote");
    const url = new URL(remote.url);
    if (url.protocol !== "https:") throw new Error("Invalid remote URL");
    requiredText(remote.importedAt, "importedAt");
    return { provider: "github", number: remote.number, url: url.toString(), state: remote.state, importedAt: remote.importedAt };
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
