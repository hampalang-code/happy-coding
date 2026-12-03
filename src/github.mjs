import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { DomainError, RequirementStore } from "./store.mjs";
import { isGithubRequirement } from "./github-mapping.mjs";
import { redactText } from "./redact.mjs";

export class GithubImporter {
  /** @param {string} cwd @param {RequirementStore} [store] */
  constructor(cwd, store = new RequirementStore(cwd)) {
    this.cwd = cwd;
    this.store = store;
  }

  async list() {
    const [issues, local] = await Promise.all([
      runGithub(["issue", "list", "--state", "all", "--limit", "100", "--json", "number,title,url,state"]),
      this.store.list({ includeArchived: true }),
    ]);
    if (!Array.isArray(issues)) invalidResponse();
    const summaries = /** @type {any[]} */ (issues);
    return summaries.map((issue) => ({
      ...validateIssueSummary(issue),
      imported: local.some((requirement) => isGithubRequirement(requirement, issue.number)),
    }));
  }

  /** @param {number} number */
  async import(number) {
    if (!Number.isSafeInteger(number) || number < 1) throw new DomainError("VALIDATION_ERROR", "GitHub issue number must be positive", 400);
    const issue = validateIssueDetail(await runGithub(["issue", "view", String(number), "--json", "number,title,body,url,state"]));
    if (issue.number !== number) invalidResponse();
    return this.store.importGithubIssue(issue);
  }

  /** @param {string} id */
  async previewPublish(id) {
    const requirement = await this.store.get(id);
    const built = buildGithubPayload(requirement);
    const marker = `<!-- vibe-requirement: ${requirement.id} -->`;

    if (!requirement.remote) {
      const issues = await runGithub(["issue", "list", "--state", "all", "--limit", "100", "--json", "number,title,body,url,state"]);
      if (!Array.isArray(issues)) invalidResponse();
      const existing = /** @type {any[]} */ (issues)
        .map((item) => validateIssueDetail({ ...item, body: typeof item.body === "string" ? item.body : "" }))
        .find((item) => item.body.includes(marker));
      if (existing) {
        return {
          action: /** @type {const} */ ("link-and-update"),
          remoteIssue: existing,
          payload: built.payload,
          mapping: built.mapping,
          sensitiveFindings: built.sensitiveFindings,
          diff: buildDiff(existing, built.payload),
          drift: false,
          payloadHash: built.payloadHash,
        };
      }
      return {
        action: /** @type {const} */ ("create"),
        remoteIssue: null,
        payload: built.payload,
        mapping: built.mapping,
        sensitiveFindings: built.sensitiveFindings,
        diff: buildDiff(null, built.payload),
        drift: false,
        payloadHash: built.payloadHash,
      };
    }

    const remoteIssue = validateIssueDetail(
      await runGithub(["issue", "view", String(requirement.remote.number), "--json", "number,title,body,url,state"]),
    );
    if (remoteIssue.number !== requirement.remote.number) invalidResponse();
    const remoteHash = contentHash(remoteIssue.title, remoteIssue.body, remoteIssue.state);
    const drift = Boolean(requirement.remote.lastSyncedHash && remoteHash !== requirement.remote.lastSyncedHash);
    return {
      action: /** @type {const} */ ("update"),
      remoteIssue,
      payload: built.payload,
      mapping: built.mapping,
      sensitiveFindings: built.sensitiveFindings,
      diff: buildDiff(remoteIssue, built.payload),
      drift,
      payloadHash: built.payloadHash,
    };
  }

  /**
   * @param {string} id
   * @param {{expectedRevision: number, actor?: string, confirmed?: boolean, overwriteDrift?: boolean, reason?: string}} input
   */
  async publish(id, input) {
    if (input.actor !== "user" || input.confirmed !== true) {
      throw new DomainError("APPROVAL_REQUIRED", "Publishing to GitHub requires explicit user confirmation", 403);
    }
    const before = await this.store.get(id);
    if (before.externalModified) {
      throw new DomainError("REVISION_CONFLICT", "Requirement content changed outside the tracked revision", 409, { requirement: before });
    }
    if (!Number.isSafeInteger(input.expectedRevision)) {
      throw new DomainError("VALIDATION_ERROR", "expectedRevision is required", 400);
    }
    if (input.expectedRevision !== before.revision) {
      throw new DomainError("REVISION_CONFLICT", "Requirement has changed since it was read", 409, { requirement: before });
    }
    const preview = await this.previewPublish(id);
    if (preview.drift && input.overwriteDrift !== true) {
      throw new DomainError("REMOTE_DRIFT", "Remote GitHub issue changed since last sync; confirm overwriteDrift to proceed", 409, { preview });
    }
    const now = new Date().toISOString();
    let remoteIssue;
    if (preview.action === "create") {
      const created = await runGithub(["issue", "create", "--title", preview.payload.title, "--body", preview.payload.body]);
      remoteIssue = validateIssueDetail(created);
    } else {
      const number = /** @type {{number: number}} */ (preview.remoteIssue).number;
      const edited = await runGithub(["issue", "edit", String(number), "--title", preview.payload.title, "--body", preview.payload.body]);
      remoteIssue = validateIssueDetail(edited);
    }
    const remote = {
      provider: /** @type {const} */ ("github"),
      number: remoteIssue.number,
      url: remoteIssue.url,
      state: remoteIssue.state,
      importedAt: before.remote?.importedAt || now,
      syncedAt: now,
      lastSyncedHash: contentHash(remoteIssue.title, remoteIssue.body, remoteIssue.state),
      ...(before.remote?.lastCommentSyncedAt ? { lastCommentSyncedAt: before.remote.lastCommentSyncedAt } : {}),
    };
    const requirement = await this.store.saveRemoteMapping(id, remote, {
      expectedRevision: input.expectedRevision,
      actor: "user",
      reason: input.reason || "",
      eventType: preview.action === "create" ? "requirement.published" : "requirement.synced",
    });
    return { requirement, remoteIssue, action: preview.action, driftOverwritten: preview.drift };
  }

  /** @param {string} id */
  async syncComments(id) {
    const requirement = await this.store.get(id);
    if (!requirement.remote) {
      throw new DomainError("REMOTE_NOT_LINKED", `Requirement ${id} is not linked to a GitHub issue`, 409);
    }
    const raw = await runGithub(["issue", "view", String(requirement.remote.number), "--json", "number,comments"]);
    if (!raw || typeof raw !== "object" || raw.number !== requirement.remote.number || !Array.isArray(raw.comments)) {
      invalidResponse();
    }
    const comments = raw.comments.map(validateComment);
    return this.store.syncGithubComments(id, comments, { syncedAt: new Date().toISOString() });
  }

  /**
   * @param {string} id
   * @param {{prNumber: number, criteria?: string[], taskId?: string, expectedRevision: number, actor?: string}} input
   */
  async syncPrEvidence(id, input) {
    const prNumber = Number(input.prNumber);
    if (!Number.isSafeInteger(prNumber) || prNumber < 1) {
      throw new DomainError("VALIDATION_ERROR", "prNumber must be a positive integer", 400);
    }
    const raw = await runGithub(["pr", "view", String(prNumber), "--json", "number,title,url,state,reviewDecision,statusCheckRollup"]);
    const pr = validatePullRequest(raw, prNumber);
    const now = new Date().toISOString();
    /** @type {import("./store.mjs").Requirement["evidence"][number]} */
    const evidence = {
      id: `github-pr:${pr.number}`,
      type: "github-pr",
      source: "github",
      prNumber: pr.number,
      title: redactText(pr.title),
      url: pr.url,
      prState: pr.state,
      reviewDecision: pr.reviewDecision,
      checks: pr.checks,
      result: summarizeChecks(pr.checks),
      criteria: Array.isArray(input.criteria) ? input.criteria : [],
      ...(input.taskId ? { taskId: input.taskId } : {}),
      refreshedAt: now,
      createdAt: now,
    };
    return this.store.upsertGithubPrEvidence(id, evidence, input.expectedRevision, input.actor || "user", input.taskId);
  }
}

/** @param {any} pr @param {number} expectedNumber */
function validatePullRequest(pr, expectedNumber) {
  if (!pr || typeof pr !== "object" || pr.number !== expectedNumber || typeof pr.title !== "string" || !["OPEN", "CLOSED", "MERGED"].includes(pr.state)) {
    invalidResponse();
  }
  const url = validateUrl(pr.url);
  const reviewDecision = typeof pr.reviewDecision === "string" ? pr.reviewDecision : "NONE";
  if (!Array.isArray(pr.statusCheckRollup)) invalidResponse();
  const checks = pr.statusCheckRollup.map((/** @type {any} */ check) => ({
    name: typeof check?.name === "string" ? check.name : typeof check?.context === "string" ? check.context : "check",
    conclusion: String(check?.conclusion || check?.state || check?.status || "UNKNOWN").toUpperCase(),
  }));
  return { number: pr.number, title: pr.title, url, state: pr.state, reviewDecision, checks };
}

/** @param {{name: string, conclusion: string}[]} checks */
function summarizeChecks(checks) {
  if (checks.length === 0) return "pending";
  const failedStates = new Set(["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STALE"]);
  const pendingStates = new Set(["PENDING", "IN_PROGRESS", "QUEUED", "EXPECTED", "WAITING"]);
  const passStates = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);
  if (checks.some((check) => failedStates.has(check.conclusion))) return "fail";
  if (checks.some((check) => pendingStates.has(check.conclusion))) return "pending";
  if (checks.every((check) => passStates.has(check.conclusion)) && checks.some((check) => check.conclusion === "SUCCESS")) return "pass";
  return "unknown";
}

/** @param {any} comment */
function validateComment(comment) {
  if (!comment || typeof comment !== "object" || typeof comment.id !== "string" || !comment.id.trim() || typeof comment.body !== "string" || typeof comment.createdAt !== "string") {
    invalidResponse();
  }
  const author = typeof comment.author === "string" ? comment.author : typeof comment.author?.login === "string" ? comment.author.login : "";
  if (!author.trim()) invalidResponse();
  return {
    id: comment.id,
    author: author.trim(),
    body: comment.body,
    createdAt: comment.createdAt,
    url: validateUrl(comment.url),
  };
}

/** @param {import("./store.mjs").Requirement} requirement */
function buildGithubPayload(requirement) {
  const rawTitle = requirement.title;
  const rawBody = [
    `<!-- vibe-requirement: ${requirement.id} -->`,
    `## Status`,
    `- Local ID: ${requirement.id}`,
    `- Local State: ${requirement.state}`,
    `- Reopened: ${requirement.reopened ? "yes" : "no"}`,
    `- Blocked: ${requirement.blocked ? `yes (${requirement.blockedReason})` : "no"}`,
    "",
    "## Problem",
    requirement.problem.trim(),
    ...(requirement.acceptanceCriteria.length ? ["", "## Acceptance Criteria", ...requirement.acceptanceCriteria.map((item) => `- ${item}`)] : []),
    ...(requirement.nonGoals.length ? ["", "## Non-Goals", ...requirement.nonGoals.map((item) => `- ${item}`)] : []),
    ...(requirement.tasks.length ? ["", "## Tasks", ...requirement.tasks.map((task) => `- [${task.state === "done" ? "x" : " "}] ${task.id} ${task.title} (${task.state})`)] : []),
  ].join("\n");

  const title = redactText(rawTitle);
  const body = redactText(rawBody);
  const hasSensitive = title !== rawTitle || body !== rawBody;
  return {
    payload: { title, body },
    mapping: {
      localId: requirement.id,
      localState: requirement.state,
      remoteState: requirement.state === "done" || requirement.state === "archived" ? "CLOSED" : "OPEN",
      labels: requirement.labels,
    },
    sensitiveFindings: {
      hasSensitive,
      message: hasSensitive ? "检测到敏感信息并已在预览中脱敏，请确认后再发布。" : "未检测到敏感信息。",
    },
    payloadHash: contentHash(title, body),
  };
}

/** @param {{title: string, body: string} | null} remote @param {{title: string, body: string}} local */
function buildDiff(remote, local) {
  return {
    titleChanged: !remote || remote.title !== local.title,
    bodyChanged: !remote || remote.body !== local.body,
    remoteTitle: remote ? remote.title : null,
    localTitle: local.title,
    remoteBody: remote ? remote.body : null,
    localBody: local.body,
  };
}

/** @param {string} title @param {string} body @param {string} [state] */
function contentHash(title, body, state = "OPEN") {
  return createHash("sha256").update(JSON.stringify({ title, body, state })).digest("hex");
}

/** @param {string[]} args */
function runGithub(args) {
  const timeout = Number(process.env.GITHUB_TIMEOUT_MS || 5000);
  const command = process.platform === "win32" ? "cmd.exe" : "gh";
  const commandArgs = process.platform === "win32" ? ["/d", "/c", "gh", ...args] : args;
  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      terminateGithub(child);
      reject(new DomainError("GITHUB_TIMEOUT", "GitHub request timed out", 504, { retryable: true }));
    }, timeout);
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.once("error", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new DomainError("GITHUB_UNAVAILABLE", "Unable to start GitHub CLI", 502, { retryable: true }));
    });
    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        reject(new DomainError("GITHUB_UNAVAILABLE", `GitHub CLI failed: ${stderr.trim() || `exit ${code}`}`, 502, { retryable: true }));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch {
        reject(new DomainError("GITHUB_INVALID_RESPONSE", "GitHub returned an invalid response", 502, { retryable: true }));
      }
    });
  });
}

/** @param {import("node:child_process").ChildProcess} child */
function terminateGithub(child) {
  if (process.platform === "win32" && child.pid) {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    child.kill("SIGKILL");
  }
}

/** @param {any} issue */
function validateIssueSummary(issue) {
  if (!issue || !Number.isSafeInteger(issue.number) || issue.number < 1 || typeof issue.title !== "string" || !["OPEN", "CLOSED"].includes(issue.state)) invalidResponse();
  return { number: issue.number, title: issue.title, url: validateUrl(issue.url), state: issue.state };
}

/** @param {any} issue */
function validateIssueDetail(issue) {
  const summary = validateIssueSummary(issue);
  if (typeof issue.body !== "string") invalidResponse();
  return { ...summary, body: issue.body };
}

/** @param {unknown} value @returns {string} */
function validateUrl(value) {
  try {
    const url = new URL(String(value));
    if (url.protocol !== "https:") invalidResponse();
    return url.toString();
  } catch {
    invalidResponse();
  }
}

/** @returns {never} */
function invalidResponse() {
  throw new DomainError("GITHUB_INVALID_RESPONSE", "GitHub returned an invalid response", 502, { retryable: true });
}
