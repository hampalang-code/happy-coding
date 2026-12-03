---
name: happy-code
description: Local-first Agent ↔ HTML live collaboration workbench. A multi-round grill-with-ui style interview comes first, then requirements, design, plan, and tasks, with every task developed test-first. Each stage is reviewed by the user in the HTML page. Runs per-project with zero install and zero backend dependencies.
---

# happy-code

`$SKILL` is the folder holding this file. Everything is plain Node.js with **zero install** and **per-project data**:

- `<project>/.happy-code/state.json` — **yours alone** (change it only through `patch`).
- `<project>/.happy-code/events.jsonl` — **the HTML page's alone** (one JSON line per user action).

## Start

1. **Start or reuse the project-local server** and give the URL to the user:
   ```sh
   node $SKILL/server.mjs ensure
   ```
2. **Create the requirement at `stage: "grill"`** with round 1 of the interview. Start at `requirement` instead only when the user already gave a concrete, small spec.
3. **Wait for the user**:
   ```sh
   node $SKILL/server.mjs wait --message "请先在 0. 访谈 中回答第一轮问题"
   ```
   `wait` blocks until the page has new events, then prints `{ events, latest, handledThrough }`.
   A `WAIT_TIMEOUT` means the user has not replied yet: set `agent.status` back to
   `waiting` and `wait` again. It is not an answer, and the turn is not finished.

## The interview is multi-round

It is a **design tree worked in rounds**, exactly like grill-with-ui. It is never a
single questionnaire.

- **Round 1: ask the whole first frontier.** Every decision that can be asked now
  without guessing at answers you have not heard: the pain point, the first module,
  scope and non-goals, platform and data. Usually 4–7 questions, ids `q1…qN`,
  `"round": 1`. Each question has `options` and a `rec` whose `why` names its
  weakest point.
- **After every `grill.send`: answer, then recompute the frontier.** In one `patch`,
  set `agent.handled` to the returned `handledThrough`; mark each answered question
  `"status": "answered"` and store its `"answer": { "option", "text" }`; then write
  the questions those answers unlock as new ids with `"round": n + 1`. Set
  `agent.status: "waiting"` and `wait` again.
- **Never stop after one round.** If anything material is still undecided, it is a
  question, not an assumption. Going from round 1 straight to the requirement is the
  one mistake to avoid.
- **A question is settled only by the user.** Never mark a question answered on
  their behalf or invent an answer. A question they skipped stays open: ask it again
  next round, rephrased, or turn it into an explicit assumption at the end.
- **Converge, then say so.** When the frontier is empty (every branch visited,
  nothing silently assumed), patch `"grillReady": true` with the last round's
  answers and say in `agent.message` that the user can click **确认并生成需求**.
  Until then the page keeps the finish button as a low-key **提前生成需求**.
- **On `grill.finish`, converged or early, write `1. 需求`.** Fold every round into
  `requirement`: background, goal, scope, non-goals, acceptance criteria. Each
  still-open question becomes an explicit `假设：…` line. Set `"stage":
  "requirement"`, set `agent.handled`, and `wait` for review.

Round 1:

```sh
node $SKILL/server.mjs patch <<'PATCH'
{
  "agent": { "status": "waiting", "message": "请先在 0. 访谈 中回答第一轮问题" },
  "activeId": "req-1",
  "requirements": [
    { "id": "req-1", "title": "个人成长系统", "stage": "grill",
      "questions": [
        { "id": "q1", "round": 1, "title": "现在最想解决的痛点是什么？", "body": "决定首版聚焦的模块。",
          "options": [ { "k": "A", "text": "目标坚持不下来，想要每日打卡" }, { "k": "B", "text": "做过的事记不住，想要复盘记录" } ],
          "rec": { "option": "A", "why": "反馈周期最短，最容易形成每日闭环；最弱的一点是打卡容易流于形式。" } },
        { "id": "q2", "round": 1, "title": "首版明确不做什么？", "body": "写下非目标才能守住范围。",
          "options": [ { "k": "A", "text": "不做社交与排行榜" }, { "k": "B", "text": "不做旧数据导入" } ],
          "rec": { "option": "A", "why": "首版是单人工具，社交功能会拖慢核心闭环。" } }
      ],
      "thread": [ { "who": "agent", "stage": "grill", "text": "已提出第一轮问题，请在页面点选并发送。" } ] }
  ]
}
PATCH
```

The next patch, once round 1 comes back:

```sh
node $SKILL/server.mjs patch <<'PATCH'
{
  "agent": { "status": "waiting", "handled": 1, "message": "请回答第 2 轮问题" },
  "requirements": [
    { "id": "req-1", "questions": [
      { "id": "q1", "status": "answered", "answer": { "option": "A", "text": "加上每周复盘" } },
      { "id": "q3", "round": 2, "title": "复盘按什么周期触发？", "body": "决定提醒节奏。",
        "options": [ { "k": "A", "text": "每周日晚上" }, { "k": "B", "text": "每月 1 号" } ],
        "rec": { "option": "A", "why": "周期短，反馈更及时；最弱的一点是漏一周就断了。" } } ] }
  ]
}
PATCH
```

## Events the page sends

| `kind` | meaning | what you do |
| --- | --- | --- |
| `req.create`, `req.rename`, `req.delete` | left-pane edits | mirror them with `patch`: a new item, its `title`, or `"delete": true` |
| `grill.send` | one round of answers, `answers: [{ id, option?, text? }]` | answer, ask the next round, `wait` |
| `grill.finish` | the user ended the interview | write `1. 需求`, `wait` |
| `stage.send` | edits or feedback on the open stage: `content` for a doc, `tasks` for the list | apply them, set `agent.handled`, `wait` |
| `stage.approve` | the user approved the open stage | write the next stage, set `agent.handled`, `wait` |
| `task.veto` | the user rejected a task's `not-applicable` | write that task's failing test first, then continue |

## After the interview: 1. 需求 → 2. 设计 → 3. 计划

- Each document stage is Markdown in `requirement`, `design`, or `plan`. The page
  renders headings, lists, tables, code blocks, quotes, and inline styles.
- `agent.status` is `"idle"`, `"working"`, or `"waiting"`, with a one-line `message`
  the page shows next to it.

**The plan fixes where tests may be written.** `3. 计划` ends with a `## 测试缝`
section, one entry per seam. Each entry names the public interface, what its tests
catch, what they miss, and the command that runs that one test file:

```markdown
## 测试缝

- **结算** `checkout(cart, paymentMethod)`：测金额与订单状态；测不到支付网关本身。运行：`node --test test/checkout.test.mjs`
- **导出** `exportCsv(requirements)`：测表头与转义；测不到大列表性能。运行：`node --test test/export.test.mjs`
```

The user edits this section and approves it with the plan. The approved seams are
the only places a test may be written.

## 4. 任务: every task is developed test-first

When the plan is approved, derive the tasks from it. Give each task the seam its
tests live at: `"seam": "结算"`.

**The loop, one slice at a time.** For each task:

1. `patch` it to `"status": "doing"`.
2. **Red.** Write one failing test at its seam and run that test file. It must fail,
   and for the reason you expect. Then `patch` `"tdd": "red"`.
3. **Green.** Write the least code that makes it pass and run the file again. Then
   `patch` `"tdd": "green"`.
4. Repeat for the next slice of the same task. Never write all the tests first.
5. When every slice is green, `patch` `"status": "done"`.

Refactoring is not part of this loop. It belongs to a later review step.

**What a test has to be.**

- It checks behaviour through a public interface, and it keeps passing when the code
  behind that interface is refactored.
- One logical assertion per test. The name says what, not how:
  `user can checkout with valid cart`, not `checkout calls paymentService`.
- The expected value comes from an independent source: a known literal, a worked
  example, the spec. Never a value recomputed the way the code computes it.
- Mock only at system boundaries: external APIs, time and randomness, a database or
  file system when a real one is impractical. Never mock your own modules, test
  private methods, assert call counts or order, or verify through a side channel
  such as querying the database directly.

**A seam that is not in the plan.** If a task needs one, write no test for it.
Propose it in the page (a `thread` message and `agent.status: "waiting"`) and `wait`.
Test there only after the user adds or approves it.

**`done` is gated.** `patch` refuses a `done` task unless `"tdd": "green"`, or
`"tdd": "not-applicable"` with a `tddReason`. `not-applicable` is for work that
genuinely cannot start from a test, such as pure configuration, styling, or generated
code. Never write a meaningless test to get past the gate. If the user marks a task
done in the page while it is not green, do not mirror it: say the gate is blocking
and ask whether to run the tests or mark it `not-applicable`.

**After the last task is green, run everything once.** Run the whole suite. `patch`
`"suite": { "command": "npm test", "passed": 82, "failed": 0 }` and post a `thread`
message with the same counts. If anything fails, reopen the responsible task
(`"status": "doing"`, `"tdd": "red"`) and fix it. Ask for acceptance
(`agent.status: "waiting"`) only when `failed` is `0`. The user's **确认验收完成**
arrives as `stage.approve` with stage `tasks`: set `"stage": "done"`.

Between tasks, run `node $SKILL/server.mjs poll` to pick up feedback sent while you
were working.

## Page data rules

- `thread` items you patch are `"who": "agent"` only. The user's replies are merged
  into the thread from their events automatically; do not copy them.
- Never write `state.json` with a file-write tool. A patch carries only what changed.
