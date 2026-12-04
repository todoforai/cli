/** CLI argument parsing and usage */

import { parseArgs } from "util";
import pkg from "../package.json" with { type: "json" };
import { TodoStatus } from "@shared/fbe";

export const DEFAULT_API_URL = "https://api.todofor.ai";
export const VERSION: string = pkg.version;

export function getEnv(name: string): string {
  return (process.env[`TODOFORAI_${name}`] || process.env[`TODO4AI_${name}`] || "").trim();
}

export function printUsage() {
  process.stderr.write(`
tfa-cli — TODOforAI CLI

Usage: tfa-cli [OPTIONS] ["prompt"]
       tfa-cli [OPTIONS] <COMMAND> [ARGS]

Examples:
  tfa-cli login                          # Browser-based device auth
  tfa-cli "prompt text"                  # New todo
  tfa-cli --draft "prompt"              # New todo, not started (start later: start-now <id>)
  tfa-cli --schedule "2026-11-13 09:00" "prompt"  # New todo, starts then (also +30m/+2h/+1d)
  echo "content" | tfa-cli              # From stdin
  tfa-cli start <id>                    # Registry template
  tfa-cli acp                           # Agent Client Protocol (stdio)
  tfa-cli agents                        # List agents
  tfa-cli models [filter]               # Available models
  tfa-cli agent list|get|update|create …        # Agents (update <agent> model=…)
  tfa-cli todo set <todo-id|-> title=… group=… star=true   # Edit a todo's fields
  tfa-cli todo html <todo-id|-> [file|-] [--rm]  # Live HTML in the todo's board row + atop its chat (read/set/remove)
  tfa-cli project list|set|settings|groups|default|agent … # Projects; edit the current one
  tfa-cli notes [query] | get|append|edit|new|rm <title> …  # The project's Notes (board note cards), by fuzzy title
  tfa-cli workflow [query] | get|set|on|off|rm …  # Workflows: trigger + run nodes, lines (tfa-cli workflow --help)
  tfa-cli brand [show|create|rename|voice …]    # The project's brand page + voice learning
  tfa-cli device list|rename|wallpaper …        # Paired machines
  tfa-cli connections [--json]                   # What is live now: tabs, apps, bridges, browsers, phones
  tfa-cli machine size [--disk 20] [--memory 4] [--cpus 2] [--yes]  # Cloud machine size + price (resize asks, restarts it)
  tfa-cli list [-n 30] [--cursor N] [--all] [--status S]  # List todos (paginated)
  tfa-cli status <todo-id> <STATUS>     # Update a todo's status
  tfa-cli update                        # Update tfa-cli itself (also auto-updates in background; NO_UPDATE_NOTIFIER=1 disables)
  tfa-cli changelog [cli|bridge|app|all] # Recent release notes (--limit N, --since <ver>, --json)
  tfa-cli delete <todo-id>              # Move a todo to the Trash (restorable 30 days)
  tfa-cli addmessage <todo-id> "text"  # Send a message and exit (like -r, no watch/bridge)
  tfa-cli start-now <todo-id>           # Start a draft / scheduled todo now
  tfa-cli recommend --template <id> | --title "…" [--note "why"]  # ✧ proposal card
  tfa-cli audit export [--since …] [--todo <id>] [-o f.jsonl]  # The project's audit log, raw JSONL (audit schema: fields)
  tfa-cli inbox [needs-you|messages|activity] [--unread]  # Read the notification feed (the bell)
  tfa-cli inbox seen [tab]              # Mark notifications read
  tfa-cli notify [--to <email>] "Title" "message" [--href /t/<id>] [--url <link>]  # Note to your own user, or --to a project member (Messages tab + phone push)
  tfa-cli chat list | read <chat> [--unread] | send <chat|email> "text"  # Team messenger: chats with teammates and agents
  tfa-cli claim mint --seed <projectId> [--emails a@x,b@y] [--ttl <sec>]  # Mint /claim/<token> links for a project you own
  tfa-cli next [--direction "<text>"]  # Analyzer growth recommendation cards
  tfa-cli import [claude|codex|<file>...] [--dry-run]  # Import Claude Code / Codex sessions as todos
  tfa-cli <command> help                # Details per command

Options:
  --path <dir>                    Workspace path (default: cwd; an explicit --path creates its agent if none)
  --project <id>                  Project ID
  --agent, -a <name>              Agent name (partial match)
  --group <slug>                 Group new todo; omitted inherits TODOFORAI_GROUP_ID
  --group-name <name>            Display name for --group (last write wins)
  --model <model>                 Model for this todo only (see 'models')
  --api-url <url>
  --api-key <key>
  --profile <name>                Credential profile (matches todoforai-bridge --profile / TODOFORAI_PROFILE)
  --user-id <id>                  Admin HTTP impersonation; requires --no-watch
  --inspect, -i <todo-id>[@<slice>]  Read chat log; slices: -3:, :1, 5:10, 7
  --template, -t <id> ["prompt"]   Same as start; prompt overrides template task
  --resume, -r <todo-id> ["prompt"]  Resume; optional follow-up
  --continue, -c ["prompt"]       Resume last; optional follow-up
  --non-interactive, -n           Run to completion, then exit
  --dangerously-skip-permissions  CLI auto-approves every block
  --allow-all                     Agent permissions allow:*:* — nothing ever asks
  --raw-sysmsg <file>             Use file contents verbatim as system prompt (new TODO only)
  --no-watch                      Create todo and exit (it starts right away)
  --draft                         Create todo, don't start it, exit (also with --template)
  --schedule <when>               Create todo, start it then, exit: "YYYY-MM-DD HH:MM" (local),
                                  +30m/+2h/+1d or unix ms (also with --template).
                                  Reschedule: todo set <id> schedule=<when>|none|now
  --isolated                      Agent sees ONLY this machine + dir (no cloud VM/other devices); ends with CLI
  --no-bridge                     Do not auto-spawn bridge
  --json
  --detailed | --format-anthropic  inspect --json: keep ids/timestamps | Anthropic messages shape
  --full                          inspect: no truncation of text, thinking, tool calls and results
  --safe                          Validate API key upfront
  --debug, -d
  --debug-dump                    Attach LLM request debug info per turn (requires server grant)
  help | version | config         = -h | -v | --show-config   (--reset-config wipes it)
`);
}

export function printShowHelp() {
  process.stderr.write(`
tfa-cli show — put a file or url into the chat (moved to \`tfa-show\`, which adds --bare/--wide; this stays as an alias)

Usage:
  tfa-cli show <file|-> [todo-id]     Render a file by mimetype (- reads stdin)
                                      [--title T] [--alias A] [--mime M] [--renderer <name>] [--link] [--force] [--json]
                                      --link: compact download chip instead of inline render
                                      Refuses a likely-truncated image (JPEG/PNG cut before the end marker, WebP shorter than its RIFF size); --force shows it anyway
                                      Prints "<todoId>:<alias|id>". Private: visible to whoever can read the todo.
                                      Re-showing with the same --alias updates the block in place (new version)
                                      --alias <todoId>:<alias> updates that todo's block instead,
                                      so a later chat can revise a show made elsewhere
  tfa-cli show ref <ref|alias> [todo-id]  Re-post a show (any todo) at the chat bottom, live
  tfa-cli show share <ref|alias>      Make it public; prints its link (serves the latest version)
  tfa-cli show unshare <ref|alias>    Turn off that view link (an app-made edit link stays: Share → Stop sharing)
  tfa-cli show rm <ref|alias>         Take it down (block, link, every version)
  tfa-cli show list [todo-id]         List show blocks (ref, title, mime/url, renderer)
                                      [--project <id>] [--renderer <name>] [--json]
                                      no todo-id + --project (or $TODOFORAI_PROJECT_ID) = every todo
  tfa-cli open <url> [todo-id]        Live http(s) url as a preview  [--title T] [--alias A] [--json]

todo-id defaults to $TODOFORAI_TODO_ID (agent shell) or the last todo this CLI touched.

Viewer chrome:
  --title appears in the header; a kebab menu holds file actions, versions and sharing when available.
  Desktop floating previews add minimize (park in a tab), maximize/restore and close (X).
  Inline blocks have no window controls. Do not draw these controls or a duplicate title bar in authored HTML.
  The floating viewer owns the rounded frame. Keep the HTML root flat, without a border, radius, shadow or outer margin;
  internal content padding and spacing are fine. Existing files and websites keep their own styling.

When to use what:
  read once, move on             → plain chat reply
  interactive, this chat only    → tfa-show - --bare (can exec/connect/chat back)
  keep / revise later            → show <file> --alias <name>  (versioned, private)
  bring it back up later         → show ref <alias>
  someone outside needs it       → show share <alias>  (public link, revocable)
  a live web page                → open <url>
  a format the user asked for    → show the file (pptx, docx, xlsx, pdf…)
`);
}

/** Statuses a user typically sets manually (the rest are driven by the agent/UI). */
const STATUS_HELP: Partial<Record<TodoStatus, string>> = {
  [TodoStatus.READY]: "AI finished the work on the TODO",
  [TodoStatus.READY_CHECKED]: "AI finished and the user reviewed it",
  [TodoStatus.DONE]: "Completed and finalized",
  [TodoStatus.REVIEW_REQUESTED]: "Hand it to a person to approve",
  [TodoStatus.CANCELLED]: "Stop a running TODO",
  [TodoStatus.REJECTED]: "A person turned it down (stays on the board, not a failure)",
  [TodoStatus.ARCHIVED]: "Archived (hidden from active list)",
  [TodoStatus.DELETED]: "Marked for deletion",
};

export function printStatusHelp() {
  process.stderr.write(`
tfa-cli status <todo-id> <STATUS>

Common statuses:
${Object.entries(STATUS_HELP).map(([s, d]) => `  ${s.padEnd(18)}${d}`).join("\n")}

All valid statuses:
  ${Object.values(TodoStatus).join(", ")}
`);
}

// Bare words that unambiguously mean an existing flag: `tfa-cli help` == `--help`.
// Accepting them is friendlier than erroring on something that already exists.
const WORD_FLAGS: Record<string, string> = {
  help: "help",
  version: "version",
  models: "list-models",
  agents: "list-agents",
  config: "show-config",
};
// Subcommands that print their own help; anywhere else a second positional is data.
const HELP_SUBCOMMANDS = ["audit", "agent", "todo", "project", "brand", "device", "connections", "machine", "list", "ls", "status", "show", "open", "inbox", "notify", "chat", "import", "notes", "workflow", "changelog"];

export function parseCliArgs() {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    options: {
      path: { type: "string" },
      project: { type: "string" },
      agent: { type: "string", short: "a" },
      model: { type: "string" },
      group: { type: "string" },
      "group-name": { type: "string" },
      "group-description": { type: "string" },
      "list-agents": { type: "boolean", default: false },
      "list-models": { type: "boolean", default: false },
      "api-url": { type: "string" },
      "api-key": { type: "string" },
      profile: { type: "string" },
      "user-id": { type: "string" },
      inspect: { type: "string", short: "i" },
      template: { type: "string", short: "t" },
      note: { type: "string" },
      priority: { type: "string" },
      title: { type: "string" },
      alias: { type: "string" },
      mime: { type: "string" },
      card: { type: "string" },
      renderer: { type: "string" },
      link: { type: "boolean", default: false },
      force: { type: "boolean", default: false },
      direction: { type: "string" },
      reason: { type: "string" },
      memory: { type: "string" },
      cpus: { type: "string" },
      disk: { type: "string" },
      plan: { type: "boolean" },
      for: { type: "string" },
      team: { type: "string" },
      yes: { type: "boolean", short: "y" },
      url: { type: "string" },
      account: { type: "string" },
      "from-company": { type: "boolean", default: false },
      scope: { type: "string" },
      "dry-run": { type: "boolean", default: false },
      max: { type: "string" },
      seed: { type: "string" },
      emails: { type: "string" },
      ttl: { type: "string" },
      subject: { type: "string" },
      href: { type: "string" },
      to: { type: "string" },
      unread: { type: "boolean", default: false },
      limit: { type: "string" },
      since: { type: "string" },
      until: { type: "string" },
      todo: { type: "string" },
      user: { type: "string" },
      type: { type: "string" },
      output: { type: "string", short: "o" },
      days: { type: "string" },
      resume: { type: "string", short: "r" },
      continue: { type: "boolean", short: "c", default: false },
      "non-interactive": { type: "boolean", short: "n", default: false },
      "dangerously-skip-permissions": { type: "boolean", default: false },
      "allow-all": { type: "boolean", default: false },
      "raw-sysmsg": { type: "string" },
      "no-watch": { type: "boolean", default: false },
      draft: { type: "boolean", default: false },
      schedule: { type: "string" },
      isolated: { type: "boolean", default: false },
      "debug-dump": { type: "boolean", default: false },
      "no-bridge": { type: "boolean", default: false },
      "no-edge": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      detailed: { type: "boolean", default: false },
      full: { type: "boolean", default: false },
      "format-anthropic": { type: "boolean", default: false },
      safe: { type: "boolean", default: false },
      debug: { type: "boolean", short: "d", default: false },
      "show-config": { type: "boolean", default: false },
      "reset-config": { type: "boolean", default: false },
      rm: { type: "boolean", default: false },
      "config-path": { type: "string" },
      help: { type: "boolean", short: "h", default: false },
      version: { type: "boolean", short: "v", default: false },
    },
    allowPositionals: true,
    strict: false,
  });
  if (values["no-edge"]) values["no-bridge"] = true;
  // `tfa-cli help` / `tfa-cli models [filter]` → the flag they obviously mean.
  // Skipped when that mode flag is already set (`--list-models models`), where the
  // word is the flag's operand, not a command.
  const asFlag = !values["list-models"] && !values["list-agents"] && !values["show-config"]
    ? WORD_FLAGS[positionals[0]] : undefined;
  if (asFlag) { values[asFlag] = true; positionals.shift(); }
  // `tfa-cli project help` → `project --help`. Elsewhere (`show help`, `next help`)
  // that slot is data, never a help request.
  if (positionals[1] === "help" && HELP_SUBCOMMANDS.includes(positionals[0])) { values.help = true; positionals.splice(1, 1); }
  return { values, positionals };
}
