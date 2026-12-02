import { spawn } from "node:child_process";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

export const cliPath = fileURLToPath(new URL("../src/cli.mjs", import.meta.url));
const execFileAsync = promisify(execFile);
const contexts = new WeakMap();

export async function makeTempRepo(t) {
  const cwd = await mkdtemp(join(tmpdir(), "vibe-requirements-"));
  await execFileAsync("git", ["init", "--quiet", cwd]);
  const stops = new Set();
  contexts.set(t, stops);
  t.after(async () => {
    for (const stop of stops) await stop();
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return cwd;
}

export async function startServer(t, cwd, env = {}) {
  const child = spawn(process.execPath, [cliPath, "serve", "--port", "0"], {
    cwd,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });

  const url = await new Promise((resolve, reject) => {
    let stdout = "";
    const timer = setTimeout(() => {
      reject(new Error(`Server did not start. stderr: ${stderr}`));
    }, 10_000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      const newline = stdout.indexOf("\n");
      if (newline === -1) return;
      clearTimeout(timer);
      try {
        resolve(JSON.parse(stdout.slice(0, newline)).url);
      } catch (error) {
        reject(error);
      }
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code) => {
      if (code !== 0) {
        clearTimeout(timer);
        reject(new Error(`Server exited with ${code}. stderr: ${stderr}`));
      }
    });
  });

  let stopped = false;
  const stop = async () => {
    if (stopped || child.exitCode !== null) return;
    stopped = true;
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGKILL");
    await exited;
  };
  contexts.get(t).add(stop);
  return { url, stop };
}

export async function api(url, path, options = {}) {
  const response = await fetch(new URL(path, url), {
    ...options,
    headers: {
      "content-type": "application/json",
      ...options.headers,
    },
  });
  const body = await response.json();
  return { status: response.status, body };
}
