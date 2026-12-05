---
name: happy-code
description: Local-first Agent ↔ HTML live collaboration workbench. Walks a requirement through seven stages — Grilling (design-tree interview), detailed PRD, engineering Design, to-spec Spec, Plan (phased task breakdown), TDD Implement, and two-axis Review (Standards + Spec) — with global top-bar settings for executor and manual/auto start. Runs per-project with zero install and zero backend dependencies.
---

# happy-code

`$SKILL` is the folder holding this file. Everything is plain Node.js with **zero install** and
**per-project data**:

- `<project>/.happy-code/state.json` — **yours alone**: only your `patch` writes it. Until you
  have handled the page's events, it already carries their edits (see "Page data rules").
- `<project>/.happy-code/events.jsonl` — **the HTML page's alone** (one JSON line per user action).

If the project uses git, make sure `.happy-code/` is ignored before the first commit.

## The pipeline

Each requirement walks seven stages. The page has one tab per stage, and opens the tab of the
stage you set. Every document is Markdown in the field named in the table, and all artifacts live
in `.happy-code/state.json` — never create external issues or `tasks/plan.md` / `tasks/todo.md`
files in the project workspace.

| Tab | Stage | Field | What it is | Who moves on |
| --- | --- | --- | --- | --- |
| 0. Grilling | `grill` | `questions` | design-tree interview worked in rounds over the full frontier | the user confirms shared understanding (**确认共识，生成 PRD**) |
| 1. PRD | `prd` | `prd` | detailed product requirements across 7 sections, no code | the user approves |
| 2. Design | `design` | `design` | engineering design: stack, architecture, structure, data model, API, component tree, test seams | the user approves |
| 3. Spec | `spec` | `spec` | synthesis of Grilling + PRD + Design in the `to-spec` template | the user approves |
| 4. Plan | `plan` | `plan` + `tasks` | read-only plan overview + small, verifiable, vertically sliced tasks with acceptance criteria & dependencies | the user approves |
| 5. Implement | `implement` | `tasks` | test-first (`tdd`) at pre-agreed seams; main agent serial (commit per task), subagents parallel up to 3 in git worktrees | you, when all tasks and full suite are green |
| 6. Review | `review` | `reviews` | two-axis parallel review (**Standards** + **Spec**); you verify every finding with `agentNote` and keep them all | the user: rework, or **通过并完成** (`done`) |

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
**design tree**: every decision branches into the decisions that hang off it.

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
is already folded into state on read. Write the next stage's document and set `stage` in one
`patch`, raising `agent.handled`, then `wait`.

## 2. Design: engineering design & test seams

Design is **engineering design** — not UI/UX mockups. Before writing it, explore the repository
and read `GLOSSARY.md` and `docs/adr/` if they exist (use their domain vocabulary and respect
existing ADRs; do not create them automatically).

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

**Choosing test seams** (following `to-spec` step 2):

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

The seams approved with Design are the **only** places tests may be written during Implement.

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
**批准 Plan 并进入 Implement**.

## Global settings and manual start

The top bar of the page holds two **project-wide settings** that apply to every requirement:

- **`settings.executor`** — `"main"` or `"subagent"`. Defaults to `"main"`.
- **`settings.start`** — `"auto"` or `"manual"`. Defaults to `"auto"`.

Changes arrive immediately as `settings.change` events and are derived by the server on every
read. **Both `settings` and per-requirement `implement` (`{ started, enteredAfter }`) are the
server's.** A patch carrying `settings`, `defaults`, or `implement` is refused whole. Always read
`settings` and `implement` via `show <req-id>` before moving tasks.

- **Switching `executor`** affects tasks started *after* the switch; any task already `doing`
  finishes where it is. Tasks marked `redo: true` after a subagent failure are always redone
  serially by the main agent.
- **Switching `start`** never interrupts an active round of Implement:
  - The mode in force at the moment a requirement enters `implement` governs that round.
  - Under `"manual"`, `implement.started` is `false` until the user clicks **开始实现**
    (`implement.start`) — or switches the top bar back to `"auto"`, which counts as starting the
    round.
  - While `implement.started === false`, **no task may leave `todo`** (any patch or `dispatch`
    that tries is refused). Set `stage: "implement"`, set `agent.status: "waiting"`, post in
    `thread` that you are waiting for **开始实现**, and `wait`. When `implement.start` (or
    `settings.change` with `start: "auto"`) arrives, confirm `implement.started === true` via
    `show` and begin.
  - Switching to `"manual"` while a round is already running takes effect on the *next* entry into
    Implement (such as Review rework or another requirement). Re-entering Implement after Review
    always resets `enteredAfter`, so `"manual"` waits for a fresh click every round.

## 5. Implement: TDD at pre-agreed seams

Read `show <req-id>` for `settings.executor` and `implement.started`. Read `GLOSSARY.md` and
respect `docs/adr/` so names and interfaces match the domain language.

Main-agent tasks run **one at a time, in dependency order**. `subagent` tasks follow the dispatch
and parallelism rules below.

**The TDD loop, one vertical slice at a time** (following `implement` and `tdd`):

1. `patch` the task to `"status": "doing"` (and `"by": "main"` for main-agent tasks).
2. **Red.** Write one failing test at its approved seam from Design and run that single test file.
   It must fail, and for the reason you expect. Then `patch` `"tdd": "red"`.
3. **Green.** Write the least code that makes the test pass; run the single test file and
   typecheck regularly. Then `patch` `"tdd": "green"`.
4. Repeat for the next vertical slice (tracer bullet) of the same task. Never write all tests
   first and all implementation second.
5. Verify every `acceptance` item and `verify` step, run typechecking, commit the task (see
   below), and `patch` `"status": "done"`.

**Refactoring is not part of the red → green loop.** It belongs to Review.

**What a good test is — and three anti-patterns to avoid:**

- Verify **external behavior** through the public interface at an approved seam so tests survive
  internal refactors.
- One logical assertion per test; name tests after the capability (`user can checkout with valid
  cart`), not the implementation (`checkout calls paymentService`).
- Expected values must come from an independent source of truth (a known literal, worked example,
  or the Spec) — never recomputed the way the code computes them.
- Mock only at system boundaries (external APIs, clock/randomness, or storage when real I/O is
  impractical).
- Avoid:
  - **Implementation-coupled**: mocking internal collaborators, testing private methods, asserting
    call counts/order, or verifying through a side channel (querying the DB directly).
  - **Tautological**: assertions that pass by construction because they mirror the implementation.
  - **Horizontal slicing**: writing all tests upfront before any implementation.

**Unapproved seams:** if a task needs a seam not approved in Design, write no test for it. Propose
it in `thread` with `agent.status: "waiting"` and `wait` for approval first.

**`done` is gated:** `patch` refuses `status: "done"` unless `tdd: "green"`, or
`tdd: "not-applicable"` with a non-empty `tddReason` (genuinely untestable work such as pure
config, styling, or generated code — never write a meaningless test just to pass the gate). If
the user clicks **否决，要求先写测试** (`task.veto`) in **5. Implement**, write the failing test
first and continue through the red → green loop.

**Main-agent commits (one local commit per task):**

- Before starting the first task in Implement, check `git status --porcelain` and note any
  already-dirty files — those are the user's changes.
- When a main-agent task finishes green and typecheck passes, commit it on the current branch with
  message `<task-id>: <title>` (matching `land`).
- Stage and commit **only** the files touched by this task (`git add -- <files>` and
  `git commit -m "<task-id>: <title>" -- <files>`). Never use `git add -A` or `git commit -a`;
  leave anything already in the user's index untouched.
- If a task had to modify a file that was already dirty before Implement started, do **not**
  commit that file; explain it in `thread` and leave it for the user.
- **Never push and never `git stash`.** In a non-git repository, skip committing.

**Dispatching `subagent` tasks (`settings.executor === "subagent"`):**

Never improvise git worktree or merge commands — the server owns them through three subcommands:

1. Run `node $SKILL/server.mjs dispatch <req-id> <task-id>`. It checks preconditions (stage is
   `implement`, task is `todo`, `settings.executor === "subagent"`, `implement.started === true`,
   all `dependsOn` are `done`, git repo has commits), creates branch `happy-code/<req-id>/<task-id>`
   and worktree `.happy-code/worktrees/<req-id>-<task-id>` from `HEAD`, marks the task `doing`
   (`by: "subagent"`, `isolated: true`), and prints `{ worktree, branch, base }`.
2. If Design has a `## worktree 启动` section, run those commands inside `worktree`. If setup
   fails, run `node $SKILL/server.mjs fail <req-id> <task-id>` and leave the task to redo.
3. Spawn a subagent with a fresh, self-contained brief: the task (`title`, `detail`, `acceptance`,
   `verify`, `files`), relevant Spec and Design sections, outputs of completed dependencies, its
   approved test seam, the `worktree` path, and these rules — follow the red → green TDD loop
   above (no implementation-coupled/tautological/horizontal-sliced tests, run typecheck & tests),
   touch nothing outside `worktree`, never touch `.happy-code/`, never push, commit the finished
   change on its branch, leave `worktree` clean, and report back the test command, result, and
   commit SHA.
4. When the subagent returns:
   - On success, run `node $SKILL/server.mjs land <req-id> <task-id> -- <test command>`. It runs
     the tests in `worktree`, squash-merges onto the current branch, runs the tests in the main
     workspace, commits `<task-id>: <title>`, removes the worktree and branch, and marks the task
     `done` (`tdd: "green"`).
   - On failure or timeout, run `node $SKILL/server.mjs fail <req-id> <task-id>`.
   - Exit code `2` from `land` (or `fail`) means the worktree and branch are gone and the task is
     back to `todo` with `redo: true` — leave it for the main agent to redo serially after the
     current parallel batch settles.
   - Exit code `3` from `land` means the user has staged changes or uncommitted edits overlapping
     the merge. Nothing was touched. Stop, post a `thread` message naming the files from stderr,
     set `agent.status: "waiting"`, and `wait`. **Never run `git stash` and never commit the
     user's changes for them.**
   - `Another happy-code command is writing` means another command holds the project lock: wait
     for it to finish and retry.
5. **Parallelism:** independent `subagent` tasks whose dependencies are all `done` may run in
   parallel, up to **3** at a time (or fewer if your environment caps lower). Main-agent tasks and
   `redo: true` tasks always run serially, and never while a subagent is running.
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

## 6. Review: two-axis parallel `code-review`

Review checks the changes along **two deliberately separate axes** so one can never mask the other:

- **Standards**: does the code conform to this repo's documented coding standards and avoid code smells?
- **Spec**: does the code faithfully implement what the approved Spec asked for?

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

Confirm the diff is non-empty before spawning subagents.

### 2. Identify the spec source

Run `node $SKILL/server.mjs show <req-id>` to read the approved `spec` (along with `design` and
`tasks`).

### 3. Identify standards sources and the smell baseline

Search the repository for every file documenting how code should be written. When
`CODING_STANDARDS.md` or `CONTRIBUTING.md` exists, it **must** be on the list (also include
`AGENTS.md`, `CLAUDE.md`, `docs/agents/*`, etc. when present).

On top of documented repo standards, the Standards axis always carries this **12-smell baseline**
(Fowler, *Refactoring*, ch. 3). Two binding rules apply:

- **The repo overrides.** A documented repo standard always wins; where it endorses something the
  baseline would flag, suppress the smell.
- **Always a judgement call.** Every baseline smell is `category: "judgement"` (e.g., "possible
  Feature Envy"), never a hard violation. Skip anything tooling already enforces.

The 12 smells (*what it is* → *how to fix*):

- **Mysterious Name**: a function, variable, or type whose name doesn't reveal what it does or holds. → rename it; if no honest name comes, the design's murky.
- **Duplicated Code**: the same logic shape appears in more than one hunk or file in the change. → extract the shared shape, call it from both.
- **Feature Envy**: a method that reaches into another object's data more than its own. → move the method onto the data it envies.
- **Data Clumps**: the same few fields or params keep travelling together (a type wanting to be born). → bundle them into one type, pass that.
- **Primitive Obsession**: a primitive or string standing in for a domain concept that deserves its own type. → give the concept its own small type.
- **Repeated Switches**: the same `switch`/`if`-cascade on the same type recurs across the change. → replace with polymorphism, or one map both sites share.
- **Shotgun Surgery**: one logical change forces scattered edits across many files in the diff. → gather what changes together into one module.
- **Divergent Change**: one file or module is edited for several unrelated reasons. → split so each module changes for one reason.
- **Speculative Generality**: abstraction, parameters, or hooks added for needs the spec doesn't have. → delete it; inline back until a real need shows.
- **Message Chains**: long `a.b().c().d()` navigation the caller shouldn't depend on. → hide the walk behind one method on the first object.
- **Middle Man**: a class or function that mostly just delegates onward. → cut it, call the real target direct.
- **Refused Bequest**: a subclass or implementer that ignores or overrides most of what it inherits. → drop the inheritance, use composition.

### 4. Spawn both read-only subagents in parallel

Start two **parallel subagents** with fresh context windows that had no part in the implementation.
Both are strictly read-only (they may read files and run tests, and must modify no files):

- **Standards subagent prompt**: include the diff command (+ uncommitted diff if any), commit
  list, the list of standards-source files found in step 3, and **the full 12-smell baseline
  pasted verbatim** (the subagent has no other access to it). Brief: *"Report, per file/hunk,
  (a) every place the diff violates a documented standard (`category: "violation"`, cite file +
  rule); and (b) any baseline smell you spot (`category: "judgement"`, name it and quote the
  hunk). Documented repo standards override the baseline; smells are always judgement calls; skip
  anything tooling enforces. Keep under 400 words. Return JSON only:
  `{ "summary": "…", "findings": [ { "category": "violation" | "judgement", "severity": "high" | "medium" | "low", "title": "…", "detail": "…", "file": "…", "taskIds": ["T-001"] } ] }`."*
- **Spec subagent prompt**: include the diff command (+ uncommitted diff if any), commit list,
  and the approved `spec` content. Brief: *"Report: (a) requirements the spec asked for that are
  missing or partial (`category: "missing"`); (b) behavior in the diff that wasn't asked for /
  scope creep (`category: "creep"`); (c) requirements that look implemented but where the
  implementation is wrong (`category: "wrong"`). Quote the spec line for each finding. Keep under
  400 words. Return JSON only:
  `{ "summary": "…", "findings": [ { "category": "missing" | "creep" | "wrong", "severity": "high" | "medium" | "low", "title": "…", "detail": "…", "file": "…", "taskIds": ["T-001"] } ] }`."*

Without subagent capability, run both axes yourself separately against the same briefs, record
`"reviewer": "main"`, and say in `thread` that it is a self-review.

### 5. Verify every finding and record both axes separately

Read the actual code (not your memory of writing it) and check every finding on both axes;
reproduce when cheap. Attach an `agentNote` to every finding — `"stance": "agree"` or
`"disputed"` (false positive), with your reason in `text`. **Keep every finding.** The user
decides what becomes work, not you.

Do **not** merge or rerank findings across axes. Write each axis's `summary` as a concise roll-up
for that axis (total findings and its worst issue, if any), and patch `stage: "review"`:

```sh
node $SKILL/server.mjs patch <<'PATCH'
{
  "agent": { "status": "waiting", "handled": 12, "message": "双轴审查报告已提交，请在 6. Review 决定" },
  "requirements": [{
    "id": "req-1", "stage": "review",
    "suite": { "command": "npm test", "passed": 41, "failed": 0 },
    "reviews": [{
      "reviewer": "subagent",
      "fixedPoint": "3f1c9e2",
      "standards": {
        "summary": "共 1 条判断建议，无规范硬违规。",
        "findings": [
          {
            "category": "judgement", "severity": "low",
            "title": "打卡函数名不达意",
            "detail": "可能的 Mysterious Name：`proc(data)`。",
            "file": "src/checkin.mjs",
            "agentNote": { "stance": "agree", "text": "可改为 recordCheckin，使意图更清楚。" }
          }
        ]
      },
      "spec": {
        "summary": "共 1 条缺失（最严重：离线打卡未实现）。",
        "findings": [
          {
            "category": "missing", "severity": "high",
            "title": "离线打卡未实现",
            "detail": "Spec User Story #4：As a user, I want to check in offline, so that I keep my streak.",
            "taskIds": ["T-002"],
            "agentNote": { "stance": "agree", "text": "已复现：断网时打卡报错且未缓存。" }
          }
        ]
      }
    }]
  }]
}
PATCH
```

The server stamps the report id (`R-001`, `R-002`…) and numbers findings consecutively across
both axes (`R-001-1`, `R-001-2`…). A clean axis has `"findings": []`. Then `wait`.

### 6. Act on `review.decide`

Only the user turns a finding into work. The page sends `review.decide` with `action` and
`findingIds`:

- **`action: "rework"`**: record the decision on the report, append one verifiable task per
  accepted finding (with `detail`, `acceptance`, `verify`, `size`, `seam`, `dependsOn`, and
  `note: "来自审查 <finding-id>"`), and set `stage: "implement"`. Respect manual start if
  `settings.start === "manual"`, then run the TDD loop, full suite, and a fresh two-axis Review.
  Any finding the user left unticked is settled — do not fix it and do not raise it again.
- **`action: "pass"`**: record the decision on the report and set `"stage": "done"` in the same
  patch. Set `agent.status: "idle"` (or move to the next requirement). Review is the final stage.

## Events the page sends

| `kind` | meaning | what you do |
| --- | --- | --- |
| `req.create`, `req.rename`, `req.delete` | left-pane edits | already in state on read; raise `agent.handled` and act on it (a new one starts Grilling) |
| `settings.change` | top-bar change to `executor` or `start` | already reflected in `settings`; raise `agent.handled`; if waiting on manual start and `start: "auto"`, confirm `implement.started` and begin |
| `grill.send` | one round of answers: `answers: [{ id, accept?, option?, text? }]` | record answers, recompute frontier, ask next round (or set `grillReady: true`), `wait` |
| `grill.finish` | user confirmed shared understanding (or ended early) | write detailed 7-section PRD, `stage: "prd"`, `wait` |
| `stage.send` | edits or feedback on `stage` (`content` for documents; `plan` also carries `tasks` + `removedTaskIds`; `text` otherwise) | apply feedback, raise `agent.handled`, `wait` |
| `stage.approve` | user approved `stage` (`plan` also carries `content` + `tasks`) | write the next stage in one patch, raise `agent.handled`, `wait` |
| `implement.start` | user clicked **开始实现** under manual start | confirm `implement.started: true` via `show`, then begin |
| `task.veto` | user rejected a task's `not-applicable` in **5. Implement** | write that task's failing test first, then continue |
| `review.decide` | user's decision on the latest review: `action`, `findingIds` | `rework`: append tasks and `stage: "implement"`; `pass`: record decision and `stage: "done"` |

## Page data rules

- `thread` items you patch are `"who": "agent"` only. The user's replies are merged into `thread`
  from `events.jsonl` automatically; do not copy them.
- Never write `state.json` with a file-write tool. A patch carries only what changed. Questions,
  tasks, and reviews merge by `id`; a document field (`prd`, `design`, `spec`, `plan`) replaces
  the document, so send it whole.
- `settings` and `implement` are not yours to write. The server derives them from the page's
  events on every read and refuses any patch that carries `settings`, `defaults`, or `implement`.
- Until `agent.handled` passes an event, what it carried is already folded into the state you
  read, as far as the server accepts it: document edits, Plan task-list edits (`title`, `detail`,
  `acceptance`, `verify`, `dependsOn`, `files`, `size`, additions/deletions), and requirement
  creates/renames/deletes. Every write saves it (including the patch raising `agent.handled`), so
  handle the event first. Never send a page task snapshot back over progress you recorded.
- A refused patch changes nothing. Read the error: each one names the rule, and each rule is the
  user's.
