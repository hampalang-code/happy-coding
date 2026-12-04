---
name: happy-code
description: Local-first Agent ↔ HTML live collaboration workbench. A multi-round grill-with-ui style interview comes first, then PRD, design, Spec, Plan, an ordered task list, test-first implementation, a review, and a converge loop that ends in a convergence report. The user reviews every stage in the HTML page. Runs per-project with zero install and zero backend dependencies.
---

# happy-code

`$SKILL` is the folder holding this file. Everything is plain Node.js with **zero install** and
**per-project data**:

- `<project>/.happy-code/state.json` — **yours alone**: only your `patch` writes it. Until you
  have handled the page's events, it already carries their edits (see "Page data rules").
- `<project>/.happy-code/events.jsonl` — **the HTML page's alone** (one JSON line per user action).

If the project uses git, make sure `.happy-code/` is ignored before the first commit.

## The pipeline

Each requirement walks nine stages. The page has one tab per stage, and opens the tab of the
stage you set. Every document is Markdown in the field named in the table.

| Tab | Stage | Field | What it is | Who moves on |
| --- | --- | --- | --- | --- |
| 0. 访谈 | `grill` | `questions` | multi-round interview, like grill-with-ui | the user clicks **确认并生成 PRD** |
| 1. PRD | `prd` | `prd` | for people: what problem, for whom, to what end | the user approves |
| 2. 设计 | `design` | `design` | for people: what they see and flow through | the user approves |
| 3. Spec | `spec` | `spec` | what and why. No technology | the user approves |
| 4. Plan | `plan` | `plan` | how: stack, architecture, data, API, components, test seams | the user approves |
| 5. Task | `tasks` | `tasks` | ordered, independent units derived from the Plan | the user approves |
| 6. Implement | `implement` | `tasks` | test-first, behind a checklist gate; main agent serial, subagents parallel up to 3 | you, when everything is green |
| 7. Review | `review` | `reviews` | a review subagent checks the code against Spec and Plan; you verify each finding and keep them all | the user: rework, or pass |
| 8. Converge | `converge` | `convergeReports` | a review subagent checks the codebase against Spec, Plan and tasks; you verify each gap; loop until Converged | you, then the user's **确认完成** |

The user reacts in the page; you block in `wait` whenever the next move is theirs.

## Start

1. **Start or reuse the project-local server** and give the URL to the user:
   ```sh
   node $SKILL/server.mjs ensure
   ```
2. **Create the requirement at `stage: "grill"`** with round 1 of the interview.
3. **Wait for the user**:
   ```sh
   node $SKILL/server.mjs wait --message "请先在 0. 访谈 中回答第一轮问题"
   ```
   `wait` blocks until the page has new events, then prints `{ events, latest, handledThrough }`.
   A `WAIT_TIMEOUT` means the user has not replied yet: set `agent.status` back to
   `waiting` and `wait` again. It is not an answer, and the turn is not finished.
4. **Answer in one `patch`**: apply the event, write what it unlocks, and set
   `agent.handled` to the returned `handledThrough`. Then `wait` again.

Before you patch a requirement you have not just read, run `node $SKILL/server.mjs show req-1`:
the requirement as the page sees it, with the user's messages merged into `thread`.

## The interview is multi-round

It is a **design tree worked in rounds**, exactly like grill-with-ui. It is never a
single questionnaire.

- **A round asks up to 3 mutually independent questions.** A question that depends on an
  answer you have not heard is asked alone, in the next round. Ids `q1…qN`, `"round": n`.
  Each question has `options` and a `rec` whose `why` names its weakest point.
- **After every `grill.send`: answer, then recompute the frontier.** In one `patch`,
  set `agent.handled` to the returned `handledThrough`; mark each answered question
  `"status": "answered"` and store its `"answer": { "option", "text" }`; then write the
  questions those answers unlock as new ids with `"round": n + 1`. Set
  `agent.status: "waiting"` and `wait` again.
- **Never stop after one round.** If anything material is still undecided, it is a
  question, not an assumption. Going from round 1 straight to the PRD is the one mistake
  to avoid.
- **A question is settled only by the user.** Never mark a question answered on their
  behalf or invent an answer. A question they skipped stays open: ask it again next round,
  rephrased, or turn it into an explicit assumption at the end.
- **Converge, then say so.** When the frontier is empty (every branch visited, nothing
  silently assumed), patch `"grillReady": true` with the last round's answers and say in
  `agent.message` that the user can click **确认并生成 PRD**. Until then the page keeps
  the finish button as a low-key **提前生成 PRD**.
- **On `grill.finish`, converged or early, write the PRD** (next section). Each
  still-open question becomes an explicit `假设：…` line.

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
          "rec": { "option": "A", "why": "首版是单人工具，社交功能会拖慢核心闭环。" } } ],
      "thread": [ { "who": "agent", "stage": "grill", "text": "已提出第一轮问题，请在页面点选并发送。" } ] }
  ]
}
PATCH
```

## Every document comes with a review checklist

PRD, 设计, Spec, Plan and the task list each carry **3–6 checklist items** in the same
patch that writes the document. An item is a decision the user could disagree with, phrased
so that a tick means "yes, that is what I want":

```json
"checklist": [
  { "id": "c-spec-2", "stage": "spec", "text": "验收标准 3 要求离线也能打卡，这是你要的吗？" }
]
```

- Ids are yours; prefix them with the stage. Items merge by id.
- **Only the user ticks.** A patch that sets `checked` is refused. The tick is recorded by
  the page itself and folded into the state: it never reaches you as an event, so read
  `checked` from `show`.
- **Approving with open items only warns.** The user may approve a document with unticked
  items. Do not treat that as silence: carry the open items into the next checklist, or ask.
- **Implement is gated.** While any item is unticked and unanswered, the server refuses
  `stage: "implement"` (and any other patch that touches the requirement at that stage).
  See "The checklist gate".

Write the documents in the user's language.

**1. PRD** is for people who will not read code. Background; target users; the problem;
goals with a success metric each; scope; non-goals; assumptions from unanswered questions.

**2. 设计** is what the user sees and flows through. Information architecture; screens and
flows; key interactions; visual direction. It names no technology.

**3. Spec** says what to build and why, and nothing about how (the shape of `to-spec`):
problem statement; the solution from the user's point of view; user stories as
`As a <role>, I want <capability>, so that <benefit>`; acceptance criteria, one line each,
each independently verifiable; out of scope. A Spec that names a framework, a library or a
data store has leaked: move it to the Plan.

**4. Plan** says how: tech stack and versions; architecture and how the modules connect;
data model; API and contracts; component tree. Its implementation and test decisions are
the user's to approve here, not the Spec's.

**The plan fixes where tests may be written.** The Plan ends with a `## 测试缝` section,
one entry per seam. Each entry names the public interface, what its tests catch, what they
miss, and the command that runs that one test file:

```markdown
## 测试缝

- **结算** `checkout(cart, paymentMethod)`：测金额与订单状态；测不到支付网关本身。运行：`node --test test/checkout.test.mjs`
- **导出** `exportCsv(requirements)`：测表头与转义；测不到大列表性能。运行：`node --test test/export.test.mjs`
```

The user edits this section and approves it with the Plan. The approved seams are the only
places a test may be written.

If a fresh git worktree needs setup before tests can run (installing dependencies, copying a
local env file), add a `## worktree 启动` section right after `## 测试缝` listing those
commands. Omit it when a worktree works as-is.

```sh
node $SKILL/server.mjs patch <<'PATCH'
{
  "agent": { "status": "waiting", "handled": 5, "message": "PRD 已写好，请在 1. PRD 审阅" },
  "requirements": [{
    "id": "req-1", "stage": "prd",
    "prd": "## 背景\n…",
    "checklist": [
      { "id": "c-prd-1", "stage": "prd", "text": "首版只做单人使用，不含社交与排行榜" },
      { "id": "c-prd-2", "stage": "prd", "text": "成功指标是「连续打卡 7 天」，这是你在意的指标" }
    ],
    "thread": [{ "who": "agent", "stage": "prd", "text": "PRD 初稿已写好，请审阅并勾选清单。" }]
  }]
}
PATCH
```

On `stage.approve` for a document, apply the `content` the page sends if it differs from
what you stored, then write the next document with its checklist and its `stage` in one
patch.

## 5. Task: derive the list from the Plan

When the Plan is approved, derive the tasks from it. A task is one independently
executable unit with one seam:

```json
"tasks": [
  { "id": "T-001", "title": "习惯存储：读写 habits.json", "seam": "存储", "note": "Plan §数据模型" },
  { "id": "T-002", "title": "打卡：记录一次完成", "seam": "打卡", "dependsOn": ["T-001"] },
  { "id": "T-003", "title": "今日列表：显示今天要打卡的习惯", "seam": "今日列表", "dependsOn": ["T-001"] }
]
```

- List them in the order they can run. `dependsOn` names tasks of the same requirement;
  a dependency that does not exist, or a cycle, is refused.
- `status` is `todo`, `doing` or `done`.
- **Tasks merge by id.** An entry with a known id changes only the fields it names
  (`{ "id": "T-002", "status": "doing" }`); an unknown id is appended and needs a title;
  `{ "id": "T-003", "delete": true }` removes one. A dependency on a removed task is refused.
- The user adjusts titles, status and dependencies in the **5. Task** tab. Those events
  carry `tasks` (the whole list as they see it) and `removedTaskIds`. The list's shape —
  which tasks exist, their titles, dependencies and assignees — is already in the state
  when you read it, and the patch that raises `agent.handled` saves it. What is yours is the
  status the user set: send `{ "id": "T-002", "status": "doing" }` for those tasks, and for
  nothing else. Never send the whole list back: it is the page's snapshot, and it would set
  back the progress you recorded since.
- **The user also picks who implements, and when it starts.** The tab has an 执行者 and a 批准后
  option above its buttons for the whole requirement, and an executor on each task row. The
  events carry them as `executor`, `start`, and `assignee` inside `tasks`. See "Who implements
  a task" and "A manual start waits for the user".
- Set `stage: "tasks"` with the list and its checklist, `agent.status: "waiting"`, and
  `wait` for **批准任务清单并进入 Implement**.

## The checklist gate

Before you set `stage: "implement"`, read the checklist in `show`. An item that is neither
ticked nor answered is an open question:

1. Do not implement. Set `agent.status: "waiting"` and an `agent.message` that names the
   open items and points at **6. Implement**; post the same as a `thread` message; `wait`.
2. The user ticks the item, or answers it in the **6. Implement** tab, which arrives as
   `checklist.answer` with `itemId` and `text`.
3. Record their words: `{ "id": "c-spec-2", "resolved": "<their answer>" }`. Set
   `agent.handled`. If their answer changes the Spec, Plan or tasks, change them first.
4. When nothing is open, set `stage: "implement"`. Then, before the first task, see "A manual
   start waits for the user".

Never tick on the user's behalf, and never write `resolved` with your own assumption.

## Who implements a task

The user chooses; you read. The choice reaches you as data in the state:

- **`implement.executor`** on a requirement is its default executor, `main` or `subagent`.
  The server derives it from that requirement's latest approval or sync of the task list
  (`stage.approve` or `stage.send` with `stage: "tasks"`), or `implement.start`, that carries
  an `executor`. A requirement with no choice of its own follows the latest choice made before it
  was created, so a new one starts on what the user picked last; with no choice before it at all
  it is `main`. `defaults.executor` is the latest choice anywhere, the one the page offers next;
  `show` prints it beside the requirement.
- **`assignee`** on a task overrides the default for that task alone. No `assignee` means
  "follow the default". It is part of the list's shape, so it is already in the state when you
  read it; a patch with `assignee: null` drops it again.
- **Both are the server's.** A patch that carries `implement` or `defaults` is refused whole.
  Read the executor with `show` before you set the first task to `doing`.

**Dispatching a `subagent` task.** Never improvise git worktree or merge commands: the
server owns them through three subcommands:

1. Run `node $SKILL/server.mjs dispatch <req-id> <task-id>`. It checks the preconditions,
   creates a branch and worktree from `HEAD`, marks the task `doing` (`by: "subagent"`,
   `isolated: true`), and prints `{ worktree, branch, base }`.
2. If the Plan has a `## worktree 启动` section, run those commands inside `worktree`. If
   setup fails, run `node $SKILL/server.mjs fail <req-id> <task-id>` and leave the task to
   redo.
3. Spawn a subagent with a self-contained brief: the task, the relevant Spec and Plan
   sections, outputs of completed dependencies it builds on, its approved test seam, the
   `worktree` path, these rules — work test-first (red then green), touch nothing outside
   `worktree`, never touch `.happy-code/` state files, never push, commit the finished change
   on its branch, and leave `worktree` clean — and ask it to report back the test command and
   result plus the commit SHA.
4. When the subagent returns:
   - If it succeeded, run `node $SKILL/server.mjs land <req-id> <task-id> -- <test command>`.
     It runs the tests in `worktree`, squash-merges onto the current branch, runs the tests in
     the main workspace, commits `<task-id>: <title>`, removes the worktree and branch, and
     marks the task `done` (`tdd: "green"`).
   - If the subagent failed or timed out, run `node $SKILL/server.mjs fail <req-id> <task-id>`.
   - Exit code `2` from `land` (or `fail`) means the worktree and branch are gone and the task
     is back to `todo` with `redo: true`. Leave it for the main agent to redo serially after
     the current batch finishes.
   - Exit code `3` from `land` means the user has staged changes or uncommitted edits that
     overlap the merge. Nothing was touched. Stop, post a `thread` message naming the files
     from stderr, set `agent.status: "waiting"`, and `wait`. **Never run `git stash` and
     never commit the user's changes for them.**
   - `Another happy-code command is writing` means a command of yours is still running: wait
     for it to finish and run this one again.
5. **Never push.** Only `land` creates a local commit, and only for a `subagent` task.

**Parallelism and ordering.**

- Independent `subagent` tasks whose dependencies are all `done` may run in parallel, up to
  **3** at a time (or fewer if your environment caps subagents lower).
- Main-agent tasks always run serially, one at a time, and never while a subagent is running.
- Tasks marked `redo: true` are redone serially by the main agent after the current parallel
  batch settles.

**Degraded paths.**

- If `dispatch` refuses because the project is not a git repository (or has no commits yet),
  do not create a worktree. Run subagent tasks serially in the main workspace, patching
  `{ id, status: "doing", by: "subagent", isolated: false }`, and tell the user in `thread`.
- If this environment cannot spawn subagents at all, do those tasks yourself serially as the
  main agent, and post a `thread` message naming them before the first one so the switch is
  never silent.

## A manual start waits for the user

`implement.start` on a requirement is `auto` or `manual`, from its latest approval or sync of
the task list that carries a `start`; `auto` when there is none. `implement.started` is derived
too: always with `auto`; with `manual` only once an `implement.start` event came after the
requirement last entered Implement. The server notices every entry, so a re-entry asks for a
fresh start.

**With `start: "manual"` and `started: false`, no task may leave `todo`.** A patch that moves
one is refused with a message saying the requirement is waiting for the user. Never work around
it. Once the checklist gate lets you set `stage: "implement"`:

1. Set `agent.status: "waiting"` and an `agent.message` that says you are waiting for
   **开始实现**; post the same as a `thread` message; `wait`.
2. `implement.start` arrives. Run `show`, confirm `started: true`, and only then move a task.

Setting the stage is free, and it is what makes the page show 等你开始. The user may keep
adjusting the task list meanwhile: handle those events like any other task-list event (see
"5. Task").

The wait comes back every time the requirement re-enters Implement, after a review asks for a
change and after a converge gap adds tasks. Read `implement.started` before the first task of
every round, not only of the first.

## 6. Implement: every task is developed test-first

Main-agent tasks run **one at a time, in dependency order**; `subagent` tasks follow the
dispatch and parallelism rules above.

**The loop, one slice at a time.** For each task:

1. `patch` it to `"status": "doing"`.
2. **Red.** Write one failing test at its seam and run that test file. It must fail, and
   for the reason you expect. Then `patch` `"tdd": "red"`.
3. **Green.** Write the least code that makes it pass and run the file again. Then `patch`
   `"tdd": "green"`.
4. Repeat for the next slice of the same task. Never write all the tests first.
5. When every slice is green, `patch` `"status": "done"`.

```sh
node $SKILL/server.mjs patch <<'PATCH'
{ "requirements": [{ "id": "req-1", "stage": "implement", "tasks": [{ "id": "T-001", "status": "doing" }] }] }
PATCH
```

Refactoring is not part of this loop. It belongs to Review.

**What a test has to be.**

- It checks behaviour through a public interface, and it keeps passing when the code behind
  that interface is refactored.
- One logical assertion per test. The name says what, not how:
  `user can checkout with valid cart`, not `checkout calls paymentService`.
- The expected value comes from an independent source: a known literal, a worked example,
  the spec. Never a value recomputed the way the code computes it.
- Mock only at system boundaries: external APIs, time and randomness, a database or file
  system when a real one is impractical. Never mock your own modules, test private methods,
  assert call counts or order, or verify through a side channel such as querying the
  database directly.

**A seam that is not in the plan.** If a task needs one, write no test for it. Propose it
in the page (a `thread` message and `agent.status: "waiting"`) and `wait`. Test there only
after the user adds or approves it.

**`done` is gated.** `patch` refuses a `done` task unless `"tdd": "green"`, or
`"tdd": "not-applicable"` with a `tddReason`. `not-applicable` is for work that genuinely
cannot start from a test, such as pure configuration, styling, or generated code. Never
write a meaningless test to get past the gate. If the user marks a task done in the page
while it is not green, the server refuses that status — from the page's event and from your
patch alike: say the gate is blocking and ask whether to run the tests or mark it
`not-applicable`.

Between tasks, run `node $SKILL/server.mjs poll` to pick up messages sent while you
worked, and answer them in a `thread` message.

**After the last task is green, run everything once.** Run the whole suite. `patch`
`"suite": { "command": "npm test", "passed": 82, "failed": 0 }` and post a `thread` message
with the same counts. If anything fails, reopen the responsible task (`"status": "doing"`,
`"tdd": "red"`) and fix it. Go on to Review only when `failed` is `0`.

## 7. Review: the code against the Spec and the Plan

**A review subagent reviews; you verify.** Once every task is green and the whole suite
passes, start a subagent that had no part in the implementation, with a brief that stands
on its own:

- **Where to read**: `node $SKILL/server.mjs show <req-id>` prints the Spec, the Plan and
  the task list.
- **What changed**: a range taken from git each time, with nothing to remember. The commits
  `land` made have a message that starts with a task id and `: ` (`T-004: …`). List them with
  `git log --reverse --format="%H %s"` and keep the ones whose subject starts with a task id of
  this requirement; the oldest is the base. The range is `git diff <base>^..HEAD`, plus
  everything uncommitted in the main workspace (`git status`, `git diff`) — your own tasks are
  never committed. With no such commit, the range is the uncommitted changes alone; in a project
  that is not a git repository, it is the whole project. Name the tasks finished since the
  previous report so the subagent looks there first.
- **The rules**: it reads the code and may run tests; it changes no file.
- **What it returns**: JSON and nothing else:
  `{ "summary": "…", "findings": [ { "severity": "high" | "medium" | "low", "title": "…", "detail": "…", "taskIds": ["T-002"] } ] }`.

Read the code, not your memory of writing it, and check every finding: read the code it
names, reproduce it when that is cheap. Give each one an `agentNote` — `agree`, or
`disputed` when it is a false positive — with your reason in `text`. **Keep every finding.**
The user decides what becomes work, not you. Record the report with
`"reviewer": "subagent"` and set `stage: "review"` in the same patch. The server stamps the
report id (`R-001`, `R-002`…) and a finding's id (`R-001-1`…) when you leave it out.

```sh
node $SKILL/server.mjs patch <<'PATCH'
{
  "agent": { "status": "waiting", "handled": 12, "message": "审查报告已提交，请在 7. Review 决定" },
  "requirements": [{
    "id": "req-1", "stage": "review",
    "suite": { "command": "npm test", "passed": 41, "failed": 0 },
    "reviews": [{
      "reviewer": "subagent",
      "summary": "对照 Spec 与 Plan：验收标准 1–4 已实现；今日列表缺少首次打开的引导。",
      "findings": [
        { "severity": "high", "title": "今日列表没有空状态引导", "detail": "Spec 验收标准 5 要求首次打开时显示引导。", "agentNote": { "stance": "agree", "text": "已复现：首次打开是空白页。" } },
        { "severity": "low", "title": "打卡接口没有重复打卡的测试", "detail": "同一天重复打卡应被拒绝，目前没有测试覆盖。", "taskIds": ["T-002"], "agentNote": { "stance": "disputed", "text": "test/habit.test.mjs 已有重复打卡的用例。" } }
      ]
    }]
  }]
}
PATCH
```

`severity` is `high`, `medium` or `low`. A report with nothing wrong is a report with an
empty `findings` array. Then `wait`.

**Without a way to start a subagent**, review the code yourself against the same brief and
record the report with `"reviewer": "main"`. The page shows it as a self-review; say so in a
`thread` message too, so the weaker check is never silent.

**Only the user turns a finding into work.** The page lists the findings with a tick box
each, and the user sends `review.decide`:

- **`action: "rework"`** with the `findingIds` they accepted. Record the decision and
  append one task per accepted finding, then go back to Implement and run those tasks
  through the same test-first loop (after the start wait, see "A manual start waits for the
  user"), the whole suite, and a new Review:
  ```sh
  node $SKILL/server.mjs patch <<'PATCH'
  {
    "agent": { "status": "working", "handled": 13 },
    "requirements": [{
      "id": "req-1", "stage": "implement",
      "reviews": [{ "id": "R-001", "decision": { "action": "rework", "findingIds": ["R-001-1"] } }],
      "tasks": [{ "id": "T-004", "title": "今日列表：空状态引导", "seam": "今日列表", "dependsOn": ["T-003"], "note": "来自审查 R-001-1" }]
    }]
  }
  PATCH
  ```
  A finding they did not tick is settled: do not fix it, and do not raise it again.
- **`action: "pass"`**: record the decision and go to Converge.

## 8. Converge: the codebase against the Spec, the Plan and the tasks

**Converge is a subagent's check too.** Check the repository itself, item by item: each
acceptance criterion in the Spec, each module, table and endpoint in the Plan, each task
green with a test at an approved seam. Start a subagent with the same kind of brief as a
review, and add what a round needs: the previous report's gaps with what was done about
each, the tasks appended since, and the round number (how many not-converged reports there
are). It returns JSON and nothing else:
`{ "verdict": "Converged" | "Not converged", "summary": "…", "gaps": [ { "title": "…", "detail": "…", "taskIds": ["T-005"] } ] }`.
Verify each gap, give each an `agentNote`, keep them all, and record the report with
`"reviewer": "subagent"` and `stage: "converge"` in the same patch. The server stamps the id
(`C-001`, `C-002`…). Without a way to start a subagent, check it yourself, record
`"reviewer": "main"`, and say so in a `thread` message, as for a self-review.

- **`"verdict": "Not converged"`**: each gap becomes a task in the same patch, and `gaps`
  names them in `taskIds`. Set `stage: "implement"` and run them test-first (after the start
  wait, see "A manual start waits for the user"), then the whole suite, a new Review, and
  Converge again. That is the loop.
- **`"verdict": "Converged"`**: keep `stage: "converge"`, set `agent.status: "waiting"`
  and `wait`. The user's **确认完成** arrives as `stage.approve` with stage `converge`:
  set `"stage": "done"`.

```sh
node $SKILL/server.mjs patch <<'PATCH'
{
  "agent": { "status": "waiting", "handled": 15, "message": "收敛报告：已收敛，请确认完成" },
  "requirements": [{
    "id": "req-1", "stage": "converge",
    "convergeReports": [{ "verdict": "Converged", "reviewer": "subagent", "summary": "Spec 的 5 条验收标准、Plan 的 3 个模块、6 个任务全部有通过的测试。", "gaps": [] }]
  }]
}
PATCH
```

**The loop runs on its own at most 3 rounds.** After three reports that are not
Converged, the server refuses `stage: "implement"` and names the round count. That is a
stop, not an error to work around: the same gap coming back three times means a decision is
missing, not code. Set `agent.status: "waiting"` and tell the user what still fails, what
you tried, and what you propose. The page then offers **继续循环**, and their go-ahead
arrives as `converge.continue` with `rounds`. Continue only on it:

```sh
node $SKILL/server.mjs patch <<'PATCH'
{
  "agent": { "status": "working", "handled": 17 },
  "requirements": [{
    "id": "req-1", "stage": "implement",
    "loopApproval": { "note": "<what the user said>", "afterReport": 3 },
    "tasks": [{ "id": "T-007", "title": "…", "seam": "…" }]
  }]
}
PATCH
```

The approval names the number of not-converged rounds so far, so each further round needs
a fresh go-ahead. The reports stay in the page as history; never rewrite or remove one.

## Events the page sends

| `kind` | meaning | what you do |
| --- | --- | --- |
| `req.create`, `req.rename`, `req.delete` | left-pane edits | already in the state you read; raise `agent.handled` and act on it — a new one starts its interview |
| `grill.send` | one round of answers, `answers: [{ id, option?, text? }]` | answer, ask the next round, `wait` |
| `grill.finish` | the user ended the interview | write the PRD with its checklist, `stage: "prd"`, `wait` |
| `stage.send` | edits or feedback on the stage named in `stage`: `content` for a document, `tasks` + `removedTaskIds` for the list, `text` otherwise; the task list's also carries `executor` and `start` | apply them, set `agent.handled`, `wait` |
| `stage.approve` | the user approved the stage named in `stage`; the task list's also carries `executor`, `start` and `tasks` | write the next stage, or `"done"` on `converge`; set `agent.handled`; `wait` |
| `implement.start` | the user clicked **开始实现** on a manual start; `executor` when they changed it there | confirm `implement.started`, then begin |
| `task.veto` | the user rejected a task's `not-applicable` | write that task's failing test first, then continue |
| `checklist.answer` | the user answered an open checklist item: `itemId`, `text` | record it as `resolved`, then see "The checklist gate" |
| `review.decide` | the user's decision on the latest review: `action`, `findingIds` | rework: new tasks and `stage: "implement"`; pass: `stage: "converge"` |
| `converge.continue` | the user's go-ahead past the loop limit: `rounds` | patch `loopApproval`, continue the loop |

`checklist.toggle` is the page's own: you never receive it, so `wait` stays blocked
through a tick.

## Page data rules

- `thread` items you patch are `"who": "agent"` only. The user's replies are merged into
  the thread from their events automatically; do not copy them.
- Never write `state.json` with a file-write tool. A patch carries only what changed.
  Questions, checklist items, tasks, reviews and converge reports merge by id; a document
  field replaces the document, so send it whole.
- `implement` and `defaults` are not yours to write. The server derives them from the page's
  events on every read, and refuses a patch that carries them.
- Until `agent.handled` passes an event, what it carried is already part of the state you
  read, as far as the server accepts it: the user's edits to documents, the shape of the task
  list, and the requirements they created, renamed and deleted. Every write saves it, the
  patch that raises `agent.handled` included, so deal with the event first. What is yours
  alone is a status the user set on a task, and an edit the server refused and did not fold:
  your patch for it is refused the same way, and that reason is what you tell the user.
- A refused patch changes nothing. Read the error: each one names the rule, and each rule
  is the user's.
