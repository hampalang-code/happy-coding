---
name: happy-code
description: Local-first Agent ↔ HTML live collaboration workbench with grill-with-ui style interviewing, requirements, design, plan, and tasks. Runs per-project with zero install and zero backend dependencies.
---

# happy-code

`$SKILL` is the folder holding this file. Everything is plain Node.js with **zero install** and **per-project data**:

- `<project>/.happy-code/state.json` — **yours alone** (updated only via `patch`).
- `<project>/.happy-code/events.jsonl` — **the HTML page's alone** (one JSON line per user action).

## Workflow (0. 访谈 → 1. 需求 → 2. 设计 → 3. 计划 → 4. 任务)

1. **Start or reuse the project-local HTML server** and give the URL to the user:
   ```sh
   node $SKILL/server.mjs ensure
   ```
2. **Start with `0. 访谈` (`stage: "grill"`) for broad/ambiguous ideas** (e.g. `/happy-code 我想开发一个个人成长系统`). Patch the first round of structured questions with options and recommendations (if the user already gave a concrete small requirement, you may start directly at `stage: "requirement"`):
   ```sh
   node $SKILL/server.mjs patch <<'PATCH'
   {
     "agent": { "status": "waiting", "message": "请先在 0. 访谈 中回答第一轮问题" },
     "activeId": "req-1",
     "requirements": [
       {
         "id": "req-1",
         "title": "个人成长系统",
         "stage": "grill",
         "questions": [
           {
             "id": "q1",
             "round": 1,
             "title": "首版最核心的痛点是什么？",
             "body": "决定首版聚焦模块。",
             "options": [
               { "k": "A", "text": "每日目标 + 习惯打卡" },
               { "k": "B", "text": "知识库 + 复盘笔记" }
             ],
             "rec": { "option": "A", "why": "反馈周期最短，最容易形成每日使用闭环。" }
           }
         ],
         "thread": [{ "who": "agent", "stage": "grill", "text": "已提出第一轮访谈问题，请在页面点选并发送。" }]
       }
     ]
   }
   PATCH
   ```
3. **Wait for user answers / edits in HTML**:
   ```sh
   node $SKILL/server.mjs wait --message "等待你在页面中回答或发送反馈"
   ```
   - On `grill.send`: mark answered questions `status: "answered"` with `answer`, ask follow-up questions if needed, update `agent.handled`, and return to `wait`.
   - On `grill.finish` (or when all open questions are settled): synthesize the interview into `1. 需求` (`stage: "requirement"`, `requirement: "..."`), update `agent.handled`, and `wait` for user review.
4. **Advance through `1. 需求 → 2. 设计 → 3. 计划 → 4. 任务`**:
   - On `stage.send`: revise the current stage doc/tasks and return to `wait`.
   - On `stage.approve`: write the next stage and return to `wait`.
5. **During task execution**, update `tasks` via `patch` as you work and run `node $SKILL/server.mjs poll` between tasks to pick up any mid-flight user feedback.
