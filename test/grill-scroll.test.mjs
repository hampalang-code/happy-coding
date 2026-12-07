import assert from "node:assert/strict";
import { test } from "node:test";
import { openPage } from "./harness.mjs";

// Long enough that the Grilling pane scrolls in a normal window: the user answers a question
// halfway down the list, not the first one.
const QUESTIONS = Array.from({ length: 14 }, (_, i) => ({
  id: `q${i + 1}`,
  round: i < 7 ? 1 : 2,
  title: `问题 ${i + 1}`,
  body: "这是一段足以撑高卡片的问题正文，用来让 Grilling 面板产生滚动。",
  options: [{ k: "A", text: "选项 A" }, { k: "B", text: "选项 B" }],
  rec: { option: "A", text: "选项 A", why: "因为如此。" },
  deps: [],
}));

test("Grilling：滚到中段采纳推荐后，问题列表停在原处而不是回到第一个问题", async (t) => {
  const ui = await openPage(t, { prefix: "happy-coding-grill-scroll-", activeId: "req-1", requirements: [
    { id: "req-1", title: "滚动复现", stage: "grill", questions: QUESTIONS },
  ] });
  await ui.tabSelected("grill");
  const pane = ui.page.locator("#panel-grill .pane-body");
  const scrollTop = () => pane.evaluate((node) => node.scrollTop);
  await ui.page.evaluate(() => {
    const node = document.querySelector("#panel-grill .pane-body");
    const card = document.querySelector('[data-question-id="q8"]');
    node.scrollTop = card.offsetTop - node.clientHeight / 2;
  });
  const before = await scrollTop();
  assert.ok(before > 0, "问题列表应当已经滚动到中段");

  await ui.page.click('[data-q-accept="q8"]');

  assert.equal(await scrollTop(), before);
});
