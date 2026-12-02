import { spawn } from "node:child_process";
import { DomainError, RequirementStore } from "./store.mjs";
import { isGithubRequirement } from "./github-mapping.mjs";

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
