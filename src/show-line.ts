/** `show` blocks in the terminal: one line with a link instead of the bytes (HTML can't render here),
 *  and the end-of-turn visual summary branch (agent turn_summary_visual.jl) hidden except its show. */
import { TURN_SUMMARY_PREFIX } from "@shared/fbe";
import { getShowUrl } from "./urls";
import { CYAN, DIM, RESET } from "./colors";

/** Server events that don't mean "the agent is working" (the prompt stays open). */
export const PASSIVE_EVENTS = new Set(["predict:reply_updated"]);

export const isTurnSummary = (payload: any) =>
  typeof payload?.parentBlockId === "string" && payload.parentBlockId.startsWith(TURN_SUMMARY_PREFIX);

// Per todo, for the whole process: a branch block may start under the watch and update under the prompt.
const branchBlocks = new Map<string, Set<string>>();

/** True for any event of the summary branch, incl. later BLOCK_UPDATEs that only carry the blockId. */
export function isSummaryBranchEvent(payload: any): boolean {
  const todoId = payload?.todoId;
  if (!todoId) return false;
  const ids = branchBlocks.get(todoId) ?? new Set<string>();
  branchBlocks.set(todoId, ids);
  if (isTurnSummary(payload)) {
    if (payload.blockId) ids.add(payload.blockId);
    for (const b of payload.blocks ?? []) if (b?.id) ids.add(b.id);
    return true;
  }
  return !!payload.blockId && ids.has(payload.blockId);
}

const oneLine = (s: string) => s.replace(/[\x00-\x1f\x7f]+/g, " ").trim();

function lineFor(block: any, todoId: string, summary: boolean, apiUrl: string): string {
  const title = oneLine(String(block.title || block.filename || block.url || block.alias || ""));
  const url = getShowUrl(apiUrl, todoId, block.alias || block.id);
  return `${CYAN}\u25c6 ${summary ? "Visual summary" : "show"}${RESET}${title ? ` ${title}` : ""}  ${DIM}${url}${RESET}`;
}

/** Lines for a show event: a new show message, or an existing alias re-shown (BLOCK_UPDATE type=show). */
export function showEventLines(msgType: string, payload: any, apiUrl: string): string[] {
  const summary = isTurnSummary(payload);
  if (msgType === "todo:new_message_created")
    return (payload.blocks ?? []).filter((b: any) => b?.type === "show").map((b: any) => lineFor(b, payload.todoId, summary, apiUrl));
  if (msgType === "BLOCK_UPDATE" && payload.updates?.type === "show")
    return [lineFor({ ...payload.updates, id: payload.blockId }, payload.todoId, summary, apiUrl)];
  return [];
}
