import { randomUUID } from "node:crypto";
import { open, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

/**
 * @typedef {object} Requirement
 * @property {string} id
 * @property {string} title
 * @property {string} problem
 * @property {string} state
 * @property {number} revision
 * @property {string} createdAt
 * @property {string} updatedAt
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
      const requirement = { id, title, problem, state: "inbox", revision: 1, createdAt: now, updatedAt: now };
      await this.writeAtomic(this.requirementPath(id), serializeRequirement(requirement));
      await this.appendEvent({
        eventId: randomUUID(),
        type: "requirement.created",
        requirementId: id,
        revision: 1,
        actor: input.actor || "user",
        at: now,
        data: { title, problem },
      });
      return requirement;
    });
  }

  /**
   * @param {string} id
   * @param {{title?: string, problem?: string, expectedRevision: number, actor?: string, reason?: string}} input
   * @returns {Promise<Requirement>}
   */
  async update(id, input) {
    await this.init();
    return this.withLock(async () => {
      const current = await this.get(id);
      if (!Number.isSafeInteger(input.expectedRevision)) {
        throw new DomainError("VALIDATION_ERROR", "expectedRevision is required", 400);
      }
      if (input.expectedRevision !== current.revision) {
        throw new DomainError("REVISION_CONFLICT", "Requirement has changed since it was read", 409, { requirement: current });
      }
      const title = input.title === undefined ? current.title : requiredText(input.title, "title");
      const problem = input.problem === undefined ? current.problem : requiredText(input.problem, "problem");
      const now = new Date().toISOString();
      const requirement = { ...current, title, problem, revision: current.revision + 1, updatedAt: now };
      await this.writeAtomic(this.requirementPath(id), serializeRequirement(requirement));
      await this.appendEvent({
        eventId: randomUUID(),
        type: "requirement.updated",
        requirementId: id,
        revision: requirement.revision,
        actor: input.actor || "user",
        reason: input.reason || "",
        at: now,
        data: { title, problem },
      });
      return requirement;
    });
  }

  /** @returns {Promise<Requirement[]>} */
  async list() {
    await this.init();
    const files = (await readdir(this.requirementsDir)).filter((file) => /^REQ-\d{4}\.md$/.test(file));
    const requirements = await Promise.all(files.map(async (file) => {
      const source = await readFile(join(this.requirementsDir, file), "utf8");
      return parseRequirement(source, file.slice(0, -3));
    }));
    return requirements.sort((a, b) => a.id.localeCompare(b.id));
  }

  /**
   * @param {string} id
   * @returns {Promise<Requirement>}
   */
  async get(id) {
    await this.init();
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
    const existing = await this.list();
    const highestExisting = existing.reduce((highest, item) => Math.max(highest, Number(item.id.slice(4)) + 1), 1);
    let allocated = 1;
    try {
      allocated = Number(await readFile(this.sequencePath, "utf8"));
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
    }
    const next = Math.max(highestExisting, Number.isSafeInteger(allocated) ? allocated : 1);
    await this.writeAtomic(this.sequencePath, `${next + 1}\n`);
    return `REQ-${String(next).padStart(4, "0")}`;
  }

  /** @param {{requirementId: string} & Record<string, unknown>} event */
  async appendEvent(event) {
    await writeFile(this.eventsPath(event.requirementId), `${JSON.stringify(event)}\n`, { flag: "a" });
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
  return `---\nid: ${requirement.id}\ntitle: ${JSON.stringify(requirement.title)}\nstate: ${requirement.state}\nrevision: ${requirement.revision}\ncreatedAt: ${JSON.stringify(requirement.createdAt)}\nupdatedAt: ${JSON.stringify(requirement.updatedAt)}\n---\n\n# ${requirement.title}\n\n## Problem\n\n${requirement.problem.trim()}\n`;
}

/**
 * @param {string} source
 * @param {string} expectedId
 * @returns {Requirement}
 */
function parseRequirement(source, expectedId) {
  const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  if (!match) throw new DomainError("INVALID_MARKDOWN", `${expectedId} has no valid front matter`, 422);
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
    const problem = source.slice(match[0].length).split(/## Problem\r?\n\r?\n/)[1]?.trim();
    const state = fields.state;
    const revision = Number(fields.revision);
    const createdAt = JSON.parse(fields.createdAt);
    const updatedAt = JSON.parse(fields.updatedAt);
    if (id !== expectedId || state !== "inbox" || !Number.isSafeInteger(revision) || revision < 1) {
      throw new Error("Invalid requirement fields");
    }
    return {
      id: expectedId,
      title: requiredText(title, "title"),
      problem: requiredText(problem, "problem"),
      state,
      revision,
      createdAt: requiredText(createdAt, "createdAt"),
      updatedAt: requiredText(updatedAt, "updatedAt"),
    };
  } catch (error) {
    if (error instanceof DomainError) throw error;
    throw new DomainError("INVALID_MARKDOWN", `${expectedId} contains invalid requirement data`, 422);
  }
}

/** @param {string} id */
function assertId(id) {
  if (!/^REQ-\d{4}$/.test(id)) throw new DomainError("INVALID_ID", "Requirement ID must look like REQ-0001", 400);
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
