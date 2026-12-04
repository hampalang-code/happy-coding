# happy-code：Implement 的启动方式、执行者与 subagent 审查

## 概要

happy-code 的 Implement 阶段现在只有一个样子：任务清单一经批准就立刻开工，写代码、审查、收敛检查全都由主 agent 一个人做。这次改动让用户在批准任务清单之前先选两件事——**执行者**（主 agent 还是 subagent）和**启动方式**（批准后自动开始，还是等用户手动点「开始实现」）——并且把 Review 和 Converge 的检查交给独立的 subagent。执行者是 subagent 时，主 agent 只负责**编排**：每个任务派一个 subagent，互不依赖的任务并行（最多 3 个），各自在独立的 git worktree 里按 TDD 完成，再由主 agent逐个合并成一个提交落回当前分支；失败、超时或合并冲突的任务回到待办，这一批结束后由主 agent 串行重做。审查 subagent 只出报告，主 agent 对每条发现逐条核实并附上意见，但一条都不删。手动模式下，每一次进入 Implement（包括审查要改和收敛缺口追加的任务之后）都要用户点「开始实现」；做不到隔离派发的环境自动降级，并在页面上标明哪里的把关变弱了。交互原型见 [happy-code-implement-start-and-executor-visual.html](happy-code-implement-start-and-executor-visual.html)。

> **以规格为准**：本文是访谈时的设计记录。发布规格（GitHub Issue #15）时做了两处修正，实现以规格为准：
>
> 1. `implement` 与 `defaults` **完全由服务端从页面事件推导**，Agent 不能写。下文「落地设计」里“由主 agent 在收到批准时写入”的说法已作废；这样手动启动的门禁无法被 Agent 绕过。
> 2. worktree、合并、收尾这些会动用户仓库的动作，由 `server.mjs` 的子命令（`dispatch`、`land`、`fail`）执行，而不是下文写的由主 agent 直接运行 git 命令。

## 术语

- **启动方式**：一条需求的 Implement 是批准后自动开始，还是等用户点「开始实现」。避免说：触发方式、运行模式。
- **执行者**：实际动手做某个任务的一方：主 agent，或 subagent。避免说：作者、worker。
- **编排**：执行者是 subagent 时主 agent 的工作：写 brief、派发、核对测试、更新状态。避免说：调度。
- **审查 subagent**：Review 阶段独立检查代码的 subagent，只出报告，不改代码。避免说：审查员。

## 为什么

用户的要求（原话）：

> implement流程支持手动启动和自动，支持 主 agent 和 subagent 实现，review 流程是用 subagent进行审查。

现状与之相差三点：Implement 没有手动启动的余地，批准即开工；只有主 agent 会写代码；审查代码的和写代码的是同一个上下文。

## 锁定的决定

### 并行的 subagent 在哪里改代码（Q4）

**决定：B — 每个并行的 subagent 一个独立 git worktree。** subagent 在自己的分支上做完，主 agent 逐个合并回当前分支。合并有冲突就不合并：那个任务回到待办，这一批结束后串行重做。主 agent 不亲手解冲突。主 agent 自己动手的任务不和 subagent 同时进行，等这一批结束再做。

| 选项 | 用户体验 | 技术正确性 | 风险 | 成本 |
| --- | --- | --- | --- | --- |
| A 同一个工作区：就绪的任务一起派发，靠任务划分避开冲突 | good | poor | poor | good |
| **B 每个并行的 subagent 一个独立 git worktree（决定）** | good | good | good | mixed |
| C 同一个工作区，但只并行改动范围不重叠的任务 | good | mixed | mixed | good |

决定最弱的一维是成本：每个 worktree 都要能跑测试（装依赖或链接 `node_modules`），合并后还要重跑全量测试。

落选的原因：

- **A**：并行最大的风险不是慢，而是两个 subagent 悄悄改坏彼此的代码。同一个工作区里没有分支，事后分不清谁改了什么。风险上是 poor：可能改坏，而且不容易找回。
- **C**：靠主 agent 事先判断改动范围，判断错了和 A 一样糟，只是概率低一些。省下了 worktree 的开销，但没有把冲突从“悄悄覆盖”变成“显式暴露”。

### subagent 的改动怎么并回当前分支（Q7）

**决定：A — 每个任务合并成一个提交，直接落在当前分支上，提交信息写任务编号和标题。** 只提交，不推送。这是 happy-code 第一次替用户提交；用户在本问中明确同意。

| 选项 | 用户体验 | 技术正确性 | 风险 | 成本 |
| --- | --- | --- | --- | --- |
| **A 每个任务合并成一个提交，落在当前分支上（决定）** | good | good | mixed | good |
| B 当前分支不动，所有合并进一条临时集成分支 | mixed | good | good | mixed |
| C 合并后不提交，改动留在工作区 | mixed | poor | mixed | poor |

决定最弱的一维是风险（mixed）：Agent 会在用户的分支上留下提交。可以 reset 找回，而且只提交、不推送。

落选的原因：

- **B**：用户的当前分支一步不动，最安全；但 Implement 结束时代码不在用户的工作区里，用户还要自己并一次，主 agent 还得再为集成分支开一个 worktree。
- **C**：后面的 worktree 要从“包含前面任务成果”的代码开分支。兄弟任务没提交的改动，新 worktree 拿不到，主 agent 得手工搬，技术正确性上是 poor。

## 常规选择

- **执行者按什么粒度选（Q1 → A）**：按任务指派。每个任务可以选主 agent 或 subagent，不选就跟随这条需求的默认执行者。按任务指派完全包含“按需求统一”：一个任务都不单独选，就是整条需求一种执行者。
- **启动方式和执行者在页面上哪里选（Q2 → A）**：Task 面板里，批准按钮上方一行两个选项——「执行者」和「批准后」（自动开始 / 等我手动开始）；批准事件带上这两个选择。保住了之前定下的“每个阶段只有一个主按钮”。
- **subagent 怎么派发（Q3 → B）**：每个任务一个 subagent，互不依赖的任务并行派发。状态只由主 agent 写，subagent 不碰 `state.json`。每个任务做完会记下是谁做的，页面上用徽章标出。这改变了上一轮定下的“Implement 串行、不并行”：主 agent 自己执行时仍然串行，并行只发生在 subagent 之间。
- **手动模式下，循环回到 Implement 时还要不要再点开始（Q5 → A）**：每次进入 Implement 都要用户点「开始实现」，包括审查「要改」和收敛缺口追加的任务。手动模式的含义是“任何代码改动都从用户的一次点击开始”。
- **Converge 检查交给谁（Q6 → A）**：也交给 subagent。主 agent 把上一轮的缺口和循环轮数写进 brief，自己只负责循环和记录。
- **最多同时跑几个 subagent（Q8 → B）**：最多 3 个。就绪的任务（依赖都已完成）先到先派，一个结束并合并后再派下一个。所在环境对同时运行的 subagent 另有限制时，以环境为准。
- **worktree 的运行环境怎么准备（Q9 → A）**：Plan 里新增一小节「worktree 启动」，写明让一个新 worktree 能跑测试的命令；主 agent 派发前对每个 worktree 执行一遍。这一节随 Plan 一起由用户批准。
- **subagent 失败、超时或合并冲突后由谁重做（Q10 → A）**：统一一条规则——失败、超时或合并冲突的任务都回到待办，这一批结束后由主 agent 自己串行重做。用户工作区里未提交的改动挡住合并时不算冲突：Agent 不 stash、不替用户提交，会停下来告诉用户。
- **做不到隔离派发时怎么办（Q11 → A）**：能做什么就做什么，并在页面上标明。所在环境没有派发 subagent 的工具（比如 Agent 自己就是 subagent）：主 agent 自己做，审查变成自审。项目不是 git 仓库：串行、不开 worktree。
- **审查 subagent 的发现要不要先经主 agent 过滤（Q12 → B）**：主 agent 先逐条核实并附上意见，但一条都不删。
- **新需求的默认执行者（Q13 → C）**：记住用户上一次的选择，下一条需求沿用。启动方式的默认值保持现状：自动开始。

## 落地设计

以上决定推出下面的具体设计。实现时以此为规格。

### 数据

每条需求新增一个 `implement` 对象，由主 agent 在收到批准时写入：

```json
"implement": {
  "executor": "main",        // 默认执行者："main" | "subagent"
  "start": "manual",         // 启动方式："auto" | "manual"
  "started": false,          // 手动模式下，这一轮 Implement 是否已被「开始实现」启动；自动模式恒为 true
  "base": "<sha>"            // 这一轮 Implement 开始时的 HEAD，审查 subagent 的 diff 范围从这里算起
}
```

任务新增四个可缺省的字段，随 `tasks` 按 id 合并：

```json
{
  "id": "T-003", "title": "…", "status": "doing", "seam": "…", "dependsOn": ["T-001"],
  "assignee": "subagent",    // 不写 = 跟随 implement.executor
  "by": "subagent",          // 谁做完的
  "redo": true,              // subagent 失败或合并冲突后，由主 agent 重做过
  "isolated": false          // false = 这一步没有 worktree 隔离（降级）
}
```

顶层新增 `defaults`，记住上一次的执行者：

```json
"defaults": { "executor": "main" }   // "main" | "subagent"
```

审查报告和收敛报告新增 `reviewer`；每条发现和缺口可以带主 agent 的核实意见：

```json
{
  "reviewer": "subagent",             // "subagent" | "main"（main = 自审，降级）
  "summary": "…",
  "findings": [
    {
      "severity": "high", "title": "…", "detail": "…", "taskIds": ["T-002"],
      "agentNote": { "stance": "agree", "text": "…" }   // stance："agree" | "disputed"
    }
  ]
}
```

### 事件

| `kind` | 变化 |
| --- | --- |
| `stage.approve`（stage `tasks`） | 新增 `executor` 与 `start`，取自批准按钮上方的两个选项 |
| `stage.send`（stage `tasks`） | 同样带上 `executor` 与 `start`；任务行里的执行者随 `tasks` 的 `assignee` 字段一起同步 |
| `implement.start`（新增） | 用户点了「开始实现」：`{ id, stage: "implement", executor? }`。`executor` 存在时覆盖这条需求的默认执行者 |

### 页面

**5. Task**

- 每个任务行的信息行多一个下拉「执行者」：跟随默认（subagent）/ 主 agent / subagent，写入 `assignee`。
- 底部操作区、批准按钮上方多一行：`执行者 [ ▾ ]`（旁边一句“执行者沿用你上一次的选择”）和 `批准后 [自动开始 ▾ / 等我手动开始 ▾]`。
- 新需求一开始：执行者显示 `defaults.executor`（没有就是主 agent），批准后显示自动开始。

**6. Implement**

- 顶栏显示：`执行者：subagent（并行，最多 3 个）· 启动方式：手动`，进行中再显示 `并行 2 / 3`。
- **等待开始**：`stage === "implement"`、`start === "manual"` 且 `started === false` 时，面板顶部是一条醒目的横幅「等你开始」加主按钮「开始实现」。横幅里可以再改一次默认执行者，随 `implement.start` 一起发出。等待期间任务清单仍可在 5. Task 里调整。
- **进行中**：多个任务可以同时是“进行中”，每行标出谁在做——`subagent · 实现中（独立 worktree）`、`主 agent · 实现中`；做完的标 `由 subagent 完成` / `由主 agent 完成`；重做的标 `subagent 失败，主 agent 重做`。
- **降级标注**：`未隔离（不是 git 仓库）`、`自审（没有 subagent 工具）`。

**7. Review 与 8. Converge**

- 报告头显示 `审查者：subagent`；降级时显示 `审查者：主 agent（自审）`。
- 每条发现下面是主 agent 的核实意见：`主 agent 意见：同意 — …` 或 `主 agent 意见：认为是误报 — 理由`。勾选框和两个决定按钮不变。

### 服务端约束

都写在 `server.mjs` 里，Agent 绕不过去：

- `implement.executor`、`implement.start`、`assignee`、`defaults.executor` 取值不在枚举内，`patch` 被拒绝。
- **手动启动门禁**：`start === "manual"` 且 `started === false` 时，任何把这条需求的任务置为 `doing` 的 `patch` 被拒绝。把 `stage` 设为 `implement` 不受限制——那正是让页面显示“等你开始”的动作。
- 从别的阶段进入 `implement`（审查要改、收敛缺口）时，若 `start === "manual"`，服务端自动把 `started` 置为 `false`，不需要 Agent 记得。
- 审阅清单门禁不变：进入 Implement 之前仍不能有未确认项。

### Agent 规程

写进 `SKILL.md`。

**批准之后。** 收到 `stage.approve`（stage `tasks`）时读取 `executor` 与 `start`，写入 `implement: { executor, start, started: start === "auto" }`，同时更新 `defaults.executor`。核对审阅清单门禁，然后设 `stage: "implement"`。`start` 是 `auto` 就开始；是 `manual` 就设 `agent.status: "waiting"`，在对话里说一句“等你点开始实现”，然后 `wait`。

**手动开始。** `implement.start` 到达后，写入 `started: true`（事件带 `executor` 时一并更新 `implement.executor` 和 `defaults.executor`），记录 `implement.base` 为当前 HEAD，开始编排。

**开始一轮。** 记下 `implement.base`。就绪任务是依赖都已完成、自己还没完成的任务，按清单顺序取。每个任务的执行者是它自己的 `assignee`，没有就跟随 `implement.executor`。

**派发一个 subagent 任务。**

1. `git status` 看一眼。项目不是 git 仓库：降级为串行、不开 worktree，任务记 `isolated: false`。所在环境没有派发 subagent 的工具：这个任务交给主 agent 自己做。
2. `git worktree add .happy-code/worktrees/<任务编号> -b happy-code/<需求编号>/<任务编号> HEAD`（目录在 `.happy-code/` 下，已被项目的 `.gitignore` 忽略），然后执行 Plan 里「worktree 启动」一节的命令。worktree 跑不起测试，按派发失败处理。
3. `patch` 这个任务 `status: "doing"`、`by: "subagent"`。
4. 启动一个 subagent，brief 里写明：worktree 的路径；任务（编号、标题、测试缝、说明、它依赖的任务做出了什么）；去哪里读 Spec 与 Plan（`node $SKILL/server.mjs show <需求编号>`）；TDD 规则在 `SKILL.md` 的哪一节；约束——只在 worktree 里改、绿了就在自己的分支上提交、不碰 `state.json`、不推送、不动其它目录；回复的格式——测试命令与结果、提交的 sha、改动的文件、没做完的事。
5. 最多同时 3 个。一个结束并合并后，再派下一个就绪的任务。

**收尾一个 subagent。**

1. 在 worktree 里跑该任务的测试。没过、subagent 报错或超时、什么都没提交：按失败处理。
2. 合并成一个提交到当前分支，提交信息是 `<任务编号>: <标题>`。
3. 合并有冲突：`git merge --abort`。任务回到 `todo`，记 `redo: true`。
4. 合并被用户工作区里未提交的改动挡住：不算冲突。不 stash、不替用户提交，停下来告诉用户，`wait`。
5. 合并成功：在主工作区再跑一次该任务的测试，`patch` `tdd: "green"`、`status: "done"`，然后 `git worktree remove` 并删掉分支。

**主 agent 自己的任务和重做。** 这一批 subagent 全部收尾之后，主 agent 再逐个做执行者是 `main` 的任务，以及所有 `redo` 的任务。做法和现在的 TDD 循环一样：一次一个、先红后绿、不提交。它们永远不和 subagent 同时改代码。

**全量测试。** 全部任务绿了之后跑全量 suite，`patch` `suite`，然后进入 Review。

**Review。** 启动一个只读的审查 subagent。brief 里写明：去哪里读 Spec、Plan 和任务清单；改动范围是 `git diff <implement.base>..HEAD`，再加上主工作区里未提交的改动（主 agent 自己做的任务不提交）；可以跑测试，但不要改任何文件；返回一份 JSON 发现清单，每条有 `severity`、`title`、`detail`、`taskIds`。主 agent 对每条发现逐条核实（读代码，必要时复现），写下 `agentNote`，**一条都不删**。`patch` `reviews`（带 `reviewer: "subagent"`）和 `stage: "review"`，`wait`。之后的 `review.decide` 处理不变。

**Converge。** 同样的做法：一个只读的 subagent 对照 Spec、Plan 和任务清单检查代码库，返回缺口清单；上一轮的缺口和循环轮数写进 brief；主 agent 给每条缺口写 `agentNote`，一条都不删；`patch` `convergeReports`（带 `reviewer`）。循环上限（3 轮）和 `loopApproval` 不变。

**降级。** 没有 subagent 工具：主 agent 自己实现、自己审查，任务记 `by: "main"`，报告记 `reviewer: "main"`。不是 git 仓库：subagent 串行执行、不开 worktree，任务记 `isolated: false`。两种情况都在对话里说清楚。

**手动模式下的循环。** 审查「要改」或收敛缺口追加任务并回到 Implement 时，服务端已经把 `started` 置回 `false`。照常核对清单门禁、设 `stage: "implement"`，然后 `wait`，等用户再点一次「开始实现」。

## 已验证的事实

这些是读代码确认的，不是问出来的：

- 现在的 happy-code 里，Implement 在主 agent 收到 `stage.approve`（stage `tasks`）并通过审阅清单门禁后立即开始，没有“等用户开始”的状态。
- 状态只由主 agent 通过 `patch` 写入；页面的事件进 `events.jsonl`。`tasks` 按 id 合并，`done` 需要测试通过或写明原因的「不适用」。
- happy-code 目前不执行任何 git 写操作：不提交、不建分支、不开 worktree。这次的提交只发生在“执行者是 subagent”的路径上；主 agent 自己执行时照旧不提交。
- 页面每秒轮询状态，阶段变化时自动切到对应标签；输入框聚焦时跳过重绘。
- 项目的 `.gitignore` 已经忽略 `.happy-code/` 和 `test-results/`。
- Plan 的现有小节是：技术栈、架构、数据模型、API、组件树、测试缝。「worktree 启动」是新增的第七小节。

## 风险

- **账单**：每个 subagent 都要重新读一遍仓库，并行时 token 峰值更高。上限 3 个管住了峰值，但 subagent 路径仍然比主 agent 自己做更贵。
- **合并排队与重做**：后面的 worktree 从不断前进的当前分支开叉，越往后越容易冲突。冲突的任务要主 agent 重做一遍，等于花两份钱。
- **在用户的分支上自动提交**：只提交、不推送，提交信息带任务编号，容易识别和 reset。但这是行为上的变化，用户需要在 Plan 阶段就意识到“选了 subagent 就会有提交”。
- **核实意见带偏向**：主 agent 的“认为是误报”可能让用户顺手取消勾选一条真问题。一条都不删保住了透明，但偏向仍在。
- **记住的默认执行者**：上一次为大需求选了 subagent，下一个只有两个任务的需求也会沿用，直到用户在批准前改掉。选项就在批准按钮上方，看得见。
- **worktree 环境**：「worktree 启动」命令写错或项目依赖复杂时，worktree 跑不起测试，按派发失败处理，任务落到主 agent 重做。
- **手动模式的点击次数**：一轮收敛循环里最多多点三四次。页面的「等你开始」横幅要足够醒目，否则会被当成卡住。
- **后台 subagent 的可用性因环境而异**：本次访谈里，后台绘图 subagent 一次卡死、一次用了约 24 分钟才完成。实现和审查 subagent 也可能遇到同样的事，失败与超时的规则（Q10）因此很重要。

## 搁置的问题

没有。13 个问题全部回答，没有被搁置的。

## 未收敛的讨论

没有。访谈里没有展开讨论串。
