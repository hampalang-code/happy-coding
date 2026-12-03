#!/usr/bin/env node
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { RequirementStore } from "./store.mjs";
import { startHttpServer } from "./server.mjs";
import { diagnoseWorkspace } from "./diagnostics.mjs";
import { RequirementIndex } from "./index.mjs";
import { GithubImporter } from "./github.mjs";
import { nextRequirements } from "./follow-up.mjs";
import { getHostAdapterSpec, listHostAdapters } from "./host-adapters.mjs";

const [command = "help", ...args] = process.argv.slice(2);
const store = new RequirementStore(process.cwd());

try {
  if (command === "serve") {
    const portIndex = args.indexOf("--port");
    const port = portIndex === -1 ? 0 : Number(args[portIndex + 1]);
    if (!Number.isSafeInteger(port) || port < 0 || port > 65535) throw new Error("Invalid port");
    const running = await startHttpServer({ port });
    console.log(JSON.stringify({ url: running.url, pid: process.pid }));
    const close = () => {
      running.close();
      running.server.close(() => process.exit(0));
      running.server.closeAllConnections();
    };
    process.once("SIGINT", close);
    process.once("SIGTERM", close);
  } else if (command === "ensure-server") {
    const cacheDir = join(process.cwd(), ".requirements", ".cache");
    const serverFile = join(cacheDir, "server.json");
    let existing = null;
    try {
      const saved = JSON.parse(await readFile(serverFile, "utf8"));
      if (saved?.url) {
        const res = await fetch(`${saved.url}/api/health`);
        if (res.ok) existing = saved;
      }
    } catch { /* start a new server */ }
    if (existing) {
      console.log(JSON.stringify({ ...existing, started: false }));
    } else {
      const selfPath = fileURLToPath(import.meta.url);
      const child = spawn(process.execPath, [selfPath, "serve", "--port", "0"], {
        cwd: process.cwd(),
        detached: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
      /** @type {{url: string, pid: number}} */
      const started = await new Promise((resolve, reject) => {
        let out = "";
        const timer = setTimeout(() => reject(new Error("Timed out starting workbench server")), 10_000);
        child.stdout.on("data", (chunk) => {
          out += String(chunk);
          const nl = out.indexOf("\n");
          if (nl !== -1) {
            clearTimeout(timer);
            try { resolve(JSON.parse(out.slice(0, nl))); } catch (err) { reject(err); }
          }
        });
        child.once("error", (err) => { clearTimeout(timer); reject(err); });
        child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`Server exited early (${code})`)); });
      });
      child.stdout.destroy();
      child.unref();
      await mkdir(cacheDir, { recursive: true });
      const info = { url: started.url, pid: started.pid, startedAt: new Date().toISOString() };
      await writeFile(serverFile, JSON.stringify(info, null, 2), "utf8");
      console.log(JSON.stringify({ ...info, started: true }));
    }
  } else if (command === "doc") {
    const filePath = optionalOption(args, "--file");
    const content = filePath ? await readFile(filePath, "utf8") : option(args, "--content");
    const revArg = optionalOption(args, "--revision");
    console.log(JSON.stringify(await store.saveStageDoc(args[0] || "", {
      stage: /** @type {"requirement" | "design" | "plan"} */ (option(args, "--stage")),
      content,
      expectedRevision: revArg !== undefined ? Number(revArg) : undefined,
      actor: optionalOption(args, "--actor") || "agent",
      reason: optionalOption(args, "--reason"),
    }), null, 2));
  } else if (command === "status") {
    console.log(JSON.stringify(await store.setAgentStatus(args[0] || "", {
      state: /** @type {"idle" | "working" | "waiting"} */ (option(args, "--state")),
      stage: optionalOption(args, "--stage"),
      message: optionalOption(args, "--message"),
    }), null, 2));
  } else if (command === "poll") {
    console.log(JSON.stringify(await store.consumeCollabMessages(args[0] || ""), null, 2));
  } else if (command === "wait") {
    const id = args[0] || "";
    const timeoutMs = Number(optionalOption(args, "--timeout") || 1_800_000);
    await store.setAgentStatus(id, {
      state: "waiting",
      stage: optionalOption(args, "--stage"),
      message: optionalOption(args, "--message") || "等待你在 HTML 工作台审阅、编辑或回复",
    });
    const deadline = Date.now() + timeoutMs;
    /** @type {{requirement: import("./store.mjs").Requirement, messages: import("./store.mjs").Requirement["collabMessages"]} | null} */
    let received = null;
    while (Date.now() < deadline) {
      const result = await store.consumeCollabMessages(id);
      if (result.messages.length > 0) {
        received = result;
        break;
      }
      await delay(250);
    }
    if (!received) {
      await store.setAgentStatus(id, { state: "idle", message: "等待超时" });
      throw new Error("WAIT_TIMEOUT: No user feedback received before timeout");
    }
    const latest = received.messages[received.messages.length - 1];
    const updated = await store.setAgentStatus(id, {
      state: "working",
      stage: received.requirement.stage,
      message: latest.action === "approve" ? `已收到批准，正在推进 ${received.requirement.stage}` : "已收到反馈，正在修订",
    });
    console.log(JSON.stringify({ requirement: updated, messages: received.messages, latest }, null, 2));
  } else if (command === "show") {
    console.log(JSON.stringify(await store.get(args[0] || ""), null, 2));
  } else if (command === "list") {
    console.log(JSON.stringify(await store.list({ includeArchived: args.includes("--all") }), null, 2));
  } else if (command === "create") {
    const title = option(args, "--title");
    const problem = option(args, "--problem");
    console.log(JSON.stringify(await store.create({ title, problem }), null, 2));
  } else if (command === "update") {
    const title = optionalOption(args, "--title");
    const problem = optionalOption(args, "--problem");
    const acceptanceCriteria = listOption(args, "--acceptance-criteria");
    const nonGoals = listOption(args, "--non-goal");
    const taskDrafts = listOption(args, "--task");
    const dependencies = listOption(args, "--dependency");
    const risks = listOption(args, "--risk");
    const labels = listOption(args, "--label");
    const expectedRevision = Number(option(args, "--revision"));
    const reason = optionalOption(args, "--reason");
    const actor = optionalOption(args, "--actor");
    console.log(JSON.stringify(await store.update(args[0] || "", { title, problem, acceptanceCriteria, nonGoals, taskDrafts, dependencies, risks, labels, expectedRevision, reason, actor }), null, 2));
  } else if (command === "materialize") {
    console.log(JSON.stringify(await store.materializeTasks(args[0] || "", {
      expectedRevision: Number(option(args, "--revision")),
      actor: optionalOption(args, "--actor") || "agent",
      assignee: option(args, "--assignee"),
    }), null, 2));
  } else if (command === "task" && args[0] === "add") {
    console.log(JSON.stringify(await store.createTask(args[1] || "", {
      title: option(args, "--title"),
      assignee: optionalOption(args, "--assignee"),
      expectedRevision: Number(option(args, "--revision")),
      actor: optionalOption(args, "--actor"),
      reason: optionalOption(args, "--reason"),
    }), null, 2));
  } else if (command === "task" && args[0] === "update") {
    console.log(JSON.stringify(await store.updateTask(args[1] || "", args[2] || "", {
      title: optionalOption(args, "--title"),
      state: /** @type {"todo" | "doing" | "blocked" | "done" | undefined} */ (optionalOption(args, "--state")),
      assignee: optionalOption(args, "--assignee"),
      expectedRevision: Number(option(args, "--revision")),
      actor: optionalOption(args, "--actor"),
      reason: optionalOption(args, "--reason"),
    }), null, 2));
  } else if (command === "block") {
    console.log(JSON.stringify(await store.setBlocked(args[0] || "", {
      blocked: option(args, "--blocked") === "true",
      expectedRevision: Number(option(args, "--revision")),
      actor: optionalOption(args, "--actor"),
      reason: optionalOption(args, "--reason"),
    }), null, 2));
  } else if (command === "verify") {
    console.log(JSON.stringify(await store.recordVerification(args[0] || "", {
      status: /** @type {"failed-verification" | "missing-evidence"} */ (option(args, "--status")),
      reason: option(args, "--reason"),
      expectedRevision: Number(option(args, "--revision")),
      actor: optionalOption(args, "--actor"),
    }), null, 2));
  } else if (command === "test" && args[0] === "run") {
    console.log(JSON.stringify(await store.addTestEvidence(args[1] || "", {
      command: option(args, "--command"),
      args: listOption(args, "--arg") || [],
      criteria: listOption(args, "--criteria") || [],
      timeoutMs: Number(optionalOption(args, "--timeout")) || undefined,
      expectedRevision: Number(option(args, "--revision")),
      actor: optionalOption(args, "--actor"),
      taskId: optionalOption(args, "--task"),
    }), null, 2));
  } else if (command === "evidence" && args[0] === "git") {
    console.log(JSON.stringify(await store.addGitEvidence(args[1] || "", {
      sha: optionalOption(args, "--sha"),
      branch: optionalOption(args, "--branch"),
      taskId: optionalOption(args, "--task"),
      expectedRevision: Number(option(args, "--revision")),
      actor: optionalOption(args, "--actor"),
    }), null, 2));
  } else if (command === "evidence" && args[0] === "manual") {
    console.log(JSON.stringify(await store.addManualEvidence(args[1] || "", {
      note: option(args, "--note"),
      url: optionalOption(args, "--url"),
      result: /** @type {"pass" | "fail" | "info"} */ (option(args, "--result")),
      taskId: optionalOption(args, "--task"),
      expectedRevision: Number(option(args, "--revision")),
      actor: optionalOption(args, "--actor"),
    }), null, 2));
  } else if (command === "evidence" && args[0] === "summary") {
    console.log(JSON.stringify(await store.addAgentSummaryEvidence(args[1] || "", {
      goal: option(args, "--goal"),
      actions: listOption(args, "--action") || [],
      results: listOption(args, "--result") || [],
      openItems: listOption(args, "--open") || [],
      taskId: optionalOption(args, "--task"),
      expectedRevision: Number(option(args, "--revision")),
      actor: optionalOption(args, "--actor"),
      confirmed: args.includes("--confirm"),
    }), null, 2));
  } else if (command === "evidence" && args[0] === "pr") {
    console.log(JSON.stringify(await new GithubImporter(process.cwd(), store).syncPrEvidence(args[1] || "", {
      prNumber: Number(option(args, "--pr")),
      criteria: listOption(args, "--criteria") || [],
      taskId: optionalOption(args, "--task"),
      expectedRevision: Number(option(args, "--revision")),
      actor: optionalOption(args, "--actor"),
    }), null, 2));
  } else if (command === "feedback" && args[0] === "add") {
    console.log(JSON.stringify(await store.addFeedback(args[1] || "", {
      body: option(args, "--body"),
      author: optionalOption(args, "--author"),
      suggestedClassification: /** @type {"discussion" | "defect" | "new-scope" | undefined} */ (optionalOption(args, "--suggest")),
      expectedRevision: Number(option(args, "--revision")),
      actor: optionalOption(args, "--actor"),
    }), null, 2));
  } else if (command === "feedback" && args[0] === "confirm") {
    console.log(JSON.stringify(await store.confirmFeedback(args[1] || "", args[2] || "", {
      classification: /** @type {"discussion" | "defect" | "new-scope"} */ (option(args, "--classification")),
      reason: optionalOption(args, "--reason"),
      targetState: /** @type {"review" | "clarified" | "planned" | undefined} */ (optionalOption(args, "--target")),
      title: optionalOption(args, "--title"),
      problem: optionalOption(args, "--problem"),
      expectedRevision: Number(option(args, "--revision")),
      actor: optionalOption(args, "--actor"),
      confirmed: args.includes("--confirm"),
    }), null, 2));
  } else if (command === "transition") {
    const expectedRevision = Number(option(args, "--revision"));
    console.log(JSON.stringify(await store.transition(args[0] || "", {
      to: args[1] || "",
      expectedRevision,
      actor: optionalOption(args, "--actor"),
      reason: optionalOption(args, "--reason"),
      confirmed: args.includes("--confirm"),
    }), null, 2));
  } else if (command === "next") {
    const index = new RequirementIndex(process.cwd());
    console.log(JSON.stringify(nextRequirements(await index.search({})), null, 2));
  } else if (command === "github-list") {
    console.log(JSON.stringify(await new GithubImporter(process.cwd(), store).list(), null, 2));
  } else if (command === "import") {
    console.log(JSON.stringify(await new GithubImporter(process.cwd(), store).import(Number(args[0])), null, 2));
  } else if (command === "publish" || command === "sync") {
    const github = new GithubImporter(process.cwd(), store);
    if (args.includes("--preview")) {
      console.log(JSON.stringify(await github.previewPublish(args[0] || ""), null, 2));
    } else {
      console.log(JSON.stringify(await github.publish(args[0] || "", {
        expectedRevision: Number(option(args, "--revision")),
        actor: optionalOption(args, "--actor"),
        confirmed: args.includes("--confirm"),
        overwriteDrift: args.includes("--overwrite-drift"),
        reason: optionalOption(args, "--reason"),
      }), null, 2));
    }
  } else if (command === "sync-comments") {
    console.log(JSON.stringify(await new GithubImporter(process.cwd(), store).syncComments(args[0] || ""), null, 2));
  } else if (command === "adapter" && args[0] === "list") {
    console.log(JSON.stringify(listHostAdapters(), null, 2));
  } else if (command === "adapter" && args[0] === "info") {
    console.log(JSON.stringify(getHostAdapterSpec(args[1] || ""), null, 2));
  } else if (command === "doctor") {
    const report = await diagnoseWorkspace(process.cwd());
    console.log(JSON.stringify({ ok: report.ok, diagnostics: report.diagnostics }, null, 2));
  } else if (command === "reindex") {
    console.log(JSON.stringify(await new RequirementIndex(process.cwd()).rebuild(), null, 2));
  } else if (command === "accept") {
    console.log(JSON.stringify(await store.acknowledge(args[0] || "", {
      expectedRevision: Number(option(args, "--revision")),
      actor: optionalOption(args, "--actor"),
      reason: optionalOption(args, "--reason"),
    }), null, 2));
  } else if (command === "archive") {
    console.log(JSON.stringify(await store.archive(args[0] || "", {
      expectedRevision: Number(option(args, "--revision")),
      actor: optionalOption(args, "--actor"),
      reason: optionalOption(args, "--reason"),
    }), null, 2));
  } else {
    console.log("Commands: create --title <title> --problem <problem> | list [--all] | show <id> | update <id> [fields] --revision <number> | materialize <id> --revision <number> --assignee <agent> | task add <id> --title <title> --revision <number> [--assignee <agent>] | task update <id> <taskId> [--state <state>] [--assignee <agent>] --revision <number> | block <id> --blocked <boolean> --revision <number> [--reason <reason>] | verify <id> --status <status> --reason <reason> --revision <number> | test run <id> --command <command> [--arg <arg>] [--criteria <criterion>] --revision <number> [--timeout <ms>] | evidence git <id> [--sha <sha>] [--task <taskId>] --revision <number> | evidence manual <id> --note <note> --result <result> --revision <number> | evidence summary <id> --goal <goal> [--action <action>] [--result <result>] [--open <item>] [--confirm] --revision <number> | evidence pr <id> --pr <number> [--criteria <criterion>] [--task <taskId>] --revision <number> | feedback add <id> --body <text> [--suggest discussion|defect|new-scope] --revision <number> | feedback confirm <id> <feedbackId> --classification discussion|defect|new-scope [--target review|clarified|planned] [--title <title>] [--reason <reason>] --revision <number> --actor user --confirm | transition <id> <state> --revision <number> [--actor <actor>] [--confirm] [--reason <reason>] | accept <id> --revision <number> --actor user [--reason <reason>] | archive <id> --revision <number> --actor user [--reason <reason>] | github-list | import <number> | publish <id> [--preview | --revision <number> --actor user --confirm [--overwrite-drift]] | sync <id> [--preview | --revision <number> --actor user --confirm [--overwrite-drift]] | sync-comments <id> | doctor | reindex | serve [--port <port>]");
  }
  if (["create", "update", "transition", "archive", "materialize", "task", "block", "accept", "import", "publish", "sync", "sync-comments", "verify", "evidence", "test", "feedback", "doc"].includes(command)) {
    await new RequirementIndex(process.cwd()).invalidate();
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

/** @param {string[]} args @param {string} name */
function option(args, name) {
  const index = args.indexOf(name);
  return index === -1 ? "" : args[index + 1] || "";
}

/** @param {string[]} args @param {string} name */
function optionalOption(args, name) {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1] || "";
}

/** @param {string[]} args @param {string} name @returns {string[] | undefined} */
function listOption(args, name) {
  const values = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === name) values.push(args[index + 1] || "");
  }
  return values.length ? values : undefined;
}
