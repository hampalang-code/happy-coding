#!/usr/bin/env node
import { RequirementStore } from "./store.mjs";
import { startHttpServer } from "./server.mjs";
import { diagnoseWorkspace } from "./diagnostics.mjs";
import { RequirementIndex } from "./index.mjs";
import { GithubImporter } from "./github.mjs";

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
    const expectedRevision = Number(option(args, "--revision"));
    const reason = optionalOption(args, "--reason");
    const actor = optionalOption(args, "--actor");
    console.log(JSON.stringify(await store.update(args[0] || "", { title, problem, acceptanceCriteria, nonGoals, taskDrafts, dependencies, risks, expectedRevision, reason, actor }), null, 2));
  } else if (command === "transition") {
    const expectedRevision = Number(option(args, "--revision"));
    console.log(JSON.stringify(await store.transition(args[0] || "", {
      to: args[1] || "",
      expectedRevision,
      actor: optionalOption(args, "--actor"),
      reason: optionalOption(args, "--reason"),
      confirmed: args.includes("--confirm"),
    }), null, 2));
  } else if (command === "github-list") {
    console.log(JSON.stringify(await new GithubImporter(process.cwd(), store).list(), null, 2));
  } else if (command === "import") {
    console.log(JSON.stringify(await new GithubImporter(process.cwd(), store).import(Number(args[0])), null, 2));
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
    console.log("Commands: create --title <title> --problem <problem> | list [--all] | show <id> | update <id> [fields] --revision <number> | transition <id> <state> --revision <number> [--actor <actor>] [--confirm] [--reason <reason>] | accept <id> --revision <number> --actor user [--reason <reason>] | archive <id> --revision <number> --actor user [--reason <reason>] | github-list | import <number> | doctor | reindex | serve [--port <port>]");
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
