# Happy Coding

一个自包含的 coding agent skill：Agent 和你在本地 HTML 页面里协作，把一个想法从 Grilling 访谈一路推进到五维度代码审查并完成交付。零安装、零后台依赖，页面服务与数据都跟着项目走。

## 七个阶段

每条需求依次走过七个阶段，页面上每个阶段一个标签。你负责拍板、审阅、编辑和批准，Agent 负责深度提问、写文档、拆任务、TDD 实现和五维度审查。

| 标签 | 阶段 | 内容 | 谁推进 |
| --- | --- | --- | --- |
| 0. Grilling | `grill` | 按设计树分轮推进（复刻 `grilling`）：每轮问清当前 frontier 的全部独立问题，查事实由 Agent 自己完成 | 你点「确认共识，生成 PRD」 |
| 1. PRD | `prd` | 给人看的详细需求文档：背景痛点、用户场景、量化指标、详细功能与异常流程、业务规则、非功能需求、范围与假设 | 你批准 |
| 2. Design | `design` | 先基于 PRD 做 Design 访谈（同一套 grilling 卡片，问的是技术设计背后的工程决定），你确认共识后才生成技术设计：技术栈、架构、结构、数据模型、API、组件树、测试缝（及可选 `worktree 启动`） | 你点「确认共识，生成 Design」，再批准文档 |
| 3. Spec | `spec` | 复刻 `to-spec`：综合前序决策，输出 Problem Statement、Solution、User Stories、Implementation/Testing Decisions、Out of Scope | 你批准 |
| 4. Plan | `plan` | 复刻 `planning-and-task-breakdown`：上半区是概览、阶段检查点与风险，下半区是纵向切分、可验证的任务清单（带验收标准、验证步骤、文件与 XS–L 规模） | 你批准 |
| 5. Build | `build` | 复刻 `tdd`：在 Design 批准的测试缝上红→绿逐片实现；主 agent 串行并逐任务本地提交，subagent 在独立 worktree 并行最多 3 个，或在当前分支上一次一个 | Agent，全部绿且全量测试通过后推进 |
| 6. Review | `review` | 复刻 [`code-reviewer`](https://github.com/addyosmani/agent-skills/blob/main/agents/code-reviewer.md)：一个只读 subagent 从正确性、可读性、架构、安全、性能五个维度审查，按 Critical / Important / Suggestion 分级并给出结论；主 agent 逐条核实并附意见，一条都不删 | 你决定：要改（回 Build），或「通过并完成」 |

## 快速开始

要求 Node.js 22 或更高版本。

1. **安装 skill**：把 `skills/happy-coding/` 整个目录复制或链接到 coding agent 的 skills 目录。三个文件必须放在一起：
   - `SKILL.md` — Agent 的操作规程
   - `server.mjs` — 项目级页面服务与命令行
   - `index.html` — 协作页面
2. **在项目里调用**：对 agent 说 `/happy-coding 我想开发一个……`，或直接说“用 happy-coding 开发……”。
3. **打开页面**：Agent 会运行 `node <skill 目录>/server.mjs ensure` 并给出地址，也可以自己运行：

   ```sh
   node skills/happy-coding/server.mjs ensure
   ```

   输出 `{ "url": "http://127.0.0.1:<port>", "pid": …, "started": … }`。服务只监听 loopback；再次运行会复用该项目的服务，`server.mjs` 更新后自动替换旧进程。

## 页面

顶栏 + 三栏布局：

- **顶栏：全局设置** — 项目级的「执行者」（`主 agent` / `subagent`）、「隔离方式」（`独立 worktree` / `当前分支`，subagent 在哪里做任务）与「实现启动」（`自动` / `手动`）以及主题切换；改动立刻生效并作用于后续任务/轮次。
- **左：需求列表** — 新建、重命名、删除。
- **中：七个阶段标签** — 当前阶段高亮，Agent 推进到新阶段时自动切过去。文档以 Markdown 渲染（含表格），可切换成编辑；Plan 面板下方直接编辑结构化任务清单。Design 标签页在文档生成前是访谈，生成后切回文档，访谈记录折叠在文档上方。
- **右：Agent 动态与对话** — Agent 的状态（空闲 / 工作中 / 等待你）和完整的往返记录。

## 命令

在项目根目录执行，数据默认写在 `<project>/.happy-coding/`。

| 命令 | 作用 |
| --- | --- |
| `ensure` | 启动或复用本项目的页面服务 |
| `serve` | 前台运行页面服务（`--port`，默认随机端口） |
| `patch` | 从 stdin 读 JSON 合并进状态；校验失败整条拒绝，不落盘 |
| `wait` | 阻塞到页面发来新事件，输出 `{ events, latest, handledThrough }`；超时抛 `WAIT_TIMEOUT` |
| `poll` | 非阻塞地取新事件 |
| `show <需求 id>` | 输出单条需求，含页面发来的对话与项目全局 `settings` |
| `dispatch <需求> <任务>` | 把 `subagent` 任务标记进行中：隔离方式为独立 worktree 时建分支与 worktree，为当前分支时什么都不建，只记下当时未提交的文件 |
| `land <需求> <任务> -- <测试命令>` | worktree 模式：跑通 worktree 与主工作区测试后 squash 合并、提交并清理。当前分支模式：只提交派发之后才未提交的文件。失败退出码 2，被用户的暂存或重叠改动挡住退出码 3 |
| `fail <需求> <任务>` | 清理失败任务的 worktree 与分支，当前分支模式下把任务留下的改动恢复原样；退回待办并标明重做 |

## 数据

- `.happy-coding/state.json` 归 Agent，只有 Agent 的 `patch` 会写入它。
- `.happy-coding/events.jsonl` 归页面，每个动作追加一行。
- `.happy-coding/server.json` 记录本项目的服务地址。

你在页面上做的编辑发出后立刻显示。Agent 处理这个事件之前，服务端读取状态时就已把文档修改和 Plan 任务清单的调整（增删任务、改标题、描述、验收标准、验证步骤、依赖、文件与规模）并进去，随 Agent 的下一次写入落盘，所以 Agent 再忙，轮询也不会把它们还原。过不了服务端门禁的编辑不并进去，留给 Agent 回答；已有任务的状态和测试结果不会被页面的快照改写。

建议把 `.happy-coding/` 加入项目的 `.gitignore`。

## 服务端把关的规则

这些规则写在 `server.mjs` 里，Agent 绕不过去：

- 任务只有在测试通过（`tdd: "green"`），或写明原因的「不适用」后才能标记完成。
- 任务的依赖必须存在且不成环；任务规模只允许 `XS`、`S`、`M`、`L`，更大的任务（如 `XL`）会被拒绝并要求继续拆小。
- Grilling 问题的依赖（`deps`）必须指向本需求已存在的问题；Design 访谈的问题带 `scope: "design"`，别的取值整条拒绝。
- 一条需求第一次写 Design 之前，必须先有你在 Design 访谈里点的那一次确认（页面的 `grill.finish`，`stage: "design"`）；没有它，写 Design 的 patch 整条拒绝。文档生成后的改写，以及新建时就自带 Design 的需求，不受这道门禁约束。
- 全局设置只能由你在顶栏选：`settings`（`executor`、`isolation` 与 `start`）以及需求的 `build`（`started`、`enteredAfter`）都由服务端从事件推导，Agent 的 patch 写不了。
- 启动方式为「手动」时，进入 Build 后在你点「开始实现」（或把顶栏切回「自动」）之前，任务不会离开待办；运行中切到「手动」不打断当前轮，下次重新进入 Build（如审查返工）时再等你点一次。
- subagent 派发与收尾走服务端命令：在独立 worktree 里隔离开发，收尾前在 worktree 和主工作区各跑一次测试，失败或冲突自动清理并标明重做；你的暂存区或重叠的未提交改动会直接挡住收尾（退出码 3），绝不替你 stash 或提交，也永不推送。
- 隔离方式为「当前分支」时，subagent 在你的工作区里一次只做一个任务：有任务在做时 `dispatch` 一律拒绝。以派发时刻为界，之前就未提交的文件永远不会被提交（任务也改过的会在收尾输出里点名），失败时只把之后才未提交的改动恢复原样。暂存过的一律算你的：不提交，也不恢复。
- 审查报告只能追加，已提交的报告只接受你的决定。每份报告必须带结论（`verdict`：`APPROVE` 或 `REQUEST CHANGES`）与发现列表，每条发现标明分级（`critical` / `important` / `suggestion`）与维度（`correctness` / `readability` / `architecture` / `security` / `performance`），取值不对整条拒绝；有 `critical` 发现的报告不能是 `APPROVE`。报告标明审查者（`reviewer`：`subagent` 或缺省 `main`），主 agent 的核实意见（`agentNote`）只能是 `agree` 或 `disputed` 且必带理由。
- 旧版数据（`requirement` / `tasks` / `converge` 阶段、审阅清单、收敛报告、按任务 `assignee`、`implement` 阶段与字段、旧形状的审查报告）读取时在内存中自动迁移，下次写入落盘；阶段还叫 Implement 时页面发出的 `implement.start` 照旧算作开始。
- skill 还叫 happy-code 时留下的 `.happy-code/` 目录，会在改名后的第一条命令上整体搬到 `.happy-coding/`；用 `--dir` 另指目录时不动它，两个目录都在时以 `.happy-coding/` 为准。

## 开发

```sh
npm install
npx playwright install chromium
npm test
npm run typecheck
```

`npm test` 使用 Node 自带的测试运行器，每条用例只断言一件事。页面用例通过 Playwright 驱动真实 Chromium，派发与收尾的用例在真实的临时 git 仓库里跑；启动、等待与清理共用 `test/harness.mjs`。其中一条完整走完七个阶段。`HAPPY_CODING_BROWSER=<浏览器可执行文件>` 可以让页面用例跑在你实际使用的 Chromium 浏览器里。

## 目录

```
skills/happy-coding/   skill 本体：SKILL.md · server.mjs · index.html
test/                测试
```
