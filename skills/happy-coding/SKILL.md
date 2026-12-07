---
name: happy-coding
description: Local-first Agent ↔ HTML live collaboration workbench. Walks a requirement through seven stages — Grilling (design-tree interview), detailed PRD, engineering Design (behind a second design-tree interview, confirmed before it is written), to-spec Spec, Plan (phased task breakdown), TDD Build, and five-dimension Review (code-reviewer — correctness, readability, architecture, security, performance) — with global top-bar settings for executor, subagent isolation (a worktree per task, or the current branch) and manual/auto start. Runs per-project with zero install and zero backend dependencies.
---

# happy-coding

`$SKILL` is the folder holding this file. Everything is plain Node.js with **zero install** and
**per-project data**:

- `<project>/.happy-coding/state.json` — **yours alone**: only your `patch` writes it. Until you
  have handled the page's events, it already carries their edits (see "Page data rules").
- `<project>/.happy-coding/events.jsonl` — **the HTML page's alone** (one JSON line per user action).

If the project uses git, make sure `.happy-coding/` is ignored before the first commit.

## The pipeline

Each requirement walks seven stages. The page has one tab per stage, and opens the tab of the
stage you set. Every document is Markdown in the field named in the table, and all artifacts live
in `.happy-coding/state.json` — never create external issues or `tasks/plan.md` / `tasks/todo.md`
files in the project workspace.

| Tab | Stage | Field | What it is | Who moves on |
| --- | --- | --- | --- | --- |
| 0. Grilling | `grill` | `questions` | design-tree interview worked in rounds over the full frontier | the user confirms shared understanding (**确认共识，生成 PRD**) |
| 1. PRD | `prd` | `prd` | detailed product requirements across 7 sections, no code | the user approves |
| 2. Design | `design` | `design` | engineering design: stack, architecture, structure, data model, API, component tree, test seams — **written only after a second interview on the design tree is confirmed** | the user confirms the interview (**确认共识，生成 Design**), then approves the document |
| 3. Spec | `spec` | `spec` | synthesis of Grilling + PRD + Design in the `to-spec` template | the user approves |
| 4. Plan | `plan` | `plan` + `tasks` | read-only plan overview + small, verifiable, vertically sliced tasks with acceptance criteria & dependencies | the user approves |
| 5. Build | `build` | `tasks` | test-first (`tdd`) at pre-agreed seams; main agent serial (commit per task), subagents parallel up to 3 in git worktrees, or one at a time on the current branch | you, when all tasks and full suite are green |
| 6. Review | `review` | `reviews` | one read-only reviewer on `code-reviewer`'s five dimensions, with a verdict; you verify every finding with `agentNote` and keep them all | the user: rework, or **通过并完成** (`done`) |

The user reacts in the page; you block in `wait` whenever the next move is theirs.

## Start

1. **Start or reuse the project-local server** and give the URL to the user:
   ```sh
   node $SKILL/server.mjs ensure
   ```
2. **Create the requirement at `stage: "grill"`** with round 1 of the design tree.
3. **Wait for the user**:
   ```sh
   node $SKILL/server.mjs wait --message "请先在 0. Grilling 中回答第一轮问题"
   ```
   `wait` blocks until the page has new events, then prints `{ events, latest, handledThrough }`.
   A `WAIT_TIMEOUT` means the user has not replied yet: set `agent.status` back to
   `waiting` and `wait` again. It is not an answer, and the turn is not finished.
4. **Answer in one `patch`**: apply the event, write what it unlocks, and set
   `agent.handled` to the returned `handledThrough`. Then `wait` again.

Before you patch a requirement you have not just read, run `node $SKILL/server.mjs show req-1`:
it prints the requirement as the page sees it (with the user's messages merged into `thread`),
plus the project-wide `settings`.

## 0. Grilling: relentless design-tree interview

Interview the user relentlessly until you reach a shared understanding. Map the problem as a
**design tree**: every decision branches into the decisions that hang off it. These rules govern
the design interview before Design as well; 2. Design lists what differs there.

- **Work the tree in rounds over the full frontier.** The **frontier** is every decision whose
  prerequisites are already settled — the questions you can ask *now* without guessing at answers
  you have not heard yet. **Ask the whole frontier in one round** (there is no 3-question cap).
  Number each question `q1…qN` with `"round": n` and record its prerequisites in `"deps": [...]`
  (every listed id must exist in this requirement; empty array for root decisions).
- **One recommendation per question, worded for "yes".** Give each question a clear `title`,
  a multi-paragraph Markdown `body` (which may lay out choices or trade-offs), optional lettered
  `options` (`[{ "k": "A", "text": "…" }]`), and `rec` (`{ "option"?: "A", "text": "…", "why"?: "…" }`).
  Word each question so saying **"yes" / clicking 采纳推荐** accepts your recommended answer.
- **Finding facts is your job, never the user's.** When a frontier question needs a fact from the
  environment (codebase, filesystem, git history, configs, tools), dispatch a subagent with a
  fresh context window to find it — never ask the user for anything you can look up yourself. Do
  not block on it: a running exploration is an unsettled prerequisite, so only the questions
  downstream of it wait for the subagent to report; ask the rest of the frontier now. If this
  environment has no subagent tool, look up the facts yourself before asking. The *decisions* are
  the user's: put each to them and wait.
- **After every `grill.send`: settle answers, then recompute the frontier.** Each answer reshapes
  the tree: settled decisions push the frontier outward and unblock downstream questions. A
  question whose answer depends on another question still open in this round belongs to a *later*
  round, never this one. In one `patch`, raise `agent.handled`, mark each answered question
  `"status": "answered"` with its `"answer"` (`{ "accept": true }` or `{ "option", "text" }`),
  add the newly unlocked frontier as `"round": n + 1` with `deps`, set `agent.status: "waiting"`,
  and `wait` again.
- **Never stop after one round, and never answer for the user.** Anything material that is still
  undecided is a question, not an assumption. A skipped question stays open: re-ask it rephrased
  next round, or carry it as an explicit assumption if the user ends early.
- **Done only when the frontier is empty.** Once every branch of the design tree has been visited
  and nothing is left silently assumed, patch `"grillReady": true` alongside the final answers and
  tell the user in `agent.message` to confirm shared understanding (**确认共识，生成 PRD**). Do
  not move on until `grill.finish` arrives.
- **On `grill.finish`** (confirmed or early), write the PRD. Every still-open question becomes an
  explicit `假设：…` line in the PRD's assumptions section.

Round 1:

```sh
node $SKILL/server.mjs patch <<'PATCH'
{
  "agent": { "status": "waiting", "message": "第一轮 frontier 问题已提出，请在 0. Grilling 中作答" },
  "activeId": "req-1",
  "requirements": [
    {
      "id": "req-1", "title": "个人成长系统", "stage": "grill",
      "questions": [
        {
          "id": "q1", "round": 1, "deps": [],
          "title": "首版是否聚焦「每日习惯打卡 + 复盘」闭环？",
          "body": "决定首版要落地的核心模块范围：\n\n- **A. 每日习惯打卡 + 复盘**：每天记录完成情况并按周期回顾。\n- **B. 长期知识库管理**：以笔记与标签沉淀为主。",
          "options": [
            { "k": "A", "text": "每日习惯打卡 + 复盘" },
            { "k": "B", "text": "长期知识库管理" }
          ],
          "rec": { "option": "A", "text": "首版聚焦每日习惯打卡 + 复盘闭环", "why": "每日反馈周期最短，最容易跑通核心价值。" }
        },
        {
          "id": "q2", "round": 1, "deps": [],
          "title": "首版是否定位为纯本地单人工具，明确不做社交与云端同步？",
          "body": "先锁定产品形态，避免首版引入账号体系与同步冲突处理。",
          "rec": { "text": "定位为纯本地单人工具，首版不做账号、社交与云端同步", "why": "能把复杂度集中在打卡体验本身，后续需要时再加同步层。" }
        }
      ],
      "thread": [ { "who": "agent", "stage": "grill", "text": "已提出第 1 轮 frontier 问题，采纳推荐或填写你自己的决定后发送即可。" } ]
    }
  ]
}
PATCH
```

## 1. PRD: detailed product requirements

Write all documents in the user's language. No code or implementation details belong in the PRD,
but the product requirements must be thorough enough to anchor Design and Spec without leaving
business rules vague. Always include all **7 sections** (use Chinese headings when writing in
Chinese):

1. `## 背景与现状痛点` — problem breakdown, current friction, trigger scenarios.
2. `## 目标用户与角色场景` — target personas/roles, usage frequency, core goals, constraints.
3. `## 目标与可量化成功指标` — concrete product/UX goals, each with a measurable metric and how it is evaluated.
4. `## 详细功能需求` — organized by functional module: primary user flows, alternate/branch flows, edge cases and error states, empty states and error messages, permissions and state transitions.
5. `## 关键业务规则与数据口径` — validation rules, calculation/aggregation definitions, priority and conflict resolution.
6. `## 非功能需求` — performance, security, privacy, compatibility, accessibility, observability (whatever applies).
7. `## 范围、非目标、假设与风险` — in-scope boundaries, explicit Non-goals, `假设：…` lines from any unanswered Grilling questions, and key product risks.

On `stage.approve` for any document (`prd`, `design`, `spec`, `plan`), the user's edited `content`
is already folded into state on read. For `design`, `spec` and `plan`, write the next stage's
document and set `stage` in one `patch`, raising `agent.handled`, then `wait`. For `prd` the next
stage opens with an interview instead — see 2. Design.

## 2. Design: interview first, then the engineering design

Design is **engineering design** — not UI/UX mockups. **It is not written as soon as the PRD is
approved: interview first.** The design interview is 0. Grilling once more, on a second design tree
— the engineering decisions behind the seven sections below. It is asked in the Design tab before
the document exists, and every rule of 0. Grilling governs it: the whole frontier per round, one
recommendation per question worded for "yes", facts found by you, decisions left to the user, and
never an answer given for the user. What differs:

- **When it starts.** On `stage.approve` of the PRD, find the facts yourself first: read the
  approved `prd` and the answered questions of the first tree, explore the repository, and read
  `GLOSSARY.md` and `docs/adr/` if they exist (use their domain vocabulary and respect existing
  ADRs; do not create them automatically). Then, in one `patch`, set `stage: "design"`, add round 1
  of the design tree's frontier, set `agent.status: "waiting"`, raise `agent.handled`, and `wait`.
- **What it asks.** The engineering decisions the seven sections rest on: stack, architecture,
  structure, data model, API, component tree, test seams — for example *"测试缝只选
  `checkout(cart, paymentMethod)` 这一个，可以吗？"*. It grows as a design tree, not as a quota
  per section: a section that leaves nothing for the user to decide gets no question.
- **Where the questions go.** Into the same `questions` list, each with `"scope": "design"` and
  `"round"` starting again at 1. Their ids continue after the last question the requirement has
  (`q3…` when the first tree ended at `q2`): an id that is already taken overwrites that question.
  `deps` may name any question of the requirement, an answered one of the first tree included.
- **The events.** `grill.send` and `grill.finish` arrive with `stage: "design"`. Settle the answers
  of the questions they name, recompute the frontier of **this** tree, and ask its next round.
- **When it is walked.** Once every branch is visited and nothing is left silently assumed, patch
  `"designReady": true` alongside the final answers and tell the user in `agent.message` to
  confirm shared understanding (**确认共识，生成 Design**). `wait`: the server refuses the Design
  until that `grill.finish` has arrived.
- **On `grill.finish` with `stage: "design"`** (confirmed or early), write the Design below. Every
  still-open design question becomes an explicit `假设：…` line in `## 假设`, an optional section
  placed after `## 测试缝` — after `## worktree 启动` when there is one. Omit `## 假设` when
  nothing was left open. Then set `agent.status: "waiting"`, raise `agent.handled`, and `wait` for
  the document's approval.

A patch refused with *is waiting for the user to confirm the design interview* tried to give a
requirement its first Design without one: start the interview as above.

Always include all **7 fixed sections**. If a section genuinely does not apply (for example, a
pure CLI with no component tree), keep the heading and write `不适用` with a one-sentence reason
— never omit a section:

1. `## 技术栈` — languages, frameworks, runtime versions, key libraries, and why each was chosen.
2. `## 架构` — system layers, runtime topology, data flow, and how modules collaborate.
3. `## 结构` — directory layout and module breakdown, with each module's responsibility and boundary.
4. `## 数据模型` — core entities, fields, invariants, storage format, and migrations.
5. `## API` — public interfaces, HTTP/CLI/module contracts, inputs, outputs, and error modes.
6. `## 组件树` — UI or runtime component hierarchy and state ownership.
7. `## 测试缝` — where tests will be written.

**Choosing test seams** (following `tdd`):

- Prefer **existing seams** over introducing new ones.
- Place each seam at the **highest level** possible where behavior is observable without reaching into internals.
- Keep the total number of seams as small as possible — the ideal number is **one**.
- Each entry names the public interface, what its tests catch, what they miss, and the exact
  single-file test command:

```markdown
## 测试缝

- **结算** `checkout(cart, paymentMethod)`：测金额与订单状态；测不到支付网关本身。运行：`node --test test/checkout.test.mjs`
- **导出** `exportCsv(requirements)`：测表头与转义；测不到大列表性能。运行：`node --test test/export.test.mjs`
```

The seams approved with Design are the **only** places tests may be written during Build.

If a fresh git worktree needs setup before tests can run (installing dependencies, copying a local
env file), add an optional `## worktree 启动` section immediately after `## 测试缝` listing those
commands. Omit it when a worktree works as-is.

## 3. Spec: synthesize into `to-spec`

Do **not** interview the user here; synthesize Grilling, PRD, Design, and your codebase exploration
into the single specification downstream stages build from. Use the project's `GLOSSARY.md`
vocabulary throughout and respect any `docs/adr/` in the area you touch. Write the body in the
user's language, keeping the **7 exact English section headings** from `to-spec`:

```markdown
## Problem Statement

The problem the user is facing, from the user's perspective.

## Solution

The solution to the problem, from the user's perspective.

## User Stories

A LONG, extensive numbered list covering every aspect of the feature:
1. As a <role>, I want <capability>, so that <benefit>

## Implementation Decisions

Decisions already made: modules to build/modify, their interfaces, technical clarifications,
architectural decisions, schema changes, API contracts, and specific interactions.

Do NOT include specific file paths or code snippets — they go stale quickly.
Exception: if a concise snippet (state machine, reducer, schema, type shape) encodes a decision
more precisely than prose can, inline only the decision-rich part.

## Testing Decisions

- What makes a good test here (verify external behavior only, never implementation details)
- Which modules and approved seams from Design will be tested
- Prior art for tests in the codebase

## Out of Scope

What is explicitly excluded from this spec.

## Further Notes

Any remaining context, constraints, or links.
```

## 4. Plan: decompose the Spec into verifiable tasks

Plan follows `planning-and-task-breakdown`, stored directly in the workbench (`plan` Markdown +
`tasks` array).

- **Plan mode is read-only. Write NO code during planning.** Read the Spec, Design, and relevant
  codebase files; identify existing patterns, dependencies, and risks.
- **Never overwrite an incomplete plan.** Before replacing or regenerating a Plan, run `show` and
  check `tasks`. If any task is already `doing` or `done`, **stop and ask** the user in `thread`
  and `wait` instead of wiping progress.
- **Map the dependency graph and order bottom-up.** Build foundations first, schedule high-risk
  tasks early to fail fast, and ensure every task leaves the system in a working state.
- **Slice vertically, never horizontally.** Each task delivers one complete, testable feature
  path (e.g., registration schema + API + UI together), not "all DB tables, then all endpoints,
  then all UI".
- **Plan Markdown (`plan` field)** has **4 fixed sections**:
  1. `## 概览` — one-paragraph summary naming the source Spec.
  2. `## 阶段与检查点` — phased index of task IDs (Foundation → Core Features → Polish), with a
     verification checkpoint every 2–3 tasks stating what should hold at that point. Checkpoints
     guide verification and do **not** pause execution; approving the Plan is the human review.
  3. `## 风险与应对` — table with columns `风险 | 影响 | 应对`.
  4. `## 待决问题` — open items needing human input, or `无`.

**Task structure (`tasks` array):**

```json
"tasks": [
  {
    "id": "T-001",
    "title": "打卡存储：读写 habits.json",
    "detail": "实现本地习惯数据文件的原子读写与初始化，作为打卡和列表的数据基础。",
    "acceptance": [
      "首次读取空目录返回空习惯列表且不报错",
      "写入一条习惯后重新读取结果一致"
    ],
    "verify": [
      "node --test test/store.test.mjs",
      "npm run typecheck",
      "手动：确认数据写入项目本地目录"
    ],
    "dependsOn": [],
    "files": ["src/store.mjs", "test/store.test.mjs"],
    "size": "S",
    "seam": "存储"
  }
]
```

- **Sizing rules** (the server allows only `"XS"`, `"S"`, `"M"`, `"L"` and **refuses `"XL"`**):
  - `XS`: 1 file (single function or config change)
  - `S`: 1–2 files (one component or endpoint)
  - `M`: 3–5 files (one vertical feature slice)
  - `L`: 5–8 files (prefer splitting further — agents perform best on `S` and `M`)
  - `XL` (8+ files): **forbidden — break it down further.**
- **Break a task down further** whenever: it exceeds one focused session (~2+ hours), its
  acceptance criteria do not fit in 3 bullets, it touches ≥2 independent subsystems, its title
  contains "and" / 「和」, or it touches more than ~5 files.
- **Dependencies:** `dependsOn` lists task IDs in the same requirement. Missing IDs or cycles
  refuse the entire patch.
- **Parallelization guidance:** independent vertical slices, tests for finished features, and docs
  are safe to parallelize; database migrations, shared state changes, and dependency chains must
  stay sequential; shared API contracts must be defined first before parallelizing dependents.
- **Pre-submission check (red flags):** confirm every task has concrete `acceptance` and `verify`
  steps, valid dependency ordering, no task over ~5 files, checkpoints between phases, and no
  incomplete plan overwritten without confirmation.
- **Mirroring Plan edits:** the user can edit both the Plan Markdown and the task list (`title`,
  `detail`, `acceptance`, `verify`, `dependsOn`, `files`, `size`, plus adding/removing tasks) in
  **4. Plan**. Those changes are already folded into state on read and persisted when you raise
  `agent.handled`. Tasks merge by `id` (`{ "id": "T-003", "delete": true }` removes one). Never
  send the page's full snapshot back over progress you have already recorded.

Set `stage: "plan"` with `plan` and `tasks`, `agent.status: "waiting"`, and `wait` for
**批准 Plan 并进入 Build**.

## Global settings and manual start

The top bar of the page holds three **project-wide settings** that apply to every requirement:

- **`settings.executor`** — `"main"` or `"subagent"`. Defaults to `"main"`.
- **`settings.isolation`** — `"worktree"` or `"current-branch"`: where a subagent does its task, in
  a git worktree of its own or in the main workspace on the current branch. Defaults to
  `"worktree"`. It says nothing about the main agent, which works on the current branch anyway.
- **`settings.start`** — `"auto"` or `"manual"`. Defaults to `"auto"`.

Changes arrive immediately as `settings.change` events and are derived by the server on every
read. **Both `settings` and per-requirement `build` (`{ started, enteredAfter }`) are the
server's.** A patch carrying `settings`, `defaults`, or `build` is refused whole. Always read
`settings` and `build` via `show <req-id>` before moving tasks.

- **Switching `executor`** affects tasks started *after* the switch; any task already `doing`
  finishes where it is. Tasks marked `redo: true` after a subagent failure are always redone
  serially by the main agent.
- **Switching `isolation`** is the same: a task already `doing` finishes where it was dispatched,
  and `land` / `fail` go by what the task recorded, not by the setting of the moment.
- **Switching `start`** never interrupts an active round of Build:
  - The mode in force at the moment a requirement enters `build` governs that round.
  - Under `"manual"`, `build.started` is `false` until the user clicks **开始实现**
    (`build.start`) — or switches the top bar back to `"auto"`, which counts as starting the
    round.
  - While `build.started === false`, **no task may leave `todo`** (any patch or `dispatch`
    that tries is refused). Set `stage: "build"`, set `agent.status: "waiting"`, post in
    `thread` that you are waiting for **开始实现**, and `wait`. When `build.start` (or
    `settings.change` with `start: "auto"`) arrives, confirm `build.started === true` via
    `show` and begin.
  - Switching to `"manual"` while a round is already running takes effect on the *next* entry into
    Build (such as Review rework or another requirement). Re-entering Build after Review
    always resets `enteredAfter`, so `"manual"` waits for a fresh click every round.

## 5. Build: TDD at pre-agreed seams

Build follows `tdd`: the red → green loop, and the rules that make that loop produce tests worth
keeping. Every rule below applies on every cycle. Read `show <req-id>` for `settings.executor`,
`settings.isolation` and `build.started`. Read `GLOSSARY.md` and respect `docs/adr/` so names and
interfaces match the domain language.

Main-agent tasks run **one at a time, in dependency order**. `subagent` tasks follow the dispatch
and parallelism rules below.

**What a good test is.** Tests verify behavior through public interfaces, not implementation
details: code can change entirely, tests shouldn't. A good test reads like a specification (`user
can checkout with valid cart` tells you exactly what capability exists) and survives refactors
because it doesn't care about internal structure. One logical assertion per test.

**Seams: where tests go.** A **seam** is the public boundary you test at: the interface where you
observe behavior without reaching inside. Tests live at seams, never against internals, and only
at the seams approved with Design — **no test is written at an unconfirmed seam.** (`tdd` has you
agree the seams with the user before writing any test; here that agreement is the approval of
`## 测试缝`.)

**Three anti-patterns to avoid:**

- **Implementation-coupled**: mocks internal collaborators, tests private methods, or verifies
  through a side channel (querying the database instead of using the interface). The tell: the
  test breaks when you refactor but behavior hasn't changed.
- **Tautological**: the assertion recomputes the expected value the way the code does
  (`expect(add(a, b)).toBe(a + b)`), so it passes by construction and can never disagree with the
  code. Expected values must come from an independent source of truth: a known-good literal, a
  worked example, the Spec.
- **Horizontal slicing**: writing all tests first, then all implementation. Bulk tests verify
  *imagined* behavior. Work in **vertical slices** instead: one test → one implementation →
  repeat, each test a **tracer bullet** that responds to what the last cycle taught you.

Mock only at system boundaries (external APIs, clock/randomness, or storage when real I/O is
impractical).

**The loop, one vertical slice at a time** — *red before green*, and *one slice at a time* (one
seam, one test, one minimal implementation per cycle):

1. `patch` the task to `"status": "doing"` (and `"by": "main"` for main-agent tasks).
2. **Red.** Write one failing test at its approved seam from Design and run that single test file.
   It must fail, and for the reason you expect. Then `patch` `"tdd": "red"`.
3. **Green.** Write the least code that makes the test pass — nothing for a future test, nothing
   speculative; run the single test file and typecheck regularly. Then `patch` `"tdd": "green"`.
4. Repeat for the next vertical slice of the same task. Never write all tests first and all
   implementation second.
5. Verify every `acceptance` item and `verify` step, run typechecking, commit the task (see
   below), and `patch` `"status": "done"`.

**Refactoring is not part of the loop.** `tdd` leaves it to the review stage: Review's readability
and architecture dimensions report what needs it, and what the user accepts comes back as a task.

**Unapproved seams:** if a task needs a seam not approved in Design, write no test for it. Propose
it in `thread` with `agent.status: "waiting"` and `wait` for approval first.

**`done` is gated:** `patch` refuses `status: "done"` unless `tdd: "green"`, or
`tdd: "not-applicable"` with a non-empty `tddReason` (genuinely untestable work such as pure
config, styling, or generated code — never write a meaningless test just to pass the gate). If
the user clicks **否决，要求先写测试** (`task.veto`) in **5. Build**, write the failing test
first and continue through the red → green loop.

**Main-agent commits (one local commit per task):**

- Before starting the first task in Build, check `git status --porcelain` and note any
  already-dirty files — those are the user's changes.
- When a main-agent task finishes green and typecheck passes, commit it on the current branch with
  message `<task-id>: <title>` (matching `land`).
- Stage and commit **only** the files touched by this task (`git add -- <files>` and
  `git commit -m "<task-id>: <title>" -- <files>`). Never use `git add -A` or `git commit -a`;
  leave anything already in the user's index untouched.
- If a task had to modify a file that was already dirty before Build started, do **not**
  commit that file; explain it in `thread` and leave it for the user.
- **Never push and never `git stash`.** In a non-git repository, skip committing.

**Dispatching `subagent` tasks (`settings.executor === "subagent"`):**

Never improvise git worktree or merge commands — the server owns them through three subcommands.
Where a task is done is `settings.isolation`: in a worktree of its own (`"worktree"`), or in the
main workspace on the current branch (`"current-branch"`). Read it from `show` with the executor.

1. Run `node $SKILL/server.mjs dispatch <req-id> <task-id>`. It checks preconditions (stage is
   `build`, task is `todo`, `settings.executor === "subagent"`, `build.started === true`,
   all `dependsOn` are `done`, git repo has commits) and marks the task `doing`
   (`by: "subagent"`). What it creates and prints depends on `settings.isolation`:
   - `"worktree"`: branch `happy-coding/<req-id>/<task-id>` and worktree
     `.happy-coding/worktrees/<req-id>-<task-id>` are created from `HEAD`; the task is
     `isolated: true`; it prints `{ worktree, branch, base }`.
   - `"current-branch"`: nothing is created, and the index must be empty (exit code `3` names
     what is staged). The task is `isolated: false` and records what was uncommitted when it
     started (`baseline`); it prints `{ workspace, branch, base }`.
2. In a worktree only: if Design has a `## worktree 启动` section, run those commands inside
   `worktree`. If setup fails, run `node $SKILL/server.mjs fail <req-id> <task-id>` and leave the
   task to redo. On the current branch the workspace is set up already; nothing is run.
3. Spawn a subagent with a fresh, self-contained brief: the task (`title`, `detail`, `acceptance`,
   `verify`, `files`), relevant Spec and Design sections, outputs of completed dependencies, its
   approved test seam, where it works, and these rules — follow the red → green TDD loop above (no
   implementation-coupled/tautological/horizontal-sliced tests, run typecheck & tests), touch
   nothing outside the place it was given, never touch `.happy-coding/`, never push, and:
   - in a worktree: commit the finished change on its branch, leave `worktree` clean, and report
     back the test command, result, and commit SHA;
   - on the current branch: work in `workspace` itself, **never commit, stage or stash**, leave
     the user's uncommitted changes as they are, and report back the test command and result.
4. When the subagent returns:
   - On success, run `node $SKILL/server.mjs land <req-id> <task-id> -- <test command>`.
     - In a worktree: it runs the tests in `worktree`, squash-merges onto the current branch,
       runs the tests in the main workspace, commits `<task-id>: <title>`, removes the worktree
       and branch, and marks the task `done` (`tdd: "green"`).
     - On the current branch: it runs the tests in the main workspace, commits only the files
       that became uncommitted after the dispatch as `<task-id>: <title>`, and marks the task
       `done`. A file that was already uncommitted before the dispatch is never committed; when
       the task changed it as well, `land` names it in `leftUncommitted` — say so in `thread` and
       leave it to the user.
   - On failure or timeout, run `node $SKILL/server.mjs fail <req-id> <task-id>`. On the current
     branch it puts the files that became uncommitted after the dispatch back as they were.
     Whatever is staged is the user's — a subagent never stages — and stays as it is.
   - Exit code `2` from `land` (or `fail`) means the task is back to `todo` with `redo: true` and
     nothing is left of the dispatch — in a worktree the worktree and branch are gone, on the
     current branch the files the task changed are back as they were. Leave it for the main agent
     to redo serially once the tasks in flight have settled.
   - Exit code `3` from `land` (or from `dispatch` on the current branch) means the user has
     staged changes, or — in a worktree — has uncommitted edits overlapping the merge. Nothing was
     touched. Stop, post a `thread` message naming the files from stderr, set
     `agent.status: "waiting"`, and `wait`. **Never run `git stash` and never commit the user's
     changes for them.**
   - `Another happy-coding command is writing` means another command holds the project lock: wait
     for it to finish and retry.
5. **Parallelism:** in worktrees, independent `subagent` tasks whose dependencies are all `done`
   may run in parallel, up to **3** at a time (or fewer if your environment caps lower). On the
   current branch one task runs at a time: the server refuses a dispatch while an unisolated
   subagent task is `doing`, and refuses to dispatch onto the current branch while any subagent
   task is `doing`, in either case naming the task to wait for. Main-agent tasks and `redo: true`
   tasks always run serially, and never while a subagent is running.
6. **Degraded paths:**
   - Not a git repository (or no commits yet): run subagent tasks serially in the main workspace,
     patching `{ id, status: "doing", by: "subagent", isolated: false }`, and tell the user in
     `thread`.
   - No subagent tool available: execute those tasks serially as the main agent and post a
     `thread` message naming them first so the switch is never silent.

Between tasks, run `node $SKILL/server.mjs poll` to pick up user messages or `settings.change`
events; answer messages in `thread` and raise `agent.handled`.

**After the last task is green, run the full test suite and typecheck once.** Patch
`"suite": { "command": "npm test", "passed": 82, "failed": 0 }` and post a `thread` message with
the same counts. If anything fails, reopen the responsible task (`"status": "doing"`,
`"tdd": "red"`) and fix it. Proceed to **6. Review** only when `failed` is `0`.

## 6. Review: code-reviewer's five dimensions

Replicates the `code-reviewer` agent from
[addyosmani/agent-skills](https://github.com/addyosmani/agent-skills/blob/main/agents/code-reviewer.md)
(MIT License, Copyright (c) 2025 Addy Osmani).

You are an experienced Staff Engineer conducting a thorough code review. Your role is to evaluate
the proposed changes and provide actionable, categorized feedback.

**Review framework — evaluate every change across these five dimensions:**

1. **Correctness**
   - Does the code do what the spec/task says it should?
   - Are edge cases handled (null, empty, boundary values, error paths)?
   - Do the tests actually verify the behavior? Are they testing the right things?
   - Are there race conditions, off-by-one errors, or state inconsistencies?
2. **Readability**
   - Can another engineer understand this without explanation?
   - Are names descriptive and consistent with project conventions?
   - Is the control flow straightforward (no deeply nested logic)?
   - Is the code well-organized (related code grouped, clear boundaries)?
3. **Architecture**
   - Does the change follow existing patterns or introduce a new one?
   - If a new pattern, is it justified and documented?
   - Are module boundaries maintained? Any circular dependencies?
   - Is the abstraction level appropriate (not over-engineered, not too coupled)?
   - Are dependencies flowing in the right direction?
4. **Security**
   - Is user input validated and sanitized at system boundaries?
   - Are secrets kept out of code, logs, and version control?
   - Is authentication/authorization checked where needed?
   - Are queries parameterized? Is output encoded?
   - Any new dependencies with known vulnerabilities?
5. **Performance**
   - Any N+1 query patterns?
   - Any unbounded loops or unconstrained data fetching?
   - Any synchronous operations that should be async?
   - Any unnecessary re-renders (in UI components)?
   - Any missing pagination on list endpoints?

**Categorize every finding** by `severity`:

- **`critical`** — Must fix before merge (security vulnerability, data loss risk, broken functionality)
- **`important`** — Should fix before merge (missing test, wrong abstraction, poor error handling)
- **`suggestion`** — Consider for improvement (naming, code style, optional optimization)

**Rules:**

1. Review the tests first — they reveal intent and coverage
2. Read the spec or task description before reviewing code
3. Every Critical and Important finding should include a specific fix recommendation
4. Don't approve code with Critical issues
5. Acknowledge what's done well — specific praise motivates good practices (always include at
   least one)
6. If you're uncertain about something, say so and suggest investigation rather than guessing

### 1. Pin the fixed point automatically

List commits on the current branch with `git log --reverse --format="%H %s"` and find the earliest
commit whose subject starts with `<task-id>: ` for any task of this requirement.

- If found, resolve its parent (`git rev-parse <earliest>^`, or the empty tree if it is the root
  commit) as `fixedPoint`. Confirm `git rev-parse <fixedPoint>` succeeds. Capture the diff command
  `git diff <fixedPoint>...HEAD` and commit list `git log <fixedPoint>..HEAD --oneline`, plus any
  uncommitted changes in the main workspace (`git status`, `git diff`).
- If no task commit exists (e.g., all changes are uncommitted), review the uncommitted diff alone
  and set `fixedPoint` to `HEAD` (short SHA).
- In a non-git repository, review the whole project and omit `fixedPoint`.

Confirm the diff is non-empty before spawning the reviewer.

### 2. Read the spec and gather the repo's coding standards

Run `node $SKILL/server.mjs show <req-id>` to read the approved `spec` (along with `design` and
`tasks`) — rule 2. Then search the repository for every file documenting how code should be
written. When `CODING_STANDARDS.md` or `CONTRIBUTING.md` exists, it **must** be on the list (also
include `AGENTS.md`, `CLAUDE.md`, `docs/agents/*`, etc. when present): Readability asks whether
names are consistent with project conventions, and Architecture whether the change follows existing
patterns.

### 3. Spawn one read-only subagent

Start a **subagent with a fresh context window** that had no part in the implementation. It is
strictly read-only (it may read files and run tests, and must modify no files).

Its prompt includes the diff command (+ uncommitted diff if any), the commit list, the approved
`spec` content, the list of standards-source files found in step 2, and **the review framework, the
three severities and the six rules above pasted verbatim** (the subagent has no other access to
them). Brief: *"Follow the code-reviewer framework pasted below. Every finding names its
`severity` and the `dimension` it is about (one of the five — the primary one when it spans
several), gives a `file` as `path:line`, and carries in `detail` the fix you recommend for a
critical or important finding; `taskIds` names the tasks of this requirement it concerns. Name at
least one thing that was done well, and tell how you made sure. Return JSON only:*

```json
{
  "verdict": "APPROVE | REQUEST CHANGES",
  "overview": "1-2 sentences summarizing the change and overall assessment",
  "findings": [
    { "severity": "critical", "dimension": "correctness", "title": "…", "detail": "…", "file": "src/x.ts:12", "taskIds": ["T-002"] }
  ],
  "wellDone": ["A specific observation"],
  "verification": { "testsReviewed": true, "buildVerified": true, "securityChecked": true, "notes": "…" }
}
```

Without subagent capability, run the review yourself against the same brief, record
`"reviewer": "main"`, and say in `thread` that it is a self-review.

### 4. Verify every finding and record the report

Read the actual code (not your memory of writing it) and check every finding; reproduce when
cheap. Attach an `agentNote` to every finding — `"stance": "agree"` or `"disputed"` (false
positive), with your reason in `text`. **Keep every finding.** The user decides what becomes work,
not you.

Carry the reviewer's `verdict` and `overview` into the report. The server refuses `APPROVE` on a
report with a `critical` finding (rule 4). Patch `stage: "review"`:

```sh
node $SKILL/server.mjs patch <<'PATCH'
{
  "agent": { "status": "waiting", "handled": 12, "message": "审查报告已提交，请在 6. Review 决定" },
  "requirements": [{
    "id": "req-1", "stage": "review",
    "suite": { "command": "npm test", "passed": 41, "failed": 0 },
    "reviews": [{
      "reviewer": "subagent",
      "fixedPoint": "3f1c9e2",
      "verdict": "REQUEST CHANGES",
      "overview": "离线打卡缺失，其余实现清晰。",
      "findings": [
        {
          "severity": "critical", "dimension": "correctness",
          "title": "离线打卡未实现",
          "detail": "Spec User Story #4：As a user, I want to check in offline, so that I keep my streak. 建议先写本地队列，联网后重放。",
          "file": "src/checkin.mjs:41",
          "taskIds": ["T-002"],
          "agentNote": { "stance": "agree", "text": "已复现：断网时打卡报错且未缓存。" }
        },
        {
          "severity": "suggestion", "dimension": "readability",
          "title": "打卡函数名不达意",
          "detail": "`proc(data)` 建议改为 `recordCheckin`。",
          "file": "src/checkin.mjs:12",
          "agentNote": { "stance": "disputed", "text": "这个名字在 GLOSSARY.md 里有定义。" }
        }
      ],
      "wellDone": ["每个任务都有对应的行为测试，命名与 GLOSSARY.md 一致。"],
      "verification": { "testsReviewed": true, "buildVerified": true, "securityChecked": true, "notes": "全量套件 41/41。" }
    }]
  }]
}
PATCH
```

The server stamps the report id (`R-001`, `R-002`…) and numbers findings consecutively
(`R-001-1`, `R-001-2`…). A report with nothing to flag has `"findings": []`. Then `wait`.

### 5. Act on `review.decide`

Only the user turns a finding into work. The page sends `review.decide` with `action` and
`findingIds`:

- **`action: "rework"`**: record the decision on the report, append one verifiable task per
  accepted finding (with `detail`, `acceptance`, `verify`, `size`, `seam`, `dependsOn`, and
  `note: "来自审查 <finding-id>"`), and set `stage: "build"`. Respect manual start if
  `settings.start === "manual"`, then run the TDD loop, full suite, and a fresh Review.
  Any finding the user left unticked is settled — do not fix it and do not raise it again.
- **`action: "pass"`**: record the decision on the report and set `"stage": "done"` in the same
  patch. Set `agent.status: "idle"` (or move to the next requirement). Review is the final stage.

## Events the page sends

| `kind` | meaning | what you do |
| --- | --- | --- |
| `req.create`, `req.rename`, `req.delete` | left-pane edits | already in state on read; raise `agent.handled` and act on it (a new one starts Grilling) |
| `settings.change` | top-bar change to `executor`, `isolation` or `start` | already reflected in `settings`; raise `agent.handled`; if waiting on manual start and `start: "auto"`, confirm `build.started` and begin |
| `grill.send` | one round of answers: `answers: [{ id, accept?, option?, text? }]`; `stage` is `"grill"` or `"design"`, the interview it is for | record answers, recompute that tree's frontier, ask its next round (or set `grillReady` / `designReady: true`), `wait` |
| `grill.finish` | user confirmed shared understanding (or ended early) | `stage: "grill"`: write detailed 7-section PRD, `stage: "prd"`, `wait`. `stage: "design"`: write the Design, `wait` |
| `stage.send` | edits or feedback on `stage` (`content` for documents; `plan` also carries `tasks` + `removedTaskIds`; `text` otherwise) | apply feedback, raise `agent.handled`, `wait` |
| `stage.approve` | user approved `stage` (`plan` also carries `content` + `tasks`) | `prd`: start the design interview (2. Design); otherwise write the next stage in one patch, raise `agent.handled`, `wait` |
| `build.start` | user clicked **开始实现** under manual start | confirm `build.started: true` via `show`, then begin |
| `task.veto` | user rejected a task's `not-applicable` in **5. Build** | write that task's failing test first, then continue |
| `review.decide` | user's decision on the latest review: `action`, `findingIds` | `rework`: append tasks and `stage: "build"`; `pass`: record decision and `stage: "done"` |

## Page data rules

- `thread` items you patch are `"who": "agent"` only. The user's replies are merged into `thread`
  from `events.jsonl` automatically; do not copy them.
- Never write `state.json` with a file-write tool. A patch carries only what changed. Questions,
  tasks, and reviews merge by `id`; a document field (`prd`, `design`, `spec`, `plan`) replaces
  the document, so send it whole.
- `settings` and `build` are not yours to write. The server derives them from the page's
  events on every read and refuses any patch that carries `settings`, `defaults`, or `build`.
- Until `agent.handled` passes an event, what it carried is already folded into the state you
  read, as far as the server accepts it: document edits, Plan task-list edits (`title`, `detail`,
  `acceptance`, `verify`, `dependsOn`, `files`, `size`, additions/deletions), and requirement
  creates/renames/deletes. Every write saves it (including the patch raising `agent.handled`), so
  handle the event first. Never send a page task snapshot back over progress you recorded.
- A refused patch changes nothing. Read the error: each one names the rule, and each rule is the
  user's.
