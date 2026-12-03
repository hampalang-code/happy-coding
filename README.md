# Vibe Requirements

一个本地优先的需求管理骨架：Node.js 公开 API、CLI、Agent Skill 和 HTML 三栏工作台共享同一份 Markdown/YAML 事实源与 JSONL 事件历史。

当前实现对应 GitHub Issues #2、#3、#4、#5、#6、#8 和 #9：支持本地需求、任务执行、外部同步诊断、GitHub 导入、交付证据链，以及显式本地测试、验收标准映射、`verifying` 和 `done` 人工门。后续反馈分类和 GitHub 发布同步由后续工单交付。

## 运行

要求 Node.js 22 或更高版本。

```sh
npm install
npm start -- --port 4173
```

终端会输出 `http://127.0.0.1:<port>`。打开该地址即可使用 HTML 工作台；服务仅监听 loopback。

## CLI

在项目根目录执行：

```sh
node src/cli.mjs create --title "梳理发布流程" --problem "发布步骤只存在于聊天记录。"
node src/cli.mjs list
node src/cli.mjs show REQ-0001
node src/cli.mjs update REQ-0001 --title "新的标题" --revision 1 --reason "澄清需求"
```

数据命令向 stdout 输出 JSON。需求保存在当前项目的 `.requirements/` 中；锁、临时文件、缓存、原始日志和本地配置由该目录内的忽略规则排除。

澄清字段可通过重复的 `--acceptance-criteria`、`--non-goal`、`--task`、`--dependency` 和 `--risk` 参数写入。状态迁移使用 `transition`，归档使用 `archive`；两者都要求当前修订号。`ready` 和归档只能由用户明确执行，Agent 不得代确认。

```sh
node src/cli.mjs transition REQ-0001 triaged --revision 2 --actor agent --reason "确认需求有效"
node src/cli.mjs transition REQ-0001 ready --revision 5 --actor user --confirm --reason "字段完整"
node src/cli.mjs archive REQ-0001 --revision 6 --actor user --reason "不再执行"
node src/cli.mjs list --all
```

外部 Markdown 编辑必须递增 `revision` 并更新 `updatedAt`。服务会去抖检测变化并通过 SSE 刷新 HTML。遇到非法元数据、重复 ID、断裂关联、孤儿记录或缓存损坏时，先查看诊断与修复指引，再显式重建索引：

```sh
node src/cli.mjs doctor
node src/cli.mjs reindex
```

若诊断为 `EXTERNAL_MODIFIED`，用户审阅后必须显式接受外部版本，才能继续写入；`reindex` 不能代替这次确认：

```sh
node src/cli.mjs accept REQ-0001 --revision 1 --actor user --reason "已审阅并接受外部修改"
```

## 任务与跟进

任务只使用 `todo`、`doing`、`blocked`、`done`。所有任务分配执行者后才能进入 `assigned`，至少一个任务为 `doing` 才能进入 `in-progress`；任务完成不会自动完成需求。

```sh
node src/cli.mjs materialize REQ-0001 --revision 6 --assignee agent
node src/cli.mjs task add REQ-0001 --title "补充验证" --assignee agent --revision 6
node src/cli.mjs task update REQ-0001 T-001 --state doing --revision 8 --actor agent
node src/cli.mjs block REQ-0001 --blocked true --revision 10 --reason "等待上游"
node src/cli.mjs next
```

`NEXT_STALE_MS` 控制 stale 阈值；`next` 查询不启动模型、不访问远程服务、不修改事实源。可用 `verify` 显式记录 `failed-verification` 或 `missing-evidence` 跟进信号；这些记录不替代后续完整证据链。

## 交付证据链

Git 证据通过需求 ID、分支或显式 SHA 关联真实提交；人工验证保存备注、结果和链接；Agent 摘要只包含目标、操作、结果和未决事项，并在写入前脱敏。`review` 要求至少一条证据且没有 `doing` 任务。

```sh
node src/cli.mjs evidence git REQ-0001 --task T-001 --revision 10
node src/cli.mjs evidence manual REQ-0001 --note "浏览器验证通过" --result pass --revision 11
node src/cli.mjs evidence summary REQ-0001 --goal "验证发布路径" --action "执行测试" --result "通过" --open "复核日志" --revision 12
node src/cli.mjs evidence summary REQ-0001 --goal "验证发布路径" --action "执行测试" --result "通过" --open "复核日志" --revision 12 --confirm
```

Agent 摘要写入前必须先预览脱敏结果；CLI 不带 `--confirm` 时只返回预览，不写入事实源。

## 验证与完成

本地测试只在显式操作时执行，使用可执行文件与参数数组，不经过 shell。证据保存命令、退出码、起止时间、结果、验收标准和被忽略的日志位置。非零退出、超时、启动失败或截断输出都不能视为通过。

```sh
node src/cli.mjs test run REQ-0001 --command node --arg --test --arg path/to/test.mjs --criteria AC-001 --revision 14
node src/cli.mjs transition REQ-0001 verifying --revision 15 --actor agent
node src/cli.mjs transition REQ-0001 done --revision 16 --actor user --confirm --reason "验收通过"
```

`done` 要求全部任务完成、无未解决阻塞、每条验收标准有有效自动或人工证据，且证据对应当前验收标准。Agent 不得代确认。

## GitHub 导入

GitHub Issues 通过显式选择一次性导入，重复导入按远程编号去重：

```sh
node src/cli.mjs github-list
node src/cli.mjs import 42
```

远程正文和标题始终是不可信数据；网络失败、超时或无效响应不会改变本地事实源。

## 验证

```sh
npm run typecheck
npm run test:api
npm run test:cli
npm run test:browser
npm test
```

浏览器测试使用 Playwright Chromium。首次运行前可执行 `npx playwright install chromium`。

## 测试边界

领域行为通过公开本地服务 API 验证，并使用真实临时 Git 仓库。CLI 通过真实子进程验证，HTML 通过真实浏览器验证；测试不直接调用内部领域函数。
