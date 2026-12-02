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
