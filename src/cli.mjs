#!/usr/bin/env node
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
  if (["create", "update", "transition", "archive", "materialize", "task", "block", "accept", "import", "publish", "sync", "sync-comments", "verify", "evidence", "test", "feedback"].includes(command)) {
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
