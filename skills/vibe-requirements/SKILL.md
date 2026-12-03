---
name: vibe-requirements
description: Local-first Agent ↔ HTML live collaboration workbench for requirements, design, plan, and tasks. Runs per-project with zero install and zero backend dependencies, modeled after grill-with-ui.
---

# vibe-requirements

`$SKILL` is the folder holding this file. Everything is plain Node.js with **zero install** and **per-project data**:

- `<project>/.vibe-requirements/state.json` — **yours alone** (updated only via `patch`).
- `<project>/.vibe-requirements/events.jsonl` — **the HTML page's alone** (one JSON line per user action).

## Workflow

1. **Start or reuse the project-local HTML server** and give the URL to the user:
   ```sh
   node $SKILL/server.mjs ensure
   ```
2. **Write initial requirement / design / plan / tasks via `patch`** (never hand-edit `state.json`):
   ```sh
   node $SKILL/server.mjs patch <<'PATCH'
   {
     "agent": { "status": "waiting", "message": "已起草需求，请在页面审阅、编辑或发送反馈" },
     "activeId": "req-1",
     "requirements": [
       {
         "id": "req-1",
         "title": "个人成长系统",
         "stage": "requirement",
         "requirement": "## 背景与目标\n...",
         "thread": [{ "who": "agent", "stage": "requirement", "text": "已写好初版需求，请审阅。" }]
       }
     ]
   }
   PATCH
   ```
3. **Wait for user edits / replies in HTML**:
   ```sh
   node $SKILL/server.mjs wait --message "等待你在页面中编辑或发送反馈"
   ```
   When the user creates/renames/deletes a requirement, edits a stage doc/tasks, or clicks **发送给 Agent** / **批准并进入下一阶段**, `wait` returns the new `events` immediately.
4. **Apply changes, advance stages (`requirement → design → plan → tasks → done`), and update `agent.handled`** to the latest `event.seq` in your next `patch`, then return to `wait`.
5. **During task execution**, update `tasks` via `patch` as you work and run `node $SKILL/server.mjs poll` between tasks to pick up any mid-flight user feedback.
