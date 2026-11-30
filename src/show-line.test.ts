import { expect, test } from "bun:test";
import { showEventLines, isSummaryBranchEvent } from "./show-line";

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");
const TODO = "11111111-2222-3333-4444-555555555555";
const API = "https://api.todofor.ai";

test("a new show prints as one line with its own page link", () => {
  const lines = showEventLines("todo:new_message_created", { todoId: TODO, blocks: [{ type: "show", id: "b1", alias: "dash", title: "Deploy\nstatus" }] }, API);
  expect(lines.map(strip)).toEqual([`\u25c6 show Deploy status  https://todofor.ai/a/${TODO}/dash`]);
});

test("re-showing an alias (BLOCK_UPDATE type=show) prints too; local backend links the local frontend", () => {
  const lines = showEventLines("BLOCK_UPDATE", { todoId: TODO, blockId: "b1", updates: { type: "show", alias: "dash" } }, "http://localhost:4000");
  expect(lines.map(strip)).toEqual([`\u25c6 show dash  http://localhost:3000/a/${TODO}/dash`]);
});

test("the summary branch's show is labelled, other messages print nothing", () => {
  const p = { todoId: TODO, parentBlockId: "turn-summary:m1", blocks: [{ type: "show", id: "b2" }] };
  expect(strip(showEventLines("todo:new_message_created", p, API)[0])).toBe(`\u25c6 Visual summary  https://todofor.ai/a/${TODO}/b2`);
  expect(showEventLines("todo:new_message_created", { todoId: TODO, blocks: [{ type: "text", id: "t" }] }, API)).toEqual([]);
});

test("branch rows stay hidden, also their later id-only updates", () => {
  expect(isSummaryBranchEvent({ todoId: TODO, blockId: "x", parentBlockId: "turn-summary:m1" })).toBe(true);
  expect(isSummaryBranchEvent({ todoId: TODO, blockId: "x", updates: { status: "COMPLETED" } })).toBe(true);
  expect(isSummaryBranchEvent({ todoId: TODO, blockId: "y", updates: {} })).toBe(false);
});
