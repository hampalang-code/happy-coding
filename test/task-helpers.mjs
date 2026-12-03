import { api } from "./helpers.mjs";

export const readyFields = {
  acceptanceCriteria: ["所有任务与证据可追踪"],
  nonGoals: ["不进入 review 或 done"],
  taskDrafts: ["实现数据关联", "验证失败路径"],
  dependencies: ["本地 Git 仓库"],
  risks: ["任务完成被误当成需求完成"],
};

export async function createReadyRequirement(url, title = "执行任务") {
  const created = await api(url, "/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title, problem: "已批准的问题需要拆成可执行任务。" }),
  });
  const id = created.body.requirement.id;
  await api(url, `/api/requirements/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ ...readyFields, expectedRevision: 1 }),
  });
  let revision = 2;
  for (const to of ["triaged", "clarified", "planned"]) {
    await api(url, `/api/requirements/${id}/transitions`, {
      method: "POST",
      body: JSON.stringify({ to, expectedRevision: revision++, actor: "agent", reason: "进入执行准备" }),
    });
  }
  await api(url, `/api/requirements/${id}/transitions`, {
    method: "POST",
    body: JSON.stringify({ to: "ready", expectedRevision: revision, actor: "user", confirmed: true, reason: "用户批准执行" }),
  });
  return { id, revision: revision + 1 };
}

export async function createInProgressRequirement(url) {
  const { id, revision } = await createReadyRequirement(url);
  await api(url, `/api/requirements/${id}/tasks/materialize`, {
    method: "POST",
    body: JSON.stringify({ expectedRevision: revision, actor: "agent", assignee: "agent" }),
  });
  await api(url, `/api/requirements/${id}/transitions`, {
    method: "POST",
    body: JSON.stringify({ to: "assigned", expectedRevision: revision + 1, actor: "agent" }),
  });
  await api(url, `/api/requirements/${id}/tasks/T-001`, {
    method: "PATCH",
    body: JSON.stringify({ state: "doing", expectedRevision: revision + 2, actor: "agent" }),
  });
  await api(url, `/api/requirements/${id}/transitions`, {
    method: "POST",
    body: JSON.stringify({ to: "in-progress", expectedRevision: revision + 3, actor: "agent" }),
  });
  return { id, revision: revision + 4 };
}

export async function createReviewRequirement(url, criteria = ["AC-001"]) {
  const { id, revision } = await createInProgressRequirement(url);
  await api(url, `/api/requirements/${id}/tasks/T-001`, {
    method: "PATCH",
    body: JSON.stringify({ state: "done", expectedRevision: revision, actor: "agent" }),
  });
  await api(url, `/api/requirements/${id}/evidence/manual`, {
    method: "POST",
    body: JSON.stringify({ note: "实现已完成，进入评审", result: "pass", criteria, expectedRevision: revision + 1, actor: "user" }),
  });
  await api(url, `/api/requirements/${id}/transitions`, {
    method: "POST",
    body: JSON.stringify({ to: "review", expectedRevision: revision + 2, actor: "agent", reason: "证据已齐备" }),
  });
  return { id, revision: revision + 3 };
}

export async function createDoneRequirement(url) {
  let { id, revision } = await createReviewRequirement(url);
  const tested = await api(url, `/api/requirements/${id}/tests`, {
    method: "POST",
    body: JSON.stringify({
      command: process.execPath,
      args: ["--eval", "console.log('ok')"],
      criteria: ["AC-001"],
      expectedRevision: revision,
      actor: "agent",
    }),
  });
  revision = tested.body.requirement.revision;
  const doneTask = await api(url, `/api/requirements/${id}/tasks/T-002`, {
    method: "PATCH",
    body: JSON.stringify({ state: "done", expectedRevision: revision, actor: "agent" }),
  });
  revision = doneTask.body.requirement.revision;
  const verifying = await api(url, `/api/requirements/${id}/transitions`, {
    method: "POST",
    body: JSON.stringify({ to: "verifying", expectedRevision: revision, actor: "agent" }),
  });
  revision = verifying.body.requirement.revision;
  const done = await api(url, `/api/requirements/${id}/transitions`, {
    method: "POST",
    body: JSON.stringify({ to: "done", expectedRevision: revision, actor: "user", confirmed: true, reason: "验收全部通过" }),
  });
  return { id, revision: done.body.requirement.revision };
}

