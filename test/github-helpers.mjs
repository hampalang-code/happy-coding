import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

export async function makeFakeGithub(t, issues, prs = []) {
  const directory = await mkdtemp(join(tmpdir(), "fake-github-"));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const scriptPath = join(directory, "fake-gh.mjs");
  const fixturePath = join(directory, "fixture.json");
  await writeFile(fixturePath, JSON.stringify({ issues, prs }), "utf8");
  await writeFile(scriptPath, `
import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
const args = process.argv.slice(2);
const mode = process.env.FAKE_GH_MODE || "success";
const wait = Number(process.env.FAKE_GH_DELAY || 0);
if (wait) await delay(wait);
if (mode === "fail" || mode === "timeout") {
  console.error("simulated GitHub failure");
  process.exit(1);
}
if (mode === "invalid") {
  console.log("not-json");
  process.exit(0);
}
if (mode === "invalid-shape") {
  console.log(JSON.stringify({ number: String(args[2] || "42") }));
  process.exit(0);
}
const fixture = JSON.parse(await readFile(process.env.FAKE_GH_FIXTURE, "utf8"));
if (args[0] === "issue" && args[1] === "list") {
  console.log(JSON.stringify(fixture.issues.map(({ number, title, body, url, state }) => ({ number, title, body: body || "", url, state }))));
  process.exit(0);
}
if (args[0] === "issue" && args[1] === "view") {
  const requested = Number(args[2]);
  const issue = mode === "mismatch"
    ? fixture.issues.find((item) => item.number !== requested)
    : fixture.issues.find((item) => item.number === requested);
  if (!issue) {
    console.error("issue not found");
    process.exit(1);
  }
  const response = mode === "invalid-state" ? { ...issue, state: "PENDING" } : issue;
  console.log(JSON.stringify(response));
  process.exit(0);
}
if (args[0] === "issue" && args[1] === "create") {
  const title = args[args.indexOf("--title") + 1] || "";
  const body = args[args.indexOf("--body") + 1] || "";
  const number = fixture.issues.reduce((highest, item) => Math.max(highest, item.number + 1), 100);
  const url = "https://github.com/example/repo/issues/" + number;
  fixture.issues.push({ number, title, body, url, state: "OPEN" });
  await writeFile(process.env.FAKE_GH_FIXTURE, JSON.stringify(fixture), "utf8");
  console.log(JSON.stringify({ number, title, body, url, state: "OPEN" }));
  process.exit(0);
}
if (args[0] === "issue" && args[1] === "edit") {
  const number = Number(args[2]);
  const issue = fixture.issues.find((item) => item.number === number);
  if (!issue) {
    console.error("issue not found");
    process.exit(1);
  }
  const titleIndex = args.indexOf("--title");
  const bodyIndex = args.indexOf("--body");
  if (titleIndex !== -1) issue.title = args[titleIndex + 1] || "";
  if (bodyIndex !== -1) issue.body = args[bodyIndex + 1] || "";
  await writeFile(process.env.FAKE_GH_FIXTURE, JSON.stringify(fixture), "utf8");
  console.log(JSON.stringify(issue));
  process.exit(0);
}
if (args[0] === "pr" && args[1] === "view") {
  const requested = Number(args[2]);
  const pr = (fixture.prs || []).find((item) => item.number === requested);
  if (!pr) {
    console.error("pr not found");
    process.exit(1);
  }
  console.log(JSON.stringify(pr));
  process.exit(0);
}
console.error("unexpected gh arguments: " + args.join(" "));
process.exit(1);
`, "utf8");

  const binDirectory = join(directory, "bin");
  await mkdir(binDirectory);
  if (process.platform === "win32") {
    await writeFile(join(binDirectory, "gh.cmd"), `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`, "utf8");
  } else {
    const executable = join(binDirectory, "gh");
    await writeFile(executable, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`, "utf8");
    await chmod(executable, 0o755);
  }
  return {
    PATH: `${binDirectory}${delimiter}${process.env.PATH}`,
    FAKE_GH_FIXTURE: fixturePath,
    GITHUB_TIMEOUT_MS: "2000",
  };
}
