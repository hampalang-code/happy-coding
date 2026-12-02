# Vibe Coding 需求管理与追踪工具设计

本工具是一个面向单人开发者的本地优先需求管理系统：以便携的 Agent Skill 和 Node.js CLI/service 为 Agent 工作流入口，以同步的 HTML 三栏工作台进行可视化管理。需求采用固定十态工作流，低风险迁移由 Agent 自动处理，`ready` 与 `done` 由用户确认。Markdown + YAML 是唯一事实源，JSONL 保存历史，索引始终可重建；系统把需求、任务、Git 提交、PR、测试、Agent 会话摘要与反馈串成交付证据链，并通过显式、可预览的 `publish` / `sync` 操作连接 GitHub。

## Terms

| Term | Definition | Avoid |
| --- | --- | --- |
| 需求 | 一个可独立澄清、拆解、实现、验证并收集反馈的用户目标。 | 任务、Issue |
| 交付证据链 | 从需求到任务、代码变更、验证结果和后续反馈的可追溯关联。 | 完整 Agent 审计 |
| 共享本地核心 | Skill 与 HTML 共同调用、独占数据写入路径的本地领域服务。 | 双数据库同步 |
| 事实源 | 发生冲突时最终可信、并可据此重建其他视图的数据。 | 副本、缓存 |
| 完整工作流 | 固定的十个主状态，加上 `blocked`、`reopened` 标记和 `archived` 终态。 | 任意自定义状态机 |
| 关键门 | `ready` 与 `done` 两个必须由用户明确确认的状态迁移。 | 全自动批准 |
| 反馈 | 附加到需求的分类记录，可触发原需求重开、创建关联需求或仅保留讨论。 | 一律重开、一律新建 |
| Agent 会话摘要 | 目标、操作、结果和未决事项的结构化摘要，不包含完整提示词或工具输出。 | 完整 Agent 审计 |
| 跟进信号 | 由本地规则识别的 `stale`、`blocked`、缺证据和待关键门确认事项。 | 后台自主 Agent |
| 任务 | 需求下的轻量执行单元，采用 `todo`、`doing`、`blocked`、`done` 四态并可独立关联证据。 | 子需求、十态子工作流 |

## Why

用户原话：“我想开发一个在 vibe coding 中能对需求管理、跟进、追踪、反馈的工具，最好是 skill 形式，然后有一个 html 界面同步管理。”

需要解决的问题不是单纯记录待办，而是在自然语言驱动、Agent 高频修改代码的工作方式下，持续回答四个问题：需求现在处于什么阶段、Agent 接下来该做什么、实际交付由哪些代码和验证结果支撑、收到反馈后应重开原需求还是建立新范围。Skill 与 HTML 必须共享同一写入路径，不能形成两份会逐渐分叉的数据。

## Locked decisions

### Q1 — 首版主要服务谁

**决策：A — 单人开发者，一个人在一个项目中使用一个或多个 coding agent，本地运行。**

| Option | ux | correct | risk | cost |
| --- | --- | --- | --- | --- |
| **A — 单人开发者，本地运行** | **good** | **good** | **good** | **good** |
| B — 2–10 人小团队，共享需求并跨设备访问 | mixed | mixed | mixed | poor |
| C — 首版同时支持单人和团队、离线和在线协作 | poor | poor | poor | poor |

未选方案：B 会过早引入账号、权限、跨设备服务端与并发修改；C 同时承担本地和在线两套协作语义，使状态一致性、部署和测试范围显著扩大。A 在四个评分轴上均最优；未来增加团队能力时，必须显式升级数据所有权与冲突策略，而不是把单人本地行为默认为多人安全。

### Q2 — 追踪粒度

**决策：B — 建立“需求 → 任务 → 代码提交/PR → 测试或人工验证 → 反馈”的交付证据链。**

| Option | ux | correct | risk | cost |
| --- | --- | --- | --- | --- |
| A — 只记录状态、负责人、评论和时间线 | good | mixed | good | good |
| **B — 交付证据链，可回到代码和验证证据** | **good** | **good** | **mixed** | **mixed** |
| C — 另记录完整提示词、工具调用、token、耗时和模型输出 | mixed | mixed | poor | poor |

未选方案：A 更轻量，却不能证明“为什么算完成”或“改动在哪里”；C 提供审计细节，但扩大敏感数据暴露、存储和运行成本。接受 B 的 `risk` 与 `cost` 弱点：外部链接可能失效，测试和 API 查询会增加延迟；以必要摘要、缓存和链接修复机制降低影响，不保存完整 Agent 原始会话。

### Q3 — Skill 与 HTML 的职责

**决策：A — 共享本地核心，Skill 是 Agent 工作流入口，HTML 是可编辑的可视化工作台，二者调用同一个本地服务。**

| Option | ux | correct | risk | cost |
| --- | --- | --- | --- | --- |
| **A — Skill 与 HTML 共用唯一本地写入路径** | **good** | **good** | **good** | **mixed** |
| B — 只有 Skill 可写，HTML 只读 | mixed | good | good | good |
| C — HTML/Web 应用为主，Skill 只是 API 适配器 | good | mixed | mixed | poor |

未选方案：B 的运行成本更低且写入简单，但不满足“HTML 界面同步管理”的双向操作目标；C 提供完整 Web 体验，却把本地 Agent 工作流降为附属入口，并增加后端与在线状态管理。A 接受一个轻量常驻进程的启动、健康检查与 IPC 延迟，换取单一事实源和自然语言/图形界面的对等操作能力。

### Q4 — 本地事实源

**决策：A — Markdown + YAML 为事实源，JSONL 保存事件历史，SQLite 或内存索引仅为可删除、可重建的查询加速层。**

| Option | ux | correct | risk | cost |
| --- | --- | --- | --- | --- |
| **A — Markdown/YAML + JSONL，索引可重建** | **good** | **good** | **mixed** | **good** |
| B — SQLite 唯一事实源，Markdown 仅导出 | mixed | good | good | good |
| C — Markdown 与 SQLite 均可编辑并双向同步 | good | poor | poor | mixed |

未选方案：B 的事务与查询更直接，且没有手工 Markdown 损坏风险，但削弱 Agent 直接阅读、搜索和 Git diff 审查的体验；C 看似兼顾两者，实际引入无法可靠自动解决的双写冲突。A 接受格式与合并风险，并要求 schema 校验、原子写入、文件锁/串行写入、备份和明确的修复命令；任何索引损坏都不得造成事实数据丢失。

### Q6 — 与 GitHub Issues 的关系

**决策：A — 本地需求是事实源，按需创建或更新 GitHub Issue，保存远程编号映射，冲突时以本地为准并显式报告漂移。**

| Option | ux | correct | risk | cost |
| --- | --- | --- | --- | --- |
| **A — 本地事实源，受控发布到 GitHub** | **good** | **mixed** | **mixed** | **mixed** |
| B — GitHub 事实源，本地离线缓存并双向同步 | mixed | good | mixed | mixed |
| C — 不同步 Issues，只关联 Git 提交、分支和 PR | mixed | good | good | good |

未选方案：B 让远程字段和本地十态工作流持续双向映射，离线修改与外部修改会产生复杂冲突；C 在一致性、风险和成本上更好，却放弃把需求发布到现有 GitHub 项目进行外部讨论的能力。A 只承诺本地到 GitHub 的受控单向更新，不宣称双向数据库一致；外部修改被标记为漂移，由用户决定是否覆盖或导入为反馈。

### Q7 — 状态机形态

**决策：A — 固定十态 `inbox → triaged → clarified → planned → ready → assigned → in-progress → review → verifying → done`，另设 `blocked`、`reopened` 标记和 `archived` 终态。**

| Option | ux | correct | risk | cost |
| --- | --- | --- | --- | --- |
| **A — 固定十态和统一语义** | **mixed** | **good** | **good** | **good** |
| B — 每项目配置状态、迁移条件和必填证据 | poor | mixed | mixed | mixed |
| C — 简洁五态/完整十态两套模板，只能整套切换 | good | mixed | mixed | good |

未选方案：B 提供最大灵活性，但使 Agent 契约、跨需求统计、HTML 渲染和迁移校验都依赖项目特定规则；C 更容易选择，却仍需处理模板切换和跨项目语义差异。A 的 `ux` 弱于 C，因为术语不能逐项目改变；用自定义标签和字段吸收项目差异，不改变核心状态含义。

### Q12 — Agent 环境与 Skill 形态

**决策：A — 独立 Node.js CLI/service，加分发用 `SKILL.md`；ZCode、Claude Code、Codex 通过薄适配器接入。**

| Option | ux | correct | risk | cost |
| --- | --- | --- | --- | --- |
| **A — 可移植核心、标准 Skill 入口和宿主薄适配器** | **good** | **good** | **good** | **good** |
| B — 只做 ZCode，依赖专有工具和会话行为 | good | mixed | mixed | good |
| C — 只做 Claude Code，依赖其 hooks 和插件机制 | good | mixed | mixed | good |

未选方案：B、C 对单一宿主的首版体验可能同样直接，但会把领域逻辑与宿主行为耦合，形成平台锁定，并在以后支持其他 Agent 时要求拆分或重写。A 无额外模型或在线服务成本；核心负责需求规则、存储、证据和 API，适配器只负责入口、事件映射和宿主差异化能力。

### Q18 — 哪些数据进入 Git

**决策：A — 需求正文、状态、任务、反馈和脱敏后的证据/Agent 摘要进入仓库内 `.requirements/`；缓存、原始日志和本地配置被 gitignore。**

| Option | ux | correct | risk | cost |
| --- | --- | --- | --- | --- |
| **A — 脱敏后的需求与证据随仓库版本化** | **good** | **good** | **mixed** | **good** |
| B — 整个需求数据库全部留在本机并 gitignore | good | mixed | good | good |
| C — 仅导出需求正文到 `docs/requirements/`，其余留在本机 | mixed | mixed | good | good |

未选方案：B 的泄露风险更低，但需求演进无法与代码一起审查，丢失仓库历史中的追踪能力；C 可分享叙述，却无法版本化实际状态、反馈和证据，导出物与本地事实容易脱节。A 接受提交敏感信息的风险，要求写入时脱敏、提供预览、原始日志默认忽略，并允许提交前运行敏感信息检查。

## Routine choices

- **Q5 — 完整生命周期：** 采用十余状态并由 Agent 自动流转，而非简单三态看板；具体状态由 Q7 固定，自动推进边界由 Q8 限制。
- **Q8 — 自动化边界：** Agent 可整理、拆解、关联证据并推进低风险中间状态；进入 `ready` 与 `done` 必须由用户明确确认。减少的是高风险自动写入，不是 Agent 的执行工作。
- **Q9 — HTML 信息架构：** 使用三栏工作台。左侧为需求队列和筛选，中间为需求详情与生命周期，右侧为证据链、Agent 活动和反馈；侧栏可折叠，并提供响应式断点。
- **Q10 — 反馈流转：** 缺陷或未满足的验收标准使原需求 `reopened`；新范围创建关联需求；普通讨论只追加反馈。Skill 可建议分类，但不能替用户暗中改变范围。
- **Q11 — 首版证据范围：** 全部支持四类证据：Git 分支/提交自动关联；本地测试命令、退出码、时间和日志路径；GitHub PR、审阅和 checks；Agent 会话摘要。人工备注与链接始终可用。测试和远程查询按需执行并缓存，不在每次打开页面时重跑。
- **Q13 — 会话摘要生成：** Skill 在关键节点和结束时让当前 Agent 按 schema 写入目标、操作、结果和未决事项，不读取完整宿主 transcript，也不启动额外模型。Agent 自述必须与工具实际验证结果区分。
- **Q14 — 主动跟进：** 本地规则识别 `stale`、`blocked`、缺证据和待关键门确认事项，在 HTML 和 Skill 的 `next` 命令中给出下一动作；不默认发送桌面通知，不定时启动模型，不自主修改状态。
- **Q15 — GitHub 同步时机：** 仅显式执行 `publish` 或 `sync`。更新前展示差异；发现外部修改时报告漂移，由用户决定是否覆盖。HTML 发布按钮与 Skill 命令调用同一流程，并显示待同步标记。
- **Q16 — ready 质量门：** 必须具备问题陈述、验收标准、非目标、已拆解任务、依赖与风险。Agent 从自然语言对话预填并校验完整性，用户编辑后确认 `ready`，不要求重型 PRD。
- **Q17 — 任务模型：** 任务采用 `todo`、`doing`、`blocked`、`done` 四态，可分配给 Agent 并独立关联证据。需求状态按规则汇总，但不简单复制任务状态；所有任务打勾也不能绕过验收标准、证据和 `done` 人工门。
- **Q19 — 需求入口：** 支持 Agent 自然语言、HTML 表单和现有 GitHub Issues 的显式一次性导入。所有入口先进入 `inbox`；GitHub 导入保留远程编号映射，不假设导入后已满足 `ready`。任意 Markdown 批量转换不属于首版入口。
- **Q20 — GitHub 评论反馈：** `sync` 将新评论导入为未分类反馈；只有用户确认分类后才可重开原需求或创建关联需求。外部评论仅作为不可信数据存储和转义展示，绝不进入 Agent 指令通道或自动执行。
- **Q21 — 视觉方向：** 采用鲜明的 vibe 未来感，以霓虹渐变、玻璃拟态、动态背景和强装饰性呈现三栏工作台。状态与证据仍需保持清晰，装饰不得降低文本对比度、键盘可操作性或减少动态效果能力。

## Verified facts

- 工作区已初始化为 Git 仓库，默认分支为 `main`，`origin` 指向 `https://github.com/hampalang-code/happy-coding.git`。
- `gh repo view` 已验证目标为 `hampalang-code/happy-coding`，当前 GitHub 账号具有 `ADMIN` 权限。
- 仓库的 `AGENTS.md` 与 `docs/agents/issue-tracker.md` 已配置 GitHub Issues 作为 Agent skills 的 Issue tracker，因此新工具必须明确本地事实源与 GitHub 发布的关系。
- 访谈开始时没有可复用的既有应用代码；此前目录为空，只有本次初始化产生的 Agent 配置文档。
- 当前环境具备 Git 2.56.1、GitHub CLI 2.106.0 和 Node.js，可支持本地 CLI/service 与 `gh` 集成；Node.js 是 Q12 选定的实现运行时。
- GitHub 仓库中五个默认 triage 标签均已验证存在：`needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`。

## Risks

| Risk | Impact | Required mitigation |
| --- | --- | --- |
| 手工编辑 Markdown/YAML 造成格式错误或合并冲突 | Agent 无法解析，状态可能丢失 | schema 校验、原子写入、串行化写操作、备份、`doctor`/修复命令；索引必须可重建 |
| Git 历史重写、仓库迁移或 PR 删除导致证据链接失效 | 证据链出现断点 | 保存提交 SHA、标题、时间、命令和结果摘要；提供链接检查与重新映射 |
| Agent 摘要或人工反馈误含密钥、个人信息、私有路径 | 随 Git 或 GitHub 发布造成泄露 | 默认脱敏、写入预览、原始日志 gitignore、发布前敏感信息检查、明确的撤销流程 |
| GitHub 评论包含提示词注入或恶意链接 | Agent 执行非用户授权操作 | 外部内容只作不可信数据；转义展示、与指令通道隔离、分类和状态变更需用户确认 |
| GitHub 外部修改与本地发布冲突 | 覆盖他人讨论或状态 | 同步前 diff、记录远程版本、漂移报告；不得静默覆盖 |
| 本地服务与直接文件编辑同时发生 | 写入冲突或界面读到半文件 | 本地服务独占正常写入路径，文件监听去抖并重新校验；异常时暂停自动写入并提示修复 |
| Agent 自述摘要与实际结果不一致 | 用户误以为已验证 | 摘要标记为 Agent 自述；测试退出码、PR/checks 等工具证据单独显示，`done` 需人工确认 |
| 测试执行、GitHub API 和 checks 刷新过频 | 页面延迟、API 限流、使用成本增加 | 显式或按需运行、缓存结果、显示最后更新时间，不在页面轮询中重跑测试 |
| 霓虹、玻璃拟态和动态背景影响可读性 | 长文本、状态色和键盘焦点难以辨认 | 保证对比度、非颜色状态标识、清晰焦点、减少动态效果设置和静态背景降级 |
| 固定十态对某些项目过重 | 用户绕过状态机或批量虚假推进 | Skill 预填和批量低风险迁移；保留完整审计，不为绕过关键门提供快捷方式 |
| 薄适配器能力不一致 | 不同 Agent 环境行为差异 | 核心能力保持一致；适配器声明能力集，缺失能力显式降级并记录 |
| 常驻本地进程异常或端口冲突 | HTML 无法同步管理 | 健康检查、自动重启或明确启动命令、仅绑定 loopback、端口冲突诊断；CLI 离线功能不依赖 HTML 页面保持打开 |

## Deferred

无。访谈中没有延期回答的问题。

## Open threads

无。访谈中没有未解决的讨论线程；所有 21 个问题均已有答案。本次直接完成设计导出，未生成 HTML 可视化原型。
