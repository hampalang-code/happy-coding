import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { analyzeRequirements } from "./diagnostics.mjs";

export class RequirementIndex {
  /** @param {string} cwd */
  constructor(cwd) {
    this.cwd = cwd;
    this.cacheDirectory = join(cwd, ".requirements", ".cache");
    this.cachePath = join(this.cacheDirectory, "index.json");
  }

  async rebuild() {
    const { requirements, diagnostics } = await analyzeRequirements(this.cwd);
    if (diagnostics.length) return { rebuilt: false, requirements, diagnostics };
    /** @type {Record<string, any[]>} */
    const events = {};
    for (const requirement of requirements) {
      const path = join(this.cwd, ".requirements", "events", `${requirement.id}.jsonl`);
      try {
        const source = await readFile(path, "utf8");
        events[requirement.id] = source.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
      } catch (error) {
        if (errorCode(error) === "ENOENT") events[requirement.id] = [];
        else throw error;
      }
    }
    await mkdir(this.cacheDirectory, { recursive: true });
    const temporary = join(this.cacheDirectory, `${randomUUID()}.tmp`);
    await writeFile(temporary, JSON.stringify({ version: 1, requirements, events }, null, 2), "utf8");
    try {
      await rename(temporary, this.cachePath);
    } finally {
      await rm(temporary, { force: true });
    }
    return { rebuilt: true, requirements, diagnostics: [] };
  }

  /** @param {{query?: string, state?: string, includeArchived?: boolean}} options */
  async search(options) {
    const cached = await this.read();
    const requirements = cached ? cached.requirements : (await analyzeRequirements(this.cwd)).requirements;
    const query = options.query?.trim().toLocaleLowerCase();
    return requirements.filter((requirement) => {
      if (!options.includeArchived && requirement.state === "archived") return false;
      if (options.state && requirement.state !== options.state) return false;
      if (!query) return true;
      return [requirement.id, requirement.title, requirement.problem].some((value) => value.toLocaleLowerCase().includes(query));
    });
  }

  /** @returns {Promise<{requirements: import("./store.mjs").Requirement[]} | null>} */
  async read() {
    try {
      return JSON.parse(await readFile(this.cachePath, "utf8"));
    } catch {
      return null;
    }
  }

  async cacheDiagnostic() {
    try {
      JSON.parse(await readFile(this.cachePath, "utf8"));
      return null;
    } catch (error) {
      if (errorCode(error) === "ENOENT") return null;
      return {
        code: "INDEX_CORRUPT",
        message: "Derived requirement index is unreadable or invalid",
        path: ".requirements/.cache/index.json",
        hint: "Run reindex to rebuild the derived cache from Markdown and JSONL facts.",
      };
    }
  }

  async invalidate() {
    await rm(this.cachePath, { force: true });
  }
}

/** @param {unknown} error */
function errorCode(error) {
  return typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
}
