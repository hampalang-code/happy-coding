import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { DomainError } from "./store.mjs";
import { criterionIds } from "./verification-rules.mjs";

/**
 * @param {string} cwd
 * @param {import("./store.mjs").Requirement} requirement
 * @param {{command: string, args?: string[], criteria: string[], timeoutMs?: number}} input
 */
export async function runTestCommand(cwd, requirement, input) {
  if (typeof input.command !== "string" || !input.command.trim()) throw new DomainError("VALIDATION_ERROR", "command is required", 400);
  if (!Array.isArray(input.criteria) || input.criteria.length === 0 || input.criteria.some((item) => !criterionIds(requirement).includes(item))) {
    throw new DomainError("INVALID_ACCEPTANCE_CRITERIA", "criteria must reference existing acceptance criteria", 422);
  }
  const args = input.args || [];
  if (!Array.isArray(args) || args.some((arg) => typeof arg !== "string")) throw new DomainError("VALIDATION_ERROR", "args must be a string array", 400);
  const startedAt = new Date().toISOString();
  const timeoutMs = input.timeoutMs || Number(process.env.TEST_TIMEOUT_MS || 60_000);
  const execution = await execute(cwd, input.command, args, timeoutMs);
  const finishedAt = new Date().toISOString();
  const logDirectory = join(cwd, ".requirements", ".cache", "test-logs", requirement.id);
  await mkdir(logDirectory, { recursive: true });
  const logName = `${Date.now()}-${randomUUID()}.log`;
  await writeFile(join(logDirectory, logName), execution.output, "utf8");
  /** @type {import("./store.mjs").Requirement["evidence"][number]} */
  const evidence = {
    id: `test:${randomUUID()}`,
    type: "test",
    command: input.command,
    args,
    exitCode: execution.exitCode,
    result: execution.timeout || execution.partial || execution.error ? "error" : execution.exitCode === 0 ? "pass" : "fail",
    startedAt,
    finishedAt,
    logPath: `.requirements/.cache/test-logs/${requirement.id}/${logName}`,
    criteria: input.criteria,
    partial: execution.partial,
    timeout: execution.timeout,
    error: execution.error,
    createdAt: finishedAt,
  };
  return evidence;
}

/** @param {string} cwd @param {string} command @param {string[]} args @param {number} timeoutMs */
function execute(cwd, command, args, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, shell: false, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let partial = false;
    let timeout = false;
    /** @type {number | null} */
    let exitCode = null;
    let spawnError = "";
    const timer = setTimeout(() => {
      timeout = true;
      terminate(child);
    }, timeoutMs);
    /** @param {unknown} chunk */
    const append = (chunk) => {
      if (output.length >= 1_000_000) {
        partial = true;
        return;
      }
      output += String(chunk);
      if (output.length > 1_000_000) {
        output = output.slice(0, 1_000_000);
        partial = true;
      }
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    child.once("error", (error) => { spawnError = error.message; });
    child.once("close", (code) => {
      clearTimeout(timer);
      exitCode = code;
      resolve({ output, partial, timeout, exitCode, error: spawnError || undefined });
    });
  });
}

/** @param {import("node:child_process").ChildProcess} child */
function terminate(child) {
  if (process.platform === "win32" && child.pid) spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else child.kill("SIGKILL");
}
