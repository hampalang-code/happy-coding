#!/usr/bin/env node
import { RequirementStore } from "./store.mjs";
import { startHttpServer } from "./server.mjs";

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
      running.server.close(() => process.exit(0));
      running.server.closeAllConnections();
    };
    process.once("SIGINT", close);
    process.once("SIGTERM", close);
  } else if (command === "show") {
    console.log(JSON.stringify(await store.get(args[0] || ""), null, 2));
  } else if (command === "list") {
    console.log(JSON.stringify(await store.list(), null, 2));
  } else if (command === "create") {
    const title = option(args, "--title");
    const problem = option(args, "--problem");
    console.log(JSON.stringify(await store.create({ title, problem }), null, 2));
  } else if (command === "update") {
    const title = optionalOption(args, "--title");
    const problem = optionalOption(args, "--problem");
    const expectedRevision = Number(option(args, "--revision"));
    const reason = optionalOption(args, "--reason");
    console.log(JSON.stringify(await store.update(args[0] || "", { title, problem, expectedRevision, reason }), null, 2));
  } else {
    console.log("Commands: create --title <title> --problem <problem> | list | show <id> | update <id> [--title <title>] [--problem <problem>] --revision <number> [--reason <reason>] | serve [--port <port>]");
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
