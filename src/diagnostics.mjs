import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { isRequirementState } from "./lifecycle.mjs";
import { DomainError, parseRequirement } from "./store.mjs";
import { REQUIREMENT_FILE_PATTERN } from "./requirement-id.mjs";
import { INDEX_VERSION } from "./index-version.mjs";

/**
 * @typedef {object} Diagnostic
 * @property {string} code
 * @property {string} message
 * @property {string} path
 * @property {string} hint
 */

/** @param {string} cwd */
export async function analyzeRequirements(cwd) {
  const root = join(cwd, ".requirements");
  const requirementsDir = join(root, "requirements");
  const eventsDir = join(root, "events");
  /** @type {Diagnostic[]} */
  const diagnostics = [];
  /** @type {import("./store.mjs").Requirement[]} */
  const requirements = [];
  const knownIds = new Set();
  /** @type {Map<string, string[]>} */
  const idFiles = new Map();
  const files = await listFiles(requirementsDir, REQUIREMENT_FILE_PATTERN);

  for (const file of files) {
    const expectedId = file.slice(0, -3);
    const path = `.requirements/requirements/${file}`;
    let source;
    try {
      source = await readFile(join(requirementsDir, file), "utf8");
    } catch (error) {
      diagnostics.push(issue("UNREADABLE_FILE", `Cannot read ${path}`, path, error));
      continue;
    }
    const rawId = source.match(/^id:\s*(REQ-\d{4})\s*$/m)?.[1];
    const rawState = source.match(/^state:\s*(\S+)\s*$/m)?.[1];
    if (rawId) {
      knownIds.add(rawId);
      const existing = idFiles.get(rawId) || [];
      existing.push(file);
      idFiles.set(rawId, existing);
    }
    knownIds.add(expectedId);
    if (rawState && !isRequirementState(rawState)) {
      diagnostics.push(issue("INVALID_STATE", `${expectedId} has unsupported state ${rawState}`, path));
      continue;
    }
    if (rawId && rawId !== expectedId) {
      diagnostics.push(issue("ID_MISMATCH", `${file} contains ${rawId} instead of ${expectedId}`, path));
      continue;
    }
    try {
      const requirement = parseRequirement(source, expectedId);
      requirements.push(requirement);
      if (requirement.externalModified) {
        diagnostics.push(issue("EXTERNAL_MODIFIED", `${expectedId} content changed without a matching content hash`, path));
      }
      if (requirement.reopened && requirement.state === "done") {
        diagnostics.push(issue("INVALID_REOPENED_DONE", `${expectedId} cannot be reopened and done at the same time`, path));
      }
    } catch (error) {
      diagnostics.push(issue(error instanceof DomainError ? error.code : "INVALID_MARKDOWN", error instanceof Error ? error.message : String(error), path));
    }
  }

  for (const [id, duplicates] of idFiles) {
    if (duplicates.length > 1) {
      diagnostics.push(issue("DUPLICATE_ID", `${id} appears in ${duplicates.join(", ")}`, `.requirements/requirements/${duplicates[0]}`));
    }
  }

  for (const requirement of requirements) {
    for (const dependency of requirement.dependencies) {
      for (const reference of dependency.match(/REQ-\d{4}/g) || []) {
        if (!knownIds.has(reference)) {
          diagnostics.push(issue("BROKEN_DEPENDENCY", `${requirement.id} depends on missing ${reference}`, `.requirements/requirements/${requirement.id}.md`));
        }
      }
    }
    for (const link of requirement.relatedRequirements || []) {
      if (!knownIds.has(link.id)) {
        diagnostics.push(issue("BROKEN_LINK", `${requirement.id} links to missing ${link.id}`, `.requirements/requirements/${requirement.id}.md`));
      }
    }
  }

  const eventFiles = await listFiles(eventsDir, /^REQ-\d{4}\.jsonl$/);
  for (const file of eventFiles) {
    const expectedId = file.slice(0, -6);
    const path = `.requirements/events/${file}`;
    if (!knownIds.has(expectedId)) diagnostics.push(issue("ORPHAN_EVENTS", `${file} has no matching requirement`, path));
    let source;
    try {
      source = await readFile(join(eventsDir, file), "utf8");
    } catch (error) {
      diagnostics.push(issue("UNREADABLE_FILE", `Cannot read ${path}`, path, error));
      continue;
    }
    for (const [index, line] of source.split(/\r?\n/).entries()) {
      if (!line.trim()) continue;
      try {
        const event = JSON.parse(line);
        if (event.requirementId !== expectedId || !knownIds.has(event.requirementId)) {
          diagnostics.push(issue("BROKEN_LINK", `${file} line ${index + 1} references ${event.requirementId || "an unknown requirement"}`, path));
        }
      } catch {
        diagnostics.push(issue("INVALID_EVENTS", `${file} line ${index + 1} is not valid JSON`, path));
      }
    }
  }

  return { requirements, diagnostics };
}

/** @param {string} cwd */
export async function diagnoseWorkspace(cwd) {
  const result = await analyzeRequirements(cwd);
  try {
    const cached = JSON.parse(await readFile(join(cwd, ".requirements", ".cache", "index.json"), "utf8"));
    if (cached.version !== INDEX_VERSION) result.diagnostics.push(issue("INDEX_CORRUPT", "Derived requirement index has an unsupported version", ".requirements/.cache/index.json"));
  } catch (error) {
    if (!(typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT")) {
      result.diagnostics.push(issue("INDEX_CORRUPT", "Derived requirement index is unreadable or invalid", ".requirements/.cache/index.json"));
    }
  }
  return { ...result, ok: result.diagnostics.length === 0 };
}

/** @param {string} directory @param {RegExp} pattern */
async function listFiles(directory, pattern) {
  try {
    return (await readdir(directory)).filter((file) => pattern.test(file)).sort();
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
}

/**
 * @param {string} code
 * @param {string} message
 * @param {string} path
 * @param {unknown} [cause]
 * @returns {Diagnostic}
 */
function issue(code, message, path, cause) {
  const detail = cause === undefined ? message : `${message}: ${cause instanceof Error ? cause.message : String(cause)}`;
  /** @type {Record<string, string>} */
  const hints = {
    INVALID_STATE: "Restore a supported lifecycle state, then run doctor again.",
    ID_MISMATCH: "Rename the file or correct its front matter ID so they match exactly once.",
    DUPLICATE_ID: "Keep one canonical file for this requirement and remove or merge the duplicates manually.",
    ORPHAN_EVENTS: "Restore the matching requirement or move the orphan events aside after reviewing them.",
    BROKEN_LINK: "Restore the referenced requirement or correct the event's requirementId; do not delete history blindly.",
    INVALID_EVENTS: "Repair the invalid JSONL line or restore the event file from a known-good copy.",
    UNREADABLE_FILE: "Check file permissions and retry; do not replace the file with guessed content.",
    INVALID_MARKDOWN: "Repair front matter and the Problem section, then run doctor again.",
    EXTERNAL_MODIFIED: "Review the external content, then explicitly accept it with the accept command before further writes.",
    BROKEN_DEPENDENCY: "Restore the referenced requirement or correct the dependency text, then run doctor again.",
    INVALID_REMOTE: "Restore a valid GitHub remote object with provider, number, HTTPS URL, state, and importedAt.",
  };
  return { code, message: detail, path, hint: hints[code] || "Review and repair the reported file, then run doctor again." };
}
