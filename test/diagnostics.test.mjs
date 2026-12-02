import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { api, cliPath, makeTempRepo, startServer } from "./helpers.mjs";

const execFileAsync = promisify(execFile);

test("非法状态、重复 ID、孤儿事件和断裂关联进入诊断且修复后恢复", async (t) => {
  const cwd = await makeTempRepo(t);
  const server = await startServer(t, cwd);
  const first = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "有效需求", problem: "损坏文件不能拖垮整个工作区。" }),
  });
  const second = await api(server.url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "非法状态需求", problem: "这条需求会被外部改为非法状态。" }),
  });
  const validId = first.body.requirement.id;
  const invalidId = second.body.requirement.id;
  const requirementsDir = join(cwd, ".requirements", "requirements");
  const eventsDir = join(cwd, ".requirements", "events");
  const invalidPath = join(requirementsDir, `${invalidId}.md`);
  const invalidSource = await readFile(invalidPath, "utf8");
  await writeFile(invalidPath, invalidSource.replace("state: inbox", "state: not-a-state"), "utf8");
  await copyFile(join(requirementsDir, `${validId}.md`), join(requirementsDir, "REQ-0003.md"));
  const validEventsPath = join(eventsDir, `${validId}.jsonl`);
  const validEvents = await readFile(validEventsPath, "utf8");
  await writeFile(validEventsPath, `${validEvents}${JSON.stringify({ requirementId: "REQ-9999", type: "requirement.updated" })}\n`, "utf8");
  await writeFile(join(eventsDir, "REQ-9999.jsonl"), `${JSON.stringify({ requirementId: "REQ-9999", type: "requirement.created" })}\n`, "utf8");

  const diagnostics = await api(server.url, "/api/diagnostics");
  assert.equal(diagnostics.status, 200);
  assert.equal(diagnostics.body.ok, false);
  const codes = diagnostics.body.diagnostics.map((item) => item.code);
  for (const code of ["INVALID_STATE", "DUPLICATE_ID", "ORPHAN_EVENTS", "BROKEN_LINK"]) {
    assert.ok(codes.includes(code), `${code} not found in ${codes.join(", ")}`);
  }
  for (const item of diagnostics.body.diagnostics) {
    assert.equal(item.path.startsWith(".requirements/"), true);
    assert.equal(typeof item.hint, "string");
    assert.equal(item.hint.length > 0, true);
  }

  const listed = await api(server.url, "/api/requirements");
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.body.requirements.map((item) => item.id), [validId]);
  assert.equal((await api(server.url, `/api/requirements/${invalidId}`)).status, 422);
  const cliDoctor = await execFileAsync(process.execPath, [cliPath, "doctor"], { cwd });
  assert.equal(JSON.parse(cliDoctor.stdout).ok, false);
  assert.ok(JSON.parse(cliDoctor.stdout).diagnostics.some((item) => item.code === "DUPLICATE_ID"));

  await writeFile(invalidPath, invalidSource, "utf8");
  await rm(join(requirementsDir, "REQ-0003.md"));
  await rm(join(eventsDir, "REQ-9999.jsonl"));
  await writeFile(validEventsPath, validEvents, "utf8");
  const recovered = await api(server.url, "/api/diagnostics");
  assert.equal(recovered.body.ok, true);
  assert.deepEqual(recovered.body.diagnostics, []);
  assert.equal((await api(server.url, `/api/requirements/${invalidId}`)).status, 200);
});
