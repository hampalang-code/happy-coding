# Vibe Requirements

一个本地优先的需求管理骨架：Node.js 公开 API、CLI、Agent Skill 和 HTML 三栏工作台共享同一份 Markdown/YAML 事实源与 JSONL 事件历史。

当前提交对应 GitHub Issue #2，只包含创建、列表、查看和编辑 `inbox` 需求。后续生命周期、证据采集、反馈分类和 GitHub 同步由后续工单交付。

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
