import { spawn } from "node:child_process";
import { DomainError } from "./store.mjs";

/** @param {string} cwd @param {string} requirementId @param {{sha?: string, branch?: string, taskId?: string}} input */
export async function collectGitEvidence(cwd, requirementId, input) {
  if (input.sha && !/^[0-9a-f]{7,40}$/i.test(input.sha)) {
    throw new DomainError("VALIDATION_ERROR", "Invalid commit SHA", 400);
  }
  const args = input.sha
    ? ["show", "-s", "--format=%H%x00%s%x00%cI", input.sha]
    : input.branch
      ? ["log", "-1", "--format=%H%x00%s%x00%cI", `--grep=${requirementId}`, input.branch]
      : ["log", "-1", "--format=%H%x00%s%x00%cI", "--all", `--grep=${requirementId}`];
  let output = await runGit(cwd, args);
  if (!output && input.branch) {
    output = await runGit(cwd, ["log", "-1", "--format=%H%x00%s%x00%cI", input.branch]);
  }
  const [sha, title, committedAt] = output.split("\0");
  if (!sha || !title || !committedAt) throw new DomainError("GIT_EVIDENCE_NOT_FOUND", `No commit found for ${requirementId}`, 404);
  /** @type {import("./store.mjs").Requirement["evidence"][number]} */
  const evidence = {
    id: `git:${sha}`,
    type: "git",
    sha,
    title,
    committedAt,
    createdAt: new Date().toISOString(),
    ...(input.taskId ? { taskId: input.taskId } : {}),
  };
  return evidence;
}

/** @param {string} cwd @param {string[]} args */
function runGit(cwd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.once("error", () => reject(new DomainError("GIT_COMMAND_FAILED", "Unable to start git", 422)));
    child.once("close", (code) => {
      if (code === 0) return resolve(stdout.trim());
      reject(new DomainError("GIT_EVIDENCE_NOT_FOUND", stderr.trim() || `git exited with ${code}`, 404));
    });
  });
}
