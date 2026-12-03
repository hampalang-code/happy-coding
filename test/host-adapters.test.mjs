import assert from "node:assert/strict";
import { test } from "node:test";
import { makeTempRepo } from "./helpers.mjs";
import { makeFakeGithub } from "./github-helpers.mjs";
import { createHostAdapter, listHostAdapters } from "../src/host-adapters.mjs";

test("三类宿主适配器声明能力并在缺失能力时显式降级，不复制领域规则", async () => {
  const adapters = listHostAdapters();
  assert.deepEqual(adapters.map((item) => item.id), ["zcode", "claude-code", "codex"]);

  const zcode = createHostAdapter("zcode", process.cwd());
  assert.equal(zcode.notify("ready gate").delivered, true);
  assert.equal(zcode.notify("ready gate").degraded, false);

  const claude = createHostAdapter("claude-code", process.cwd());
  assert.equal(claude.notify("ready gate").delivered, false);
  assert.equal(claude.notify("ready gate").degraded, true);

  const codex = createHostAdapter("codex", process.cwd());
  assert.equal(codex.spec.capabilities.hostEvents, false);
  assert.equal(codex.spec.capabilities.htmlWorkbench, false);
  assert.equal(codex.notify("done gate").degraded, true);
});

for (const hostId of /** @type {const} */ (["zcode", "claude-code", "codex"])) {
  test(`宿主适配器 ${hostId} 通过共享 CLI 完成全流程闭环并一致强制人工门`, async (t) => {
    const cwd = await makeTempRepo(t);
    const ghEnv = await makeFakeGithub(t, []);
    const adapter = createHostAdapter(hostId, cwd, ghEnv);

    // 1. 创建与澄清计划
    const created = await adapter.run(["create", "--title", `${hostId} 闭环需求`, "--problem", "端到端验证单一事实源与人工门。"]);
    const id = created.id;
    let rev = created.revision;

    const updated = await adapter.run([
      "update", id,
      "--acceptance-criteria", "所有宿主一致执行人工门",
      "--non-goal", "不复制状态机",
      "--task", "执行端到端验证",
      "--dependency", "Node.js CLI",
      "--risk", "宿主能力缺失",
      "--revision", String(rev), "--actor", "agent",
    ]);
    rev = updated.revision;

    for (const to of ["triaged", "clarified", "planned"]) {
      const moved = await adapter.run(["transition", id, to, "--revision", String(rev), "--actor", "agent", "--reason", "推进"]);
      rev = moved.revision;
    }

    // 2. Agent 尝试确认 ready 必须被拒绝
    await assert.rejects(adapter.run(["transition", id, "ready", "--revision", String(rev), "--actor", "agent", "--confirm", "--reason", "越权"]));
    const ready = await adapter.run(["transition", id, "ready", "--revision", String(rev), "--actor", "user", "--confirm", "--reason", "用户批准"]);
    rev = ready.revision;

    // 3. 任务物化、分配、执行、测试证据、review、verifying
    const mat = await adapter.run(["materialize", id, "--revision", String(rev), "--assignee", "agent"]);
    rev = mat.requirement.revision;
    const assigned = await adapter.run(["transition", id, "assigned", "--revision", String(rev), "--actor", "agent"]);
    rev = assigned.revision;
    const doing = await adapter.run(["task", "update", id, "T-001", "--state", "doing", "--revision", String(rev), "--actor", "agent"]);
    rev = doing.revision;
    const inProgress = await adapter.run(["transition", id, "in-progress", "--revision", String(rev), "--actor", "agent"]);
    rev = inProgress.revision;
    const doneTask = await adapter.run(["task", "update", id, "T-001", "--state", "done", "--revision", String(rev), "--actor", "agent"]);
    rev = doneTask.revision;
    const tested = await adapter.run([
      "test", "run", id,
      "--command", process.execPath,
      "--arg", "--eval",
      "--arg", "console.log('pass')",
      "--criteria", "AC-001",
      "--revision", String(rev), "--actor", "agent",
    ]);
    rev = tested.requirement.revision;
    const review = await adapter.run(["transition", id, "review", "--revision", String(rev), "--actor", "agent"]);
    rev = review.revision;
    const verifying = await adapter.run(["transition", id, "verifying", "--revision", String(rev), "--actor", "agent"]);
    rev = verifying.revision;

    // 4. Agent 尝试确认 done 必须被拒绝，用户确认通过
    await assert.rejects(adapter.run(["transition", id, "done", "--revision", String(rev), "--actor", "agent", "--confirm", "--reason", "越权"]));
    const done = await adapter.run(["transition", id, "done", "--revision", String(rev), "--actor", "user", "--confirm", "--reason", "验收通过"]);
    assert.equal(done.state, "done");
    rev = done.revision;

    // 5. 反馈闭环 + GitHub 预览与显式发布
    const fb = await adapter.run(["feedback", "add", id, "--body", "后续新范围建议", "--suggest", "new-scope", "--revision", String(rev), "--actor", "agent"]);
    rev = fb.requirement.revision;
    const confirmedFb = await adapter.run(["feedback", "confirm", id, fb.feedback.id, "--classification", "new-scope", "--title", `${hostId} 关联需求`, "--revision", String(rev), "--actor", "user", "--confirm"]);
    assert.equal(confirmedFb.createdRequirement.state, "inbox");
    rev = confirmedFb.requirement.revision;

    const preview = await adapter.run(["publish", id, "--preview"]);
    assert.equal(preview.action, "create");
    const published = await adapter.run(["publish", id, "--revision", String(rev), "--actor", "user", "--confirm"]);
    assert.equal(published.requirement.remote.number, 100);
  });
}
