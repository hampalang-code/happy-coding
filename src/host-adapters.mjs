import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { DomainError } from "./store.mjs";

const execFileAsync = promisify(execFile);
const cliPath = fileURLToPath(new URL("./cli.mjs", import.meta.url));

/**
 * @typedef {object} HostAdapterSpec
 * @property {"zcode" | "claude-code" | "codex"} id
 * @property {string} name
 * @property {string} skillPath
 * @property {{cli: boolean, localHttp: boolean, notifications: boolean, hostEvents: boolean, htmlWorkbench: boolean}} capabilities
 * @property {string[]} degradations
 */

/** @type {Record<"zcode" | "claude-code" | "codex", HostAdapterSpec>} */
export const HOST_ADAPTERS = {
  zcode: {
    id: "zcode",
    name: "ZCode",
    skillPath: "skills/vibe-requirements/SKILL.md",
    capabilities: { cli: true, localHttp: true, notifications: true, hostEvents: true, htmlWorkbench: true },
    degradations: [],
  },
  "claude-code": {
    id: "claude-code",
    name: "Claude Code",
    skillPath: "skills/vibe-requirements/SKILL.md",
    capabilities: { cli: true, localHttp: true, notifications: false, hostEvents: true, htmlWorkbench: true },
    degradations: ["缺少宿主原生通知时，通过 CLI stdout 与 HTML 工作台状态栏提示用户确认关键门。"],
  },
  codex: {
    id: "codex",
    name: "Codex",
    skillPath: "skills/vibe-requirements/SKILL.md",
    capabilities: { cli: true, localHttp: true, notifications: false, hostEvents: false, htmlWorkbench: false },
    degradations: [
      "缺少宿主事件与通知能力时，完全降级为显式 CLI 调用（next / show / doctor），不依赖宿主 hooks 或 HTML。",
    ],
  },
};

export function listHostAdapters() {
  return Object.values(HOST_ADAPTERS);
}

/** @param {string} hostId */
export function getHostAdapterSpec(hostId) {
  if (hostId !== "zcode" && hostId !== "claude-code" && hostId !== "codex") {
    throw new DomainError("UNSUPPORTED_HOST", `Unsupported host adapter: ${hostId}`, 400);
  }
  return HOST_ADAPTERS[hostId];
}

/**
 * Thin host adapter: delegates all domain operations to the shared CLI without duplicating rules.
 * @param {"zcode" | "claude-code" | "codex"} hostId
 * @param {string} cwd
 * @param {NodeJS.ProcessEnv} [env]
 */
export function createHostAdapter(hostId, cwd, env = process.env) {
  const spec = getHostAdapterSpec(hostId);
  return {
    spec,
    /** @param {string[]} args */
    async run(args) {
      const { stdout } = await execFileAsync(process.execPath, [cliPath, ...args], {
        cwd,
        env: { ...process.env, ...env },
      });
      return JSON.parse(stdout);
    },
    /** @param {string} message */
    notify(message) {
      if (spec.capabilities.notifications) {
        return { delivered: true, degraded: false, channel: spec.id, message };
      }
      return {
        delivered: false,
        degraded: true,
        channel: "cli-stdout",
        reason: spec.degradations[0] || "Host does not support native notifications",
        message,
      };
    },
  };
}
