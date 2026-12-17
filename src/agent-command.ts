/** `agent` subcommand — inspect and update agent settings (model, etc.). */

import type { ApiClient } from "@shared/api";
import { getAgentWorkspacePaths } from "./agent";
import { listAgentsCommand } from "./list-agents";
import { getDisplayName, getItemId, resolveAgentMatch, singleChar } from "./select";
import { BRAND, CYAN, DIM, GREEN, RED, RESET } from "./colors";

export function printAgentHelp() {
  process.stderr.write(`
tfa-cli agent — inspect and update agent settings

Usage:
  tfa-cli agent list                            List agents (name, model, id, paths)
  tfa-cli agent get <agent>                     Show a single agent's settings
  tfa-cli agent update <agent> <field=value>…   Update one or more settings
  tfa-cli agent create [<field=value>…]         Create an agent (defaults, then apply fields)
  tfa-cli agent global [<field=value>…]         Show / update the user's global agent defaults
  tfa-cli agent reorder <agent>…                Set the sidebar order (names or ids)
  tfa-cli agent delete <agent> [--yes]          Delete an agent configuration (asks to confirm; --yes skips)

<agent> is a name or id (unique partial name also works).
Fields map directly to agent settings; values are parsed as JSON when possible
(numbers, booleans), otherwise treated as strings. Common fields:
  model           e.g. claude  |  anthropic:anthropic/claude-opus-5
                  ('claude' is the rolling alias → latest Claude Opus)
  systemMessage   freeform prompt text (alias: sysmsg)
  temperature     number, e.g. 0.7
  thinkingLevel   low | medium | high | xhigh | max
  refusalFallbackModel   model to switch to if 'model' refuses (empty = off)
  refusalRetryEvery      on the fallback, retry the refused model after every N calls (0 = off)
  autoCompaction  true | false — automatic context compaction (default true)
  contextLimit    tokens compaction is measured against (0 = auto from model, max 200K)
  name            agent display name
  systemMessageMode  default_coder | custom_w_tools | raw (raw = only this agent's own prompt and documents)
  memoryEnabled   true | false (null = inherit global)
  Also: modelFamily, judgeSysmsg, permissions, contextDocuments, searchOn/searchOff, knowledgeOn/knowledgeOff,
  toolDetail, color, icon. A field the server did not store is reported and the exit code is 1.

Examples:
  tfa-cli agent update <agent> model=claude
  tfa-cli agent update <agent> model=anthropic:anthropic/claude-opus-5 temperature=0.5
  tfa-cli agent update <agent> sysmsg="You are a terse video editor."
  tfa-cli agent create name=Reviewer model=claude sysmsg="Review diffs only."
  tfa-cli agent update <agent> judgeSysmsg="Ask before sending email."   (approval checker; ""=off, null=inherit global)
  tfa-cli agent update <agent> permissions='{"allow":[…],"ask":[…],"deny":[…]}'   (replaces all three lists; read them with get --json first)

From an agent shell (dst_ token) edgesMcpConfigs, devicesConfig and toolProfiles are refused by the backend.
`);
}

/** Short field aliases → canonical agent-settings keys. */
const FIELD_ALIASES: Record<string, string> = {
  sysmsg: "systemMessage",
  prompt: "systemMessage",
  temp: "temperature",
  thinking: "thinkingLevel",
};

/** "field=value" → [canonicalKey, typed value (JSON when parseable, else string)]. */
export function parseAssignment(arg: string, aliases: Record<string, string> = {}): [string, any] {
  const eq = arg.indexOf("=");
  if (eq < 1) { process.stderr.write(`${RED}Invalid field assignment '${arg}', expected field=value${RESET}\n`); process.exit(2); }
  const rawKey = arg.slice(0, eq);
  const key = aliases[rawKey] || rawKey;
  const raw = arg.slice(eq + 1);
  try { return [key, JSON.parse(raw)]; } catch { return [key, raw]; }
}

export function parseAssignments(args: string[], aliases: Record<string, string> = {}): Record<string, any> {
  return Object.fromEntries(args.map((a) => parseAssignment(a, aliases)));
}

/** Fields sent with a value that the saved settings don't carry: the server ignored them (unknown or not writable). */
export function dropped(sent: Record<string, any>, saved: any): string[] {
  return Object.keys(sent).filter((k) => sent[k] !== null && saved?.[k] === undefined);
}

function reportDropped(sent: Record<string, any>, saved: any) {
  const lost = dropped(sent, saved);
  if (!lost.length) return;
  process.stderr.write(`${RED}Not stored: ${lost.join(", ")} (unknown or not writable field; see tfa-cli agent --help)${RESET}\n`);
  process.exitCode = 1;
}

/** Resolve an agent by exact id, exact name, prefix, word-boundary, then substring. */
export function resolveAgent(agents: any[], query: string): any {
  const { match, ambiguous } = resolveAgentMatch(agents, query);
  if (match) return match;
  if (ambiguous) {
    process.stderr.write(`${RED}Ambiguous agent '${query}' — ${ambiguous.length} matches. Re-run with the exact id:${RESET}\n`);
    for (const a of ambiguous) process.stderr.write(`  ${getDisplayName(a)}  ${DIM}${getItemId(a)}${RESET}\n`);
    process.exit(2);
  }
  process.stderr.write(`${RED}No agent matching '${query}'${RESET}\n`);
  process.exit(2);
}

export async function agentCommand(
  api: ApiClient,
  positionals: string[],
  args: Record<string, any>,
  formatPath: (p: string) => string,
) {
  const sub = positionals[1];

  if (!sub || sub === "list" || sub === "ls") {
    await listAgentsCommand(api, { json: !!args.json, formatPath });
    return;
  }

  if (sub === "get") {
    const agents = await api.listAgentSettings();
    const agent = resolveAgent(agents, positionals[2] || "");
    if (args.json) { console.log(JSON.stringify(agent, null, 2)); return; }
    process.stderr.write(`${BRAND}${getDisplayName(agent)}${RESET}  ${DIM}${getItemId(agent)}${RESET}\n`);
    process.stderr.write(`  ${DIM}model:${RESET} ${CYAN}${agent.model || "(default)"}${RESET}\n`);
    const paths = getAgentWorkspacePaths(agent).map(formatPath);
    if (paths.length) process.stderr.write(`  ${DIM}paths:${RESET} ${paths.join(", ")}\n`);
    return;
  }

  if (sub === "update") {
    const query = positionals[2];
    const assignments = positionals.slice(3);
    if (!query || !assignments.length) { process.stderr.write(`${RED}Usage: tfa-cli agent update <name|id> <field=value>…${RESET}\n`); process.exit(2); }
    const updates = parseAssignments(assignments, FIELD_ALIASES);
    const agents = await api.listAgentSettings();
    const agent = resolveAgent(agents, query);
    const id = getItemId(agent);
    const updated = await api.updateAgentSettings(id, id, updates);
    if (args.json) console.log(JSON.stringify(updated, null, 2));
    else process.stderr.write(`${GREEN}✅ ${getDisplayName(agent)} updated: ${Object.keys(updates).filter((k) => !dropped(updates, updated).includes(k)).map((k) => `${k}=${JSON.stringify((updated as any)[k])}`).join(" ")}${RESET}\n`);
    reportDropped(updates, updated);
    return;
  }

  if (sub === "global") {
    const updates = parseAssignments(positionals.slice(2), FIELD_ALIASES);
    const global = Object.keys(updates).length ? await api.updateGlobalAgentSettings(updates) : await api.getGlobalAgentSettings();
    if (args.json) console.log(JSON.stringify(global, null, 2));
    else for (const [k, v] of Object.entries(global)) process.stderr.write(`  ${DIM}${k}:${RESET} ${typeof v === "string" ? v : JSON.stringify(v)}\n`);
    reportDropped(updates, global);
    return;
  }

  if (sub === "reorder") {
    const queries = positionals.slice(2);
    if (!queries.length) { process.stderr.write(`${RED}Usage: tfa-cli agent reorder <agent>…${RESET}\n`); process.exit(2); }
    const agents = await api.listAgentSettings();
    const ids = queries.map((q) => getItemId(resolveAgent(agents, q)));
    await api.reorderAgentSettings(ids);
    process.stderr.write(`${GREEN}✅ Agents reordered${RESET}\n`);
    return;
  }

  if (sub === "create") {
    const updates = parseAssignments(positionals.slice(2), FIELD_ALIASES);
    const created = await api.createAgent();
    const id = getItemId(created);
    const agent = Object.keys(updates).length ? await api.updateAgentSettings(id, id, updates) : created;
    if (args.json) console.log(JSON.stringify(agent, null, 2));
    else process.stderr.write(`${GREEN}✅ Created agent ${getDisplayName(agent)}${RESET}  ${DIM}${id}${RESET}\n`);
    reportDropped(updates, agent);
    return;
  }

  if (sub === "delete" || sub === "rm") {
    const query = positionals[2];
    if (!query) { process.stderr.write(`${RED}Usage: tfa-cli agent delete <name|id>${RESET}\n`); process.exit(2); }
    const agents = await api.listAgentSettings();
    const agent = resolveAgent(agents, query);
    const name = getDisplayName(agent);
    if (!args.yes) {
      if (!process.stdin.isTTY) { process.stderr.write(`${RED}Refusing to delete '${name}' non-interactively without --yes.${RESET}\n`); process.exit(2); }
      if (await singleChar(`${RED}Delete agent '${name}'? [y/N] ${RESET}`) !== "y") { process.stderr.write("Aborted\n"); return; }
    }
    await api.deleteAgentSettings(getItemId(agent));
    process.stderr.write(`${GREEN}✅ Deleted ${name}${RESET}\n`);
    return;
  }

  process.stderr.write(`${RED}Unknown 'agent' subcommand: ${sub}${RESET}\n`);
  printAgentHelp();
  process.exit(2);
}
