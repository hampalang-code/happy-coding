# Vibe Requirements

一个本地优先的需求管理骨架：Node.js 公开 API、CLI、Agent Skill 和 HTML 三栏工作台共享同一份 Markdown/YAML 事实源与 JSONL 事件历史。

当前实现对应 GitHub Issues #2、#3、#8 和 #9：支持本地需求全生命周期基础能力、外部事实源实时同步与诊断、索引重建，以及 GitHub Issues 的一次性显式导入。远程映射去重，导入始终进入 `inbox`，外部 HTML 与指令文本只作为不可信数据处理。后续执行状态、证据采集、反馈分类和 GitHub 发布同步由后续工单交付。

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
