/** `chat` — the team messenger: list chats, read one, write to a chat or a teammate. */

import type { ApiClient } from "@shared/api";
import type { ChatListItem, ChatMessage, ChatPage, ChatTeam } from "@shared/fbe";
import { getEnv } from "./args";
import { readStdin } from "./input";
import { BOLD, CYAN, DIM, GREEN, RED, RESET, YELLOW } from "./colors";

export function printChatHelp() {
  process.stderr.write(`
tfa-cli chat — the team messenger (chats with teammates and their agents)

Usage:
  tfa-cli chat list [--json]                           Your chats, newest first, with unread counts
  tfa-cli chat read <chat> [--unread] [--limit 20] [--json]
  tfa-cli chat send <chat|email> "text"                To a chat, or a DM with a teammate
  tfa-cli chat send <chat|email> < report.md           The text from stdin

<chat> is a chat id or its name ("sales", "#daily-reports"; a DM by the other person's name).
Run from an agent's shell, a message is shown as written by that agent for you (AI badge on your picture).
Limit: 20 messages an hour per chat written by agents for you.
`);
}

const when = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });
const die = (msg: string): never => { process.stderr.write(`${RED}${msg}${RESET}\n`); process.exit(2); };

async function load(api: ApiClient) {
  const [chats, teams] = await Promise.all([
    api.invokeWidget<ChatListItem[]>("messenger", "list"),
    api.invokeWidget<ChatTeam[]>("messenger", "teams"),
  ]);
  const names = new Map(teams.flatMap((t) => t.members.map((m) => [m.id, m.name || m.id] as const)));
  for (const c of chats) for (const a of c.agents ?? []) names.set(a.id, `${a.name} (AI)`);
  const me = await api.validateApiKey().then((v) => v.userId ?? "");
  const title = (c: ChatListItem) => c.kind === "group"
    ? c.name || c.memberIds.filter((id) => id !== me).map((id) => names.get(id) ?? "someone").join(", ")
    : names.get(c.memberIds.find((id) => id !== me) ?? me) ?? "DM";
  return { chats, names, title };
}

/** An id, or a unique (case-insensitive, `#`-less) name prefix. */
function pick(chats: ChatListItem[], title: (c: ChatListItem) => string, q: string): ChatListItem | undefined {
  const exact = chats.find((c) => c.id === q);
  if (exact) return exact;
  const name = q.replace(/^#/, "").toLowerCase();
  const same = chats.filter((c) => title(c).toLowerCase() === name);
  if (same.length === 1) return same[0];
  const starts = chats.filter((c) => title(c).toLowerCase().startsWith(name));
  if (starts.length > 1) die(`"${q}" matches ${starts.length} chats: ${starts.map(title).join(", ")}`);
  return starts[0];
}

export async function chatCommand(api: ApiClient, positionals: string[], args: Record<string, any>) {
  const [, sub, target, ...rest] = positionals;
  if (!sub || sub === "help") { printChatHelp(); return; }
  const { chats, names, title } = await load(api);

  if (sub === "list" || sub === "ls") {
    if (args.json) { console.log(JSON.stringify(chats.map((c) => ({ ...c, title: title(c) })))); return; }
    if (!chats.length) { process.stderr.write(`${DIM}No chats yet${RESET}\n`); return; }
    for (const c of chats) {
      const unread = c.unread && !c.muted ? ` ${YELLOW}${c.unread} new${RESET}` : "";
      const last = c.last ? ` ${DIM}· ${names.get(c.last.authorId) ?? "someone"}: ${c.last.body.replace(/\s+/g, " ").slice(0, 60)}${RESET}` : "";
      console.log(`${BOLD}${title(c)}${RESET}${unread}${last}\n  ${DIM}${c.id}${RESET}`);
    }
    return;
  }

  if (sub === "read") {
    if (!target) die("Which chat? tfa-cli chat read <chat>");
    const c = pick(chats, title, target) ?? die(`No chat "${target}" (tfa-cli chat list)`);
    const limit = Math.min(Number(args.limit) || 20, 50);
    const page = await api.invokeWidget<ChatPage>("messenger", "page", { chatId: c.id, limit: args.unread ? 50 : limit });
    const msgs: ChatMessage[] = args.unread ? page.messages.filter((m) => m.seq > c.lastSeq - c.unread) : page.messages;
    if (args.json) { console.log(JSON.stringify(msgs)); return; }
    if (!msgs.length) { process.stderr.write(`${DIM}Nothing ${args.unread ? "new" : "here"}${RESET}\n`); return; }
    for (const m of msgs) {
      const via = m.via ? ` ${DIM}(via ${m.via.name})${RESET}` : "";
      console.log(`${DIM}${when(m.at)}${RESET} ${CYAN}${names.get(m.authorId) ?? "someone"}${RESET}${via}: ${m.body}`);
    }
    return;
  }

  if (sub === "send") {
    if (!target) die('To whom? tfa-cli chat send <chat|email> "text"');
    const body = (rest.join(" ") || (process.stdin.isTTY ? "" : await readStdin())).trim();
    if (!body) die("Nothing to send: give the text, or pipe it in");
    // A name we know → that chat; an email/id → the server finds (or makes) the DM.
    const to = target.includes("@") ? target : pick(chats, title, target)?.id ?? target;
    const agentId = getEnv("AGENT_SETTINGS_ID") || undefined;
    const m = await api.invokeWidget<ChatMessage>("messenger", "post", { to, body, agentId, clientId: `cli:${Date.now()}:${Math.random().toString(36).slice(2, 8)}` });
    const c = chats.find((x) => x.id === m.chatId);
    process.stderr.write(`${GREEN}✅ Sent to ${c ? title(c) : target}${m.via ? ` as ${m.via.name} for you` : ""}${RESET}\n`);
    return;
  }
  die(`Unknown: chat ${sub} (list, read, send)`);
}
