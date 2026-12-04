# Happy Code

一个自包含的 coding agent skill：Agent 和你在本地 HTML 页面里协作，把一个想法从访谈一路推进到代码收敛。零安装、零后台依赖，页面服务与数据都跟着项目走。

## 九个阶段

每条需求依次走过九个阶段，页面上每个阶段一个标签。你负责审阅、编辑和批准，Agent 负责写文档、拆任务、写代码和检查。

| 标签 | 阶段 | 内容 | 谁推进 |
| --- | --- | --- | --- |
| 0. 访谈 | `grill` | 多轮提问（同 grill-with-ui）：相互独立的问题每轮最多 3 个 | 你点「确认并生成 PRD」 |
| 1. PRD | `prd` | 给人看：背景、目标用户、要解决的问题、目标与成功指标、范围 | 你批准 |
| 2. 设计 | `design` | 给人看：信息架构、页面与流程、关键交互、视觉方向 | 你批准 |
| 3. Spec | `spec` | 要做成什么样：只写 what & why，不写技术栈 | 你批准 |
| 4. Plan | `plan` | 怎么实现：技术栈、架构、数据模型、API、组件树、测试缝 | 你批准 |
| 5. Task | `tasks` | 从 Plan 拆出的任务，带依赖、按可执行顺序排列 | 你批准 |
| 6. Implement | `implement` | 按依赖顺序逐个任务做出来，每个任务先写测试 | Agent，受清单门禁约束 |
| 7. Review | `review` | 审查 subagent 对照 Spec 和 Plan 审查代码，只出报告；主 agent 逐条核实并附意见 | 你决定：要改，或通过 |
| 8. Converge | `converge` | 审查 subagent 对照 Spec、Plan、任务检查代码库；主 agent 逐条核实；有缺口就补任务回 Implement，直到报告 Converged | Agent 循环，你最终确认 |

PRD、设计、Spec、Plan 和任务清单各自带一份 3–6 条的审阅清单。批准时有未勾选项只是提醒；进入 Implement 前，每一项都必须由你勾选或回答，否则服务端会拒绝。

## 快速开始

要求 Node.js 22 或更高版本。

1. **安装 skill**：把 `skills/happy-code/` 整个目录复制或链接到 coding agent 的 skills 目录。三个文件必须放在一起：
   - `SKILL.md` — Agent 的操作规程
   - `server.mjs` — 项目级页面服务与命令行
   - `index.html` — 协作页面
2. **在项目里调用**：对 agent 说 `/happy-code 我想开发一个……`，或直接说“用 happy-code 开发……”。
3. **打开页面**：Agent 会运行 `node <skill 目录>/server.mjs ensure` 并给出地址，也可以自己运行：

   ```sh
   node skills/happy-code/server.mjs ensure
   ```

   输出 `{ "url": "http://127.0.0.1:<port>", "pid": …, "started": … }`。服务只监听 loopback；再次运行会复用该项目的服务，`server.mjs` 更新后自动替换旧进程。

## 页面

三栏布局：

- **左：需求列表** — 新建、重命名、删除。
- **中：九个阶段标签** — 当前阶段高亮，Agent 推进到新阶段时自动切过去。文档以 Markdown 渲染（含表格），可切换成编辑。
- **右：Agent 动态与对话** — Agent 的状态（空闲 / 工作中 / 等待你）和完整的往返记录。

## 命令

在项目根目录执行，数据默认写在 `<project>/.happy-code/`。

| 命令 | 作用 |
| --- | --- |
| `ensure` | 启动或复用本项目的页面服务 |
| `serve` | 前台运行页面服务（`--port`，默认随机端口） |
| `patch` | 从 stdin 读 JSON 合并进状态；校验失败整条拒绝，不落盘 |
| `wait` | 阻塞到页面发来新事件，输出 `{ events, latest, handledThrough }`；超时抛 `WAIT_TIMEOUT` |
| `poll` | 非阻塞地取新事件 |
| `show <需求 id>` | 输出单条需求，含页面发来的对话 |
| `dispatch <需求> <任务>` | 为 `subagent` 任务建独立分支与 worktree，并标记进行中 |
| `land <需求> <任务> -- <测试命令>` | 跑通 worktree 与主工作区测试后 squash 合并、提交并清理；失败退出码 2，被用户改动挡住退出码 3 |
| `fail <需求> <任务>` | 清理失败任务的 worktree 与分支，退回待办并标明重做 |

## 数据

- `.happy-code/state.json` 归 Agent，只有 Agent 的 `patch` 会写入它。
- `.happy-code/events.jsonl` 归页面，每个动作追加一行。
- `.happy-code/server.json` 记录本项目的服务地址。

你在页面上做的编辑发出后立刻显示。Agent 处理这个事件之前，服务端读取状态时就已把文档修改和任务清单的结构调整（增删任务、改标题和依赖）并进去，随 Agent 的下一次写入落盘，所以 Agent 再忙，轮询也不会把它们还原。过不了服务端门禁的编辑不并进去，留给 Agent 回答；已有任务的状态和测试结果不会被页面的快照改写。

建议把 `.happy-code/` 加入项目的 `.gitignore`。

## 服务端把关的规则

这些规则写在 `server.mjs` 里，Agent 绕不过去：

- 任务只有在测试通过（`tdd: "green"`），或写明原因的「不适用」后才能标记完成。
- 任务的依赖必须存在且不成环。
- 审阅清单只能由你勾选；进入 Implement 前不能有未确认项。
- 收敛循环最多自动运行 3 轮，之后要等你明确同意。
- 执行者只能由你选：`implement.executor` 与 `defaults.executor` 由服务端从你的批准和同步事件推导，Agent 的 patch 写不了；任务的 `assignee` 只能是主 agent 或 subagent。
- 启动方式只能由你选：`implement.start`、`started`、`enteredAfter` 同样由服务端推导。设为「等我手动开始」的需求，在你点「开始实现」之前任务不会离开待办；每次重新进入 Implement 都要再点一次。
- subagent 派发与收尾走服务端命令：在独立 worktree 里隔离开发，收尾前在 worktree 和主工作区各跑一次测试，失败或冲突自动清理并标明重做；你的暂存区或重叠的未提交改动会直接挡住收尾（退出码 3），绝不替你 stash 或提交，也永不推送。
- 审查报告和收敛报告只能追加，已提交的报告只接受你的决定。每份报告标明审查者（`reviewer`）：`subagent` 独立审查，缺省是主 agent 自审；主 agent 的核实意见（`agentNote`）只能是「同意」或「认为是误报」并且带理由，取值不对的 patch 整条拒绝。至于「每条发现都附意见、一条都不删」，是 Agent 的规程（写在 SKILL.md 里），服务端不强制；页面上每条发现都带着它的意见列出来，方便你核对。
- 旧版数据（`requirement` 字段与阶段）读取时自动迁移为 PRD。

## 开发

```sh
npm install
npx playwright install chromium
npm test
npm run typecheck
```

`npm test` 使用 Node 自带的测试运行器，每条用例只断言一件事。页面用例通过 Playwright 驱动真实 Chromium，派发与收尾的用例在真实的临时 git 仓库里跑；启动、等待与清理共用 `test/harness.mjs`。其中一条走完九个阶段。

## 目录

```
skills/happy-code/   skill 本体：SKILL.md · server.mjs · index.html
test/                测试
```
