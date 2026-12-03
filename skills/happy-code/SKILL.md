---
name: happy-code
description: Local-first Agent ↔ HTML live collaboration workbench. A multi-round grill-with-ui style interview comes first, then requirements, design, plan, and tasks, each reviewed by the user in the HTML page. Runs per-project with zero install and zero backend dependencies.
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

## After the interview: 1. 需求 → 2. 设计 → 3. 计划 → 4. 任务

- Each document stage is Markdown in `requirement`, `design`, or `plan`. The page
  renders headings, lists, tables, code blocks, quotes, and inline styles.
- `tasks` is a list of `{ id, title, status: "todo" | "doing" | "done" }`. Update the
  statuses with `patch` as you work, and run `node $SKILL/server.mjs poll` between
  tasks to pick up feedback sent while you were working.
- `agent.status` is `"idle"`, `"working"`, or `"waiting"`, with a one-line `message`
  the page shows next to it.

## Page data rules

- `thread` items you patch are `"who": "agent"` only. The user's replies are merged
  into the thread from their events automatically; do not copy them.
- Never write `state.json` with a file-write tool. A patch carries only what changed.
