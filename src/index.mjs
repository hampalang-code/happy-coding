import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { analyzeRequirements } from "./diagnostics.mjs";
import { followUpSignals } from "./follow-up.mjs";
import { INDEX_VERSION } from "./index-version.mjs";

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
    await writeFile(temporary, JSON.stringify({ version: INDEX_VERSION, requirements, events }, null, 2), "utf8");
    try {
      await rename(temporary, this.cachePath);
    } finally {
      await rm(temporary, { force: true });
    }
    return { rebuilt: true, requirements, diagnostics: [] };
  }

  /** @param {{query?: string, state?: string, includeArchived?: boolean, label?: string, blocked?: boolean, followUp?: string}} options */
  async search(options) {
    const cached = await this.read();
    const requirements = cached ? cached.requirements : (await analyzeRequirements(this.cwd)).requirements;
    const query = options.query?.trim().toLocaleLowerCase();
    return requirements.filter((requirement) => {
      if (!options.includeArchived && requirement.state === "archived") return false;
      if (options.state && requirement.state !== options.state) return false;
      if (options.label && !requirement.labels.includes(options.label)) return false;
      const signals = followUpSignals(requirement);
      if (options.blocked && !signals.includes("blocked")) return false;
      if (options.followUp && !signals.includes(options.followUp)) return false;
      if (!query) return true;
      return [requirement.id, requirement.title, requirement.problem].some((value) => value.toLocaleLowerCase().includes(query));
    });
  }

  /** @returns {Promise<{requirements: import("./store.mjs").Requirement[]} | null>} */
  async read() {
    try {
      const cached = JSON.parse(await readFile(this.cachePath, "utf8"));
      if (!cached || cached.version !== INDEX_VERSION || !Array.isArray(cached.requirements)) return null;
      cached.requirements = cached.requirements.map((/** @type {import("./store.mjs").Requirement} */ requirement) => ({
        ...requirement,
        tasks: requirement.tasks || [],
        labels: requirement.labels || [],
        blocked: requirement.blocked === true,
        blockedReason: requirement.blockedReason || "",
        verification: requirement.verification || null,
        evidence: requirement.evidence || [],
      }));
      return cached;
    } catch {
      return null;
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
