#!/usr/bin/env bun
/**
 * TODOforAI CLI — Create and manage todos
 * Usage: tfa-cli "prompt text" | echo "content" | todoforai-cli [options]
 */

import { realpathSync, readFileSync, existsSync } from "fs";
import { resolve } from "path";
import { fileURLToPath } from "url";
import { homedir } from "os";
import path from "path";

import { backgroundUpdate, selfUpdate } from "@todoforai/update-notifier";
import { randomTip } from "./tips";

let ownPkg: { name: string; version: string } | undefined;
try {
  ownPkg = JSON.parse(readFileSync(path.resolve(fileURLToPath(import.meta.url), "../../package.json"), "utf-8"));
  if (process.argv[2] !== "update") backgroundUpdate(ownPkg!);
} catch {}
import { ApiClient, restBasePath, FrontendWebSocket, type RegistrySpec } from "@shared/api";
import { qualifiedModelIds, getMimeTypeFromFilename, truncatedImageReason, unseenStatus, NEVER_SCHEDULED_TIMESTAMP } from "@shared/fbe";
import { normalizeApiUrl } from "@shared/credentials";

import { DEFAULT_API_URL, VERSION, getEnv, printUsage, printStatusHelp, printShowHelp, parseCliArgs } from "./args";
import { readMultiline, readStdin } from "./input";
import { getAgentWorkspacePaths, autoCreateAgent } from "./agent";
import { ConfigStore } from "./config";
import { readCredential, runActorToken, activeProfile, sameProfile } from "./credentials";
import { runDeviceLogin, DeviceLoginError } from "./device-login";
import { BRIGHT_WHITE, CYAN, DIM, GREEN, YELLOW, RED, BRAND, RESET } from "./colors";
import { printLogo } from "./logo";
import { getFrontendUrl } from "./urls";
import { PASSIVE_EVENTS, isSummaryBranchEvent, showEventLines } from "./show-line";
import { printFullChat, applySlice, toAnthropicShape, type InspectMode, type InspectFormat } from "./inspect";
import { selectProject, selectAgent, getDisplayName, getItemId, resolveAgentMatch } from "./select";
import { watchTodo } from "./watch";
import { listAgentsCommand } from "./list-agents";
import { agentCommand, printAgentHelp } from "./agent-command";
import { machineCommand, printMachineHelp } from "./machine-command";
import { todoCommand, projectCommand, brandCommand, deviceCommand, printTodoHelp, printTodoMessageHelp, printProjectHelp, printBrandHelp, printDeviceHelp, voiceDeviceCommand } from "./manage-command";
import { listTodosCommand, printListTodosHelp } from "./list-todos";
import { inboxCommand, notifyCommand, printInboxHelp, printNotifyHelp } from "./notify-command";
import { chatCommand } from "./chat-command";
import { MESSENGER_HELP } from "@shared/fbe/shellCli/messenger";
import { auditExportCommand, printAuditHelp, printAuditSchema } from "./audit-command";
import { connectionsCommand, printConnectionsHelp } from "./connections-command";
import { importCommand, printImportHelp } from "./import-command";
import { memoryCommand, printMemoryHelp } from "./memory-command";
import { notesCommand, printNotesHelp } from "./notes-command";
import { printWorkflowHelp, workflowCommand } from "./workflow-command";
import { widgetsCommand } from "./widgets-command";
import { changelogCommand, printChangelogHelp, printChangesSince } from "./changelog-command";
import { parseSchedule, startNow } from "./manage-command";
import { createHash, randomUUID } from "crypto";
import { ensureBridgeRunning, setExplicitBridgeProfile } from "./ensure-bridge";
import { spawnMayflyBridge } from "./isolated";

/** `--alias <todoId>:<alias>` names its own todo, so no current todo is needed. */
const aliasTodoId = (alias: unknown): string | undefined =>
  typeof alias === "string" && alias.includes(":") ? alias.slice(0, alias.indexOf(":")) : undefined;
import { runAcp } from "./acp";
import { installSignalHandlers, onShutdown, shutdown, setActiveRun, trackStart, finish, stopRunOnExit } from "./shutdown";

// ── helpers ──────────────────────────────────────────────────────────

function formatPathWithTilde(path: string): string {
  const home = homedir();
  return path.startsWith(home) ? path.replace(home, "~") : path;
}

// A prompt is exactly ONE quoted argument. Several bare words are an unquoted
// command the caller mistyped (`tfa-cli project ls` once spawned an agent on the
// prompt "project ls"), and a lone word is a mistyped subcommand (`tfa-cli models`).
// Never silently join them into a todo. Returns undefined when nothing was passed
// (caller falls back to stdin).
function promptArg(words: string[]): string | undefined {
  if (words.length === 0) return undefined;
  if (words.length > 1 || !/\s/.test(words[0])) {
    process.stderr.write(
      `${RED}Error: "${words.join(" ")}" is not a subcommand, and a prompt must be ONE quoted argument, e.g. tfa-cli "fix the login bug" (or pipe it on stdin). Run tfa-cli --help for subcommands.${RESET}\n`,
    );
    process.exit(2);
  }
  return words[0];
}


// ── interactive loop ─────────────────────────────────────────────────

async function interactiveLoop(
  ws: FrontendWebSocket,
  api: ApiClient,
  todoId: string,
  projectId: string,
  agent: any,
  json: boolean,
  autoApprove: boolean,
  cfg: ConfigStore,
) {
  while (true) {
    try {
      let activityResolve: (() => void) | null = null;
      const activityPromise = new Promise<void>((res) => { activityResolve = res; });

      // Lightweight callback — detect activity and buffer messages so none
      // are lost in the handoff to the full watchTodo callback.
      const ignoreActivity = new Set([
        "todo:msg_start", "todo:msg_done", "todo:msg_stop_sequence",
        "todo:msg_meta_ai", "todo:status", "todo:new_message_created",
        "block:end", "block:sh_msg_start", "block:sh_done",
      ]);
      const buffered: Array<[string, any]> = [];
      // After a turn the prompt stays open while the visual summary branch and the reply prediction
      // run: neither is activity (no watch). A show prints above the prompt, keeping the typed input.
      const { promise: inputPromise, cancel: cancelInput, print: printAbovePrompt } = readMultiline(`${BRIGHT_WHITE}TODO>${RESET} `, cfg.getHistory());
      ws.setCallback(todoId, (msgType: string, payload: any) => {
        const shows = showEventLines(msgType, payload, api.apiUrl);
        if (shows.length) { for (const line of shows) printAbovePrompt(line); return; }
        if (isSummaryBranchEvent(payload) || PASSIVE_EVENTS.has(msgType)) return;
        buffered.push([msgType, payload]);
        if (!ignoreActivity.has(msgType)) activityResolve?.();
      });


      const winner = await Promise.race([
        inputPromise.then((v) => ({ tag: "input" as const, value: v })),
        activityPromise.then(() => ({ tag: "activity" as const, value: "" })),
      ]);

      if (winner.tag === "activity") {
        // Server sent output — cancel prompt, hand buffered messages to watchTodo
        cancelInput();
        inputPromise.catch(() => {}); // swallow cancel rejection
        process.stderr.write("\r\x1b[K"); // clear prompt line
        await watchTodo(ws, todoId, projectId, {
          json, autoApprove, agentSettings: agent, apiUrl: api.apiUrl,
          replayMessages: buffered,
        });
        continue;
      }
      // User input won — remove lightweight callback
      ws.setCallback(todoId);

      const input = winner.value;
      if (!input) continue;
      if (["/exit", "/quit", "/q", "q", "exit"].includes(input)) break;
      if (["/help", "?"].includes(input)) {
        process.stderr.write("  /exit, /quit, /q  - quit\n  /help, ?          - show help\n");
        continue;
      }
      cfg.addToHistory(input);
      process.stderr.write("─".repeat(40) + "\n");
      await appendTracked(api, ws, projectId, input, agent, todoId);
      await watchTodo(ws, todoId, projectId, {
        json, autoApprove, agentSettings: agent, apiUrl: api.apiUrl,
      });
    } catch {
      break;
    }
  }
}

/** How a --draft / --schedule todo will start (stderr; stdout stays `created <id>`). */
function describeStart(startAt?: number) {
  if (!startAt) return;
  process.stderr.write(`${DIM}${startAt === NEVER_SCHEDULED_TIMESTAMP
    ? "draft, not started (start it: tfa-cli start-now <id>)"
    : `starts ${new Date(startAt).toLocaleString()} (move it: tfa-cli todo set <id> schedule=…)`}${RESET}\n`);
}

/** Append a message to an existing todo (restarts its run). A signal while the
 *  request is in flight waits for it (see trackStart). */
async function appendTracked(api: ApiClient, ws: FrontendWebSocket, projectId: string, text: string, agent: any, todoId: string) {
  const sent = api.addMessage(projectId, text, agent, todoId).then(() => todoId);
  trackStart(ws, projectId, sent);
  await sent;
}

// ── main ─────────────────────────────────────────────────────────────

/** Launched from an agent shell? Nest this todo under the bash block that
 *  spawned/poked it, so the parent's UI (chat trace + Agents panel) shows it —
 *  same mechanism as tfa-explore / tfa-review. Applies to create, addmessage
 *  and resume alike: driving an existing todo from here makes it this todo's
 *  concern too. Best-effort: failure only loses the nesting. */
async function linkToSpawningBlock(api: ApiClient, todoId: string) {
  const { TODOFORAI_TODO_ID: pTodo, TODOFORAI_MESSAGE_ID: pMsg, TODOFORAI_BLOCK_ID: pBlock } = process.env;
  if (!pTodo || !pMsg || !pBlock || pTodo === todoId) return;
  await api.linkBlockSubTodo(pTodo, pMsg, pBlock, todoId)
    .catch((e: any) => process.stderr.write(`${DIM}subtodo link failed: ${e?.message ?? e}${RESET}\n`));
}

async function main() {
  installSignalHandlers();

  const { values: args, positionals } = parseCliArgs();
  // Three states: omitted inherits, --group "" explicitly escapes, non-empty overrides.
  const groupTag = args.group === undefined ? getEnv("GROUP_ID") : String(args.group);
  const groupName = args["group-name"] === undefined ? undefined : String(args["group-name"]);

  // `start <id>` is sugar for `--template <id>`
  if (positionals[0] === "start") {
    if (!positionals[1] && !args.template) {
      process.stderr.write(`${RED}Usage: tfa-cli start <todo-id>${RESET}\n`);
      process.exit(2);
    }
    if (!args.template) args.template = positionals[1];
  }

  if (args.version) { console.log(VERSION); process.exit(0); }
  if (positionals[0] === "update") {
    const prev = ownPkg?.version;
    const r = ownPkg ? await selfUpdate(ownPkg) : "unsupported";
    if (r === "updated" && prev) await printChangesSince(prev);
    process.exit(r === "updated" || r === "current" ? 0 : 1);
  }
  if (positionals[0] === "changelog") {
    if (args.help) { printChangelogHelp(); process.exit(0); }
    await changelogCommand(positionals, args);
    process.exit(0);
  }
  if (positionals[0] === "status" && args.help) { printStatusHelp(); process.exit(0); }
  if ((positionals[0] === "show" || positionals[0] === "open") && args.help) { printShowHelp(); process.exit(0); }
  if (positionals[0] === "agent" && args.help) { printAgentHelp(); process.exit(0); }
  if (positionals[0] === "todo" && args.help) { if (positionals[1] === "message") printTodoMessageHelp(); else printTodoHelp(); process.exit(0); }
  if (positionals[0] === "project" && args.help) { printProjectHelp(); process.exit(0); }
  if (positionals[0] === "brand" && args.help) { printBrandHelp(); process.exit(0); }
  if (positionals[0] === "device" && args.help) { printDeviceHelp(); process.exit(0); }
  if (positionals[0] === "machine" && args.help) { printMachineHelp(); process.exit(0); }
  if (positionals[0] === "inbox" && args.help) { printInboxHelp(); process.exit(0); }
  if (positionals[0] === "audit" && positionals[1] !== "export") { if (positionals[1] === "schema") printAuditSchema(); else printAuditHelp(); process.exit(0); }
  if (positionals[0] === "connections" && args.help) { printConnectionsHelp(); process.exit(0); }
  if (positionals[0] === "notify" && args.help) { printNotifyHelp(); process.exit(0); }
  if (positionals[0] === "chat" && args.help) { console.log(MESSENGER_HELP); process.exit(0); }
  if (positionals[0] === "import" && args.help) { printImportHelp(); process.exit(0); }
  if (positionals[0] === "memory" && args.help) { printMemoryHelp(); process.exit(0); }
  if (positionals[0] === "notes" && args.help) { printNotesHelp(); process.exit(0); }
  if (positionals[0] === "workflow" && args.help) { printWorkflowHelp(); process.exit(0); }
  // `import --dry-run` only reads local session files: no backend, no login prompt.
  if (positionals[0] === "import" && args["dry-run"]) { await importCommand(null, positionals, args); return; }
  if ((positionals[0] === "list" || positionals[0] === "ls") && args.help) { printListTodosHelp(); process.exit(0); }
  // Subcommands with their own --help handle it themselves.
  if (args.help && !["list", "ls", "agent", "todo", "project", "brand", "device", "connections", "inbox", "notify", "import", "memory", "notes", "workflow"].includes(positionals[0])) { printUsage(); process.exit(0); }

  // ── flag compatibility — validated ONCE here, so no later branch can
  // silently ignore a flag (e.g. --template returning before an --isolated
  // check would fake isolation without providing it) ──
  // --draft / --schedule create the todo and exit: its run starts later, not under this CLI.
  if (args.draft || args.schedule !== undefined) {
    if (args.draft && args.schedule !== undefined) {
      process.stderr.write("Error: --draft and --schedule exclude each other (a draft has no start time)\n");
      process.exit(2);
    }
    if (args.resume || args.continue || args.isolated || (positionals[0] && positionals[0] !== "start" && !/\s/.test(positionals[0]))) {
      process.stderr.write("Error: --draft/--schedule only create a new todo (tfa-cli [--template <id>] \"prompt\"); reschedule one with: todo set <id> schedule=<when>\n");
      process.exit(2);
    }
    args["no-watch"] = true;
  }
  const scheduledTimestamp = args.draft ? NEVER_SCHEDULED_TIMESTAMP
    : args.schedule !== undefined ? parseSchedule(args.schedule) : undefined;
  const startAt = scheduledTimestamp === "now" ? undefined : scheduledTimestamp;
  if (args.isolated) {
    if (args.resume || args.continue) {
      process.stderr.write("Error: --isolated cannot be combined with --resume/--continue (isolation binds at create)\n");
      process.exit(2);
    }
    // The isolated bridge lives only as long as this CLI process — exiting right
    // after create (--no-watch) would kill it before the agent ever uses it.
    if (args["no-watch"]) {
      process.stderr.write("Error: --isolated requires watching the run (drop --no-watch)\n");
      process.exit(2);
    }
    // startFromSpec has no pre-minted-todoId path yet, so a template run cannot
    // bind a mayfly at create — fail loud rather than start unisolated.
    if (args.template) {
      process.stderr.write("Error: --isolated does not support --template yet\n");
      process.exit(2);
    }
  }

  // ensureBridgeRunning is intentionally NOT called here — it's invoked
  // per-branch below, only on paths that actually need the bridge daemon
  // (template / resume / create-todo). Read-only paths (--list-agents, --list-models,
  // --inspect, --show-config, login, etc.) must not spawn it, otherwise
  // tool-catalog probes like `todoforai-cli --version` from the bridge end up
  // forking yet another bridge — feedback loop.

  const cfg = new ConfigStore(args["config-path"] as string);

  // ── config commands ──
  if (args["show-config"]) {
    console.log(`Config file: ${formatPathWithTilde(cfg.path)}`);
    console.log(JSON.stringify(cfg.data, null, 2));
    return;
  }
  if (args["reset-config"]) {
    const { unlinkSync } = await import("fs");
    if (existsSync(cfg.path)) { unlinkSync(cfg.path); console.log(`Configuration reset: ${formatPathWithTilde(cfg.path)}`); }
    else console.log("No configuration file to reset");
    return;
  }
  // ── resolve credential profile (--profile > TODOFORAI_PROFILE) ──
  const explicitProfile = (args.profile as string | undefined)?.trim() || "";
  if (explicitProfile) {
    if (!/^[A-Za-z0-9._-]+$/.test(explicitProfile)) {
      process.stderr.write(`Error: invalid --profile '${explicitProfile}' (allowed: A-Z a-z 0-9 . _ -)\n`);
      process.exit(2);
    }
    // Switching profile invalidates the enclosing bridge's identity (its
    // token/device id belong to TODOFORAI_PROFILE, "" ≡ "default").
    if (!sameProfile(explicitProfile, process.env.TODOFORAI_PROFILE)) {
      delete process.env.TODOFORAI_DEVICE_ID;
      if (process.env.TODOFORAI_TODO_ID || process.env.TODOFORAI_BRIDGE_PORT || process.env.TODOFORAI_USER_ID) {
        delete process.env.TODOFORAI_API_TOKEN;
      }
    }
    process.env.TODOFORAI_PROFILE = explicitProfile;
    setExplicitBridgeProfile(explicitProfile);
  }

  // ── resolve API URL (shared by login + normal flow) ──
  const apiUrl = normalizeApiUrl(
    (args["api-url"] as string) || getEnv("API_URL") || DEFAULT_API_URL,
  );
  const cfgScope = cfg.scope(apiUrl, activeProfile(explicitProfile || undefined, apiUrl));
  if (args["user-id"]) {
    const url = new URL(apiUrl);
    const loopback = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname);
    if (url.protocol !== "http:" || !loopback) {
      process.stderr.write("Error: --user-id is restricted to HTTP loopback URLs\n");
      process.exit(2);
    }
  }

  // Device-only voice verbs read local CLIs (zele, tfa-memory…) and never call the API:
  // no TODOforAI login needed, so the web UI can run them on any host.
  if (positionals[0] === "brand" && positionals[1] === "voice" && await voiceDeviceCommand(positionals.slice(2), args)) return;

  // ── device login ──
  const deviceLogin = () => runDeviceLogin(apiUrl).catch((e) => {
    if (!(e instanceof DeviceLoginError)) throw e;
    process.stderr.write(`${RED}${e.message}${RESET}\n`);
    process.exit(1);
  });

  if (positionals[0] === "login" && positionals.length === 1) {
    await deviceLogin();
    return;
  }

  // ── resolve API client ──
  // Priority: CLI flag > shared credentials.json > env token
  // (TODOFORAI_API_TOKEN, URL-blind) > device-login. readCredential resolves the
  // URL-keyed entry first, then the top-level apiToken bridge field the edge/login
  // writes, so a bridge-only credentials.json authenticates without a re-login.
  // dst_… device-session tokens (the edge injects one as TODOFORAI_API_TOKEN into
  // every shell child, and the bridge stores one as apiToken) only authenticate
  // on the /dst/v1 mount — ApiClient/restBasePath route them there, so they work
  // like any other token here (headless sandboxes have nothing else).
  // A run on a device shared with you carries YOUR token in env — it beats the
  // machine owner's stored credentials.
  let apiKey = (args["api-key"] as string)
    || runActorToken(apiUrl)
    || readCredential(apiUrl, explicitProfile || undefined)
    || getEnv("API_TOKEN")
    || "";

  // acp: no key is not an error — the host gets an AUTH_REQUIRED and drives the
  // device login through `authenticate` (registry auth-check expects this).
  if (!apiKey && positionals[0] !== "acp") apiKey = await deviceLogin();

  // --debug-dump: forward TODOFORAI_DEBUG_SECRET as x-tfa-debug; the server
  // decides whether to grant per-turn request capture.
  if (args["debug-dump"]) {
    const debugSecret = getEnv("DEBUG_SECRET");
    if (!debugSecret) {
      process.stderr.write("Error: --debug-dump requires TODOFORAI_DEBUG_SECRET\n");
      process.exit(2);
    }
    // Merge, don't clobber: ApiClient reads TODOFORAI_EXTRA_HEADERS per request.
    let extraHeaders: Record<string, string> = {};
    try { extraHeaders = JSON.parse(process.env.TODOFORAI_EXTRA_HEADERS || "{}"); } catch { /* malformed -> start fresh */ }
    extraHeaders["x-tfa-debug"] = debugSecret;
    process.env.TODOFORAI_EXTRA_HEADERS = JSON.stringify(extraHeaders);
  }

  const api = new ApiClient(apiUrl, apiKey, args["user-id"] as string | undefined);
  // Every typed todo id may be short (`52614dd2`, as in `@todo:52614dd2`): one resolve
  // roundtrip for those, none for a full id. `<id>:<alias>` refs resolve their id part.
  const rid = async (id: string | undefined) => id && api.resolveTodoId(id);
  const rref = async (ref: string) => { const i = ref.indexOf(":"); return i < 0 ? ref : `${await rid(ref.slice(0, i))}${ref.slice(i)}`; };
  if (typeof args.alias === "string") args.alias = await rref(args.alias);

  if (args["user-id"] && args.safe) {
    process.stderr.write("Error: --safe is not supported with --user-id\n");
    process.exit(2);
  }
  if (args["user-id"] && (args.resume || args.continue)) {
    process.stderr.write("Error: resume is not supported with --user-id\n");
    process.exit(2);
  }
  if (args["user-id"] && args.template && !args["no-watch"]) {
    process.stderr.write("Error: --user-id uses admin HTTP impersonation and requires --no-watch\n");
    process.exit(2);
  }

  // ── ACP agent mode: JSON-RPC over stdio for IDE hosts (Zed, JetBrains, …) ──
  if (positionals[0] === "acp") {
    for (const f of ["isolated", "user-id"] as const) if (args[f]) { process.stderr.write(`Error: --${f} is not supported with acp\n`); process.exit(2); }
    await runAcp(apiUrl, apiKey, { projectId: (args.project as string) || getEnv("PROJECT_ID") || cfgScope.data.default_project_id, agent: args.agent as string | undefined, noBridge: !!args["no-bridge"] });
    return;
  }

  // ── todo management subcommands (read-only on the bridge; no bridge spawn) ──
  if (positionals[0] === "status") {
    const [, todoArg, status] = positionals;
    if (!todoArg || !status) { printStatusHelp(); process.exit(2); }
    const todoId = (await rid(todoArg))!;
    await api.updateTodoStatus(todoId, status);
    process.stderr.write(`${GREEN}✅ Status of ${todoId} set to ${status}${RESET}\n`);
    return;
  }
  if (positionals[0] === "todo") { if (positionals[2] && positionals[2] !== "-") positionals[2] = (await rid(positionals[2]))!; await todoCommand(api, positionals, args); return; }
  // Same project resolution as every other command: --project, $TODOFORAI_PROJECT_ID, configured default.
  const scopedProject = (args.project as string) || getEnv("PROJECT_ID") || cfgScope.data.default_project_id || undefined;
  if (positionals[0] === "project") { await projectCommand(api, positionals, args, scopedProject); return; }
  if (positionals[0] === "brand") { await brandCommand(api, positionals, args, scopedProject); return; }
  if (positionals[0] === "device") { await deviceCommand(api, positionals, args); return; }
  if (positionals[0] === "machine") { await machineCommand(api, positionals, args); return; }
  if (positionals[0] === "inbox") { await inboxCommand(api, positionals, args); return; }
  if (positionals[0] === "audit") { if (args.todo) args.todo = await rid(args.todo); await auditExportCommand(api, args, scopedProject); return; }
  if (positionals[0] === "connections") { await connectionsCommand(api, args); return; }
  if (positionals[0] === "notify") { await notifyCommand(api, positionals, args, scopedProject); return; }
  // Deprecated legacy alias of `tfa-messenger` (out of --help; kept for machines whose bridge lacks it).
  if (positionals[0] === "chat") { await chatCommand(api, positionals, args); return; }
  // Deprecated legacy alias of `tfa-show widgets` (out of --help; kept for backward compatibility).
  if (positionals[0] === "widgets") { await widgetsCommand(api, positionals, args, scopedProject); return; }
  if (positionals[0] === "notes") { await notesCommand(api, positionals, args, scopedProject); return; }
  if (positionals[0] === "workflow") { await workflowCommand(api, positionals, args, scopedProject); return; }
  if (positionals[0] === "memory") { await memoryCommand(apiUrl, apiKey, positionals, scopedProject); return; }
  if (positionals[0] === "import") { await importCommand(api, positionals, args, scopedProject, cfgScope.data.default_agent_settings?.id); return; }
  if (positionals[0] === "delete") {
    const todoId = await rid(positionals[1]);
    if (!todoId) { process.stderr.write(`${RED}Usage: tfa-cli delete <todo-id>${RESET}\n`); process.exit(2); }
    await api.deleteTodo(todoId);
    process.stderr.write(`${GREEN}✅ Deleted ${todoId}${RESET}\n`);
    return;
  }
  if (positionals[0] === "start-now") {
    const todoId = await rid(positionals[1]);
    if (!todoId) { process.stderr.write(`${RED}Usage: tfa-cli start-now <todo-id>${RESET}\n`); process.exit(2); }
    await startNow(api, todoId);
    process.stderr.write(`${GREEN}✅ Started ${todoId}${RESET}\n`);
    return;
  }
  if (positionals[0] === "addmessage") {
    const [, todoArg, ...rest] = positionals;
    const todoId = await rid(todoArg);
    const content = rest.join(" ") || (await readStdin());
    if (!todoId || !content) { process.stderr.write(`${RED}Usage: tfa-cli addmessage <todo-id> "content"${RESET}\n`); process.exit(2); }
    const todo = await api.getTodo(todoId);
    // getTodo only returns agentSettingsId; addMessage needs the full settings
    // (the API asserts id+name+…), so fetch them when not inlined.
    const agent = todo.agentSettings || await api.getAgentSettings(todo.agentSettingsId);
    const msg = await api.addMessage(todo.projectId, content, agent, todoId);
    await linkToSpawningBlock(api, todoId);
    if (args.json) console.log(JSON.stringify(msg, null, 2));
    else process.stderr.write(`${GREEN}✅ Message added to ${todoId}${RESET}\n`);
    return;
  }

  if (positionals[0] === "show" && positionals[1] === "list") {
    // Positional todo-id wins. Explicit `--project` walks every todo so an
    // agent can find instances in other chats. Bare `show list` in an agent
    // shell still means this todo — both env vars are set there.
    const explicitProject = !!(args.project as string);
    const todoId = (await rid(positionals[2])) || (!explicitProject ? (getEnv("TODO_ID") || cfgScope.data.last_todo_id) : undefined);
    const projectId = todoId ? undefined : ((args.project as string) || getEnv("PROJECT_ID") || cfgScope.data.default_project_id);
    if (!todoId && !projectId) {
      process.stderr.write(`${RED}Usage: tfa-cli show list [todo-id] [--project <id>] [--renderer <name>]${RESET}\n`);
      process.exit(2);
    }
    const { items } = await api.listShows({ todoId, projectId, card: (args.renderer ?? args.card) as string | undefined });
    if (args.json) { console.log(JSON.stringify(items, null, 2)); return; }
    if (items.length === 0) {
      process.stderr.write(`${DIM}No show blocks in ${todoId || `project ${projectId}`}${RESET}\n`);
      return;
    }
    for (const it of items) {
      const kind = it.url ? `url ${it.url}` : it.target ? `→ ${it.target}` : (it.mime || "");
      const card = it.cardRef ? ` renderer=${it.cardRef}` : "";
      const link = it.display === "link" ? " link" : "";
      const shared = it.shareUrl ? `  ${it.shareUrl}` : "";
      console.log(`${it.ref}  ${it.title || it.filename || ""}  ${kind}${card}${link}${shared}`);
    }
    return;
  }

  // show rm|share|unshare <ref|alias>: `<todoId>:<alias>` as printed by `show`,
  // or a bare alias in the current todo.
  //   rm       take it down — block, link, every version
  //   share    make it public (prints the url)
  //   unshare  make it private again
  const showSub = positionals[1];
  // show ref <ref|alias> [todo-id]: re-post a show block (any todo) live at the chat bottom.
  if (positionals[0] === "show" && showSub === "ref") {
    const [, , ref, todoArg] = positionals;
    const here = (await rid(todoArg)) || getEnv("TODO_ID") || cfgScope.data.last_todo_id;
    if (!ref || !here) { process.stderr.write(`${RED}Usage: tfa-cli show ref <ref|alias> [todo-id]${RESET}\n`); process.exit(2); }
    const res = await api.showRef(here, await rref(ref));
    if (args.json) console.log(JSON.stringify(res, null, 2));
    else console.log(res.ref);
    return;
  }
  if (positionals[0] === "show" && (showSub === "rm" || showSub === "share" || showSub === "unshare")) {
    const arg = positionals[2];
    if (!arg) { process.stderr.write(`${RED}Usage: tfa-cli show ${showSub} <ref|alias>${RESET}\n`); process.exit(2); }
    const sep = arg.indexOf(":");
    const todoId = sep >= 0 ? await rid(arg.slice(0, sep)) : (getEnv("TODO_ID") || cfgScope.data.last_todo_id);
    const key = sep >= 0 ? arg.slice(sep + 1) : arg;
    if (!todoId || !key) { process.stderr.write(`${RED}show ${showSub}: need <todoId>:<alias> (no current todo)${RESET}\n`); process.exit(2); }
    if (showSub === "rm") {
      await api.removeShow(todoId, key);
      process.stderr.write(`${GREEN}✅ removed ${todoId}:${key}${RESET}\n`);
    } else if (showSub === "share") {
      const res = await api.shareShow(todoId, key);
      if (args.json) console.log(JSON.stringify(res, null, 2));
      else console.log(res.url);
    } else {
      await api.unshareShow(todoId, key);
      process.stderr.write(`${GREEN}✅ ${todoId}:${key} is private again${RESET}\n`);
    }
    return;
  }

  if (positionals[0] === "show") {
    const [, filePath, todoArg] = positionals;
    // Inside an agent shell the todo is implicit (TODOFORAI_TODO_ID); otherwise
    // fall back to the last todo this CLI touched.
    const todoId = (await rid(todoArg)) || aliasTodoId(args.alias) || getEnv("TODO_ID") || cfgScope.data.last_todo_id;
    if (!filePath || !todoId) { process.stderr.write(`${RED}Usage: tfa-cli show <file|-> [todo-id] [--title T] [--alias A] [--mime M] [--renderer <name>] [--link] [--force]${RESET}\n`); process.exit(2); }

    // `-` reads the bytes from stdin so any producer can pipe straight in
    // (`make_chart | todoforai-cli show -`). The bytes are stored either way.
    let bytes: Buffer, name: string, mime: string | undefined;
    if (filePath === "-") {
      const chunks: Buffer[] = [];
      for await (const c of process.stdin) chunks.push(c as Buffer);
      bytes = Buffer.concat(chunks);
      if (bytes.length === 0) { process.stderr.write(`${RED}No data on stdin${RESET}\n`); process.exit(1); }
      // --title is presentation metadata; it must not become the stored filename
      // (it would also silently drive mime detection). Use --mime for the type.
      name = "stdin";
    } else {
      const abs = resolve(filePath);
      if (!existsSync(abs)) { process.stderr.write(`${RED}File not found: ${filePath}${RESET}\n`); process.exit(1); }
      bytes = readFileSync(abs);
      // Bun.file() typed the blob from its extension; keep that so the multipart part
      // carries a mimetype and the server renders by it (--mime still overrides).
      mime = getMimeTypeFromFilename(abs) || undefined;
      name = path.basename(filePath);
    }
    // A cut-off image (head -c, interrupted download) still passes `file` and
    // dimension probes; the browser renders a strip and blank below. Refuse it
    // so the producer gets fixed instead of the viewer getting blamed.
    const truncated = truncatedImageReason(bytes);
    if (truncated) {
      if (!args.force) {
        process.stderr.write(`${RED}${name} looks truncated: ${truncated} (${bytes.length} bytes). Re-export it, or pass --force to show it anyway.${RESET}\n`);
        process.exit(1);
      }
      process.stderr.write(`${YELLOW}⚠ ${name} looks truncated: ${truncated} — showing anyway (--force)${RESET}\n`);
    }
    const blob = new Blob([bytes], { type: mime });

    const res = await api.showFile(todoId, blob, name, {
      title: args.title, alias: args.alias, mime: args.mime, card: (args.renderer ?? args.card) as string | undefined,
      display: args.link ? "link" : undefined,
    });
    if (args.json) console.log(JSON.stringify(res, null, 2));
    else console.log(res.shareUrl ? `${res.ref}  ${res.shareUrl}` : res.ref);
    return;
  }

  if (positionals[0] === "open") {
    const [, url, todoArg] = positionals;
    const todoId = (await rid(todoArg)) || aliasTodoId(args.alias) || getEnv("TODO_ID") || cfgScope.data.last_todo_id;
    if (!url || !todoId) { process.stderr.write(`${RED}Usage: tfa-cli open <url> [todo-id]${RESET}\n`); process.exit(2); }
    const res = await api.showUrl(todoId, url, { title: args.title, alias: args.alias });
    if (args.json) console.log(JSON.stringify(res, null, 2));
    else console.log(res.ref);
    return;
  }

  // Legacy alias of `tfa-device connect` (out of --help; agents may still call it).
  if (positionals[0] === "connect") {
    const keys = positionals.slice(1);
    const todoId = aliasTodoId(args.alias) || getEnv("TODO_ID") || cfgScope.data.last_todo_id;
    if (!keys.length || !todoId) { process.stderr.write(`${RED}Usage: tfa-device connect <key>… [--reason "why"]${RESET}\n`); process.exit(2); }
    // connect is device-bound (the backend reads the machine from the dst_ token),
    // so prefer the shell's device-session token over a stored user API key.
    const envToken = getEnv("API_TOKEN");
    const connectApi = !apiKey.startsWith("dst_") && envToken.startsWith("dst_")
      ? new ApiClient(apiUrl, envToken, args["user-id"] as string | undefined) : api;
    const res = await connectApi.showConnect(todoId, keys, { reason: args.reason as string | undefined, alias: args.alias as string | undefined });
    if (args.json) console.log(JSON.stringify(res, null, 2));
    else console.log(res.ref);
    return;
  }

  if (positionals[0] === "recommend") {
    // Reference an existing registry template as a recommendation card on a project.
    // Templates are created by `todoregistry-cli create` (which prints the id).
    // Two shapes: a registry template (--template <id>), or an inline card from --title.
    const templateId = (args.template as string) || positionals[1];
    const inlineTitle = !templateId && (args.title as string | undefined)?.trim();
    if (!templateId && !inlineTitle) {
      process.stderr.write(`${RED}Usage: tfa-cli recommend --template <id> | --title "..." [--note "why"] [--priority high|medium|low] [--group <slug> [--group-name "..."] [--group-description "..."]] [--project <id>]${RESET}\n`);
      process.exit(2);
    }
    let projectId = (args.project as string) || getEnv("PROJECT_ID") || cfgScope.data.default_project_id;
    if (!projectId) {
      const projects = await api.listProjects();
      projectId = projects.find((p: any) => p.project?.isDefault)?.project?.id || projects[0]?.project?.id;
    }
    if (!projectId) { process.stderr.write(`${RED}No project found — pass --project <id>${RESET}\n`); process.exit(2); }

    const priority = args.priority as ("high" | "medium" | "low" | undefined);
    if (priority && !["high", "medium", "low"].includes(priority)) {
      process.stderr.write(`${RED}--priority must be high, medium, or low${RESET}\n`);
      process.exit(2);
    }
    const rec = await api.recommend({
      projectId,
      // Inline spec: name = the row's title; description = the note (buildContent prints
      // name + description, so the title isn't repeated); body = what the agent is told on accept.
      ...(templateId ? { specId: templateId } : { template: {
        name: inlineTitle as string,
        description: (args.note as string) || (inlineTitle as string),
        body: (args.note as string) || (inlineTitle as string),
      } }),
      ...(args.title ? { title: args.title as string } : {}),
      ...(args.note ? { note: args.note as string } : {}),
      ...(priority ? { priority } : {}),
      ...(args.group ? { group: args.group as string } : {}),
      ...(args["group-name"] ? { groupName: args["group-name"] as string } : {}),
      ...(args["group-description"] ? { groupDescription: args["group-description"] as string } : {}),
    });
    if (args.json) console.log(JSON.stringify(rec, null, 2));
    else process.stderr.write(`${GREEN}✅ ✧ proposal ${rec?.id ?? ""} on project ${projectId}${RESET}\n`);
    return;
  }

  if (positionals[0] === "claim" && positionals[1] === "mint") {
    // Mint single-use /claim/<token> links that fork a project you own into a
    // fresh anonymous account per recipient. Minting makes the seed public, so it is never guessed:
    // `--seed` (or --project / the configured project).
    const seedProjectId = (args.seed as string) || (args.project as string) || getEnv("PROJECT_ID") || cfgScope.data.default_project_id;
    if (!seedProjectId) { process.stderr.write(`${RED}Usage: tfa-cli claim mint --seed <projectId> [--emails a@x,b@y] [--ttl <sec>]${RESET}\n`); process.exit(2); }
    const emails = (args.emails as string | undefined)?.split(",").map((e) => e.trim()).filter(Boolean);
    let ttlSec: number | undefined;
    if (args.ttl !== undefined) {
      ttlSec = Number(args.ttl);
      if (!Number.isFinite(ttlSec)) { process.stderr.write(`${RED}--ttl must be a number (seconds)${RESET}\n`); process.exit(2); }
    }
    const res = await fetch(`${apiUrl}${restBasePath(apiKey)}/claims/mint`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": apiKey },
      body: JSON.stringify({ seedProjectId, ...(emails?.length ? { emails } : {}), ...(ttlSec !== undefined ? { ttlSec } : {}) }),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    if (!res.ok) { process.stderr.write(`${RED}Mint failed: ${res.status} ${text}${RESET}\n`); process.exit(1); }
    const out = JSON.parse(text);
    if (args.json) console.log(JSON.stringify(out, null, 2));
    else for (const l of out.links) process.stdout.write(`${l.email ? `${l.email}\t` : ""}${CYAN}${l.url}${RESET}\n`);
    return;
  }

  if (positionals[0] === "next") {
    let projectId = (args.project as string) || getEnv("PROJECT_ID") || cfgScope.data.default_project_id;
    if (!projectId) {
      const projects = await api.listProjects();
      projectId = projects.find((p: any) => p.project?.isDefault)?.project?.id || projects[0]?.project?.id;
    }
    if (!projectId) { process.stderr.write(`${RED}No project found — pass --project <id>${RESET}\n`); process.exit(2); }

    // Ask the Business Analyzer for fresh recommendation cards. `--direction` is a
    // free-text steer sent as a chat message into the project's ongoing analyzer chat.
    const direction = (args.direction as string) || positionals.slice(1).join(" ").trim() || undefined;
    const res = await fetch(`${apiUrl}${restBasePath(apiKey)}/projects/${projectId}/recommendations/generate`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": apiKey },
      body: JSON.stringify({ projectId, ...(direction ? { direction } : {}) }),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    if (!res.ok) { process.stderr.write(`${RED}Generate failed: ${res.status} ${text}${RESET}\n`); process.exit(1); }
    const out = JSON.parse(text);
    if (args.json) console.log(JSON.stringify(out, null, 2));
    else process.stderr.write(`${GREEN}✅ Generating recommendations — analyzer todo ${out.todoId}${RESET}\n`);
    return;
  }

  if (args["list-agents"]) { await listAgentsCommand(api, { json: !!args.json, formatPath: formatPathWithTilde }); return; }

  if (args["list-models"]) {
    // Ids come back as `provider:openrouter-id` — copy-pasteable into --model.
    const ids = qualifiedModelIds(await api.listModels(), positionals[0]);
    if (args.json) console.log(JSON.stringify(ids, null, 2));
    else for (const id of ids) process.stderr.write(`${BRAND}${id}${RESET}\n`);
    return;
  }

  if (positionals[0] === "agent") { await agentCommand(api, positionals, args, formatPathWithTilde); return; }

  // ── list todos (read-only) ──
  if (positionals[0] === "list" || positionals[0] === "ls") {
    let defaultProjectId = (args.project as string) || getEnv("PROJECT_ID") || cfgScope.data.default_project_id;
    if (!defaultProjectId) {
      const projects = await api.listProjects();
      defaultProjectId = projects.find((p: any) => p.project?.isDefault)?.project?.id || projects[0]?.project?.id;
    }
    // Hand the raw post-`list` argv to the subcommand for its own parsing.
    const sub = process.argv.slice(process.argv.indexOf(positionals[0]) + 1);
    // Caller's user id for the default "mine" filter: env in agent shells, else
    // cached per token fingerprint (one validate call on first use / token rotation).
    const tokenFp = createHash("sha256").update(apiKey).digest("hex").slice(0, 16);
    const resolveUserId = async () => {
      const envId = getEnv("USER_ID");
      if (envId) return envId;
      const cached = cfgScope.cachedUserId(tokenFp);
      if (cached) return cached;
      const v = await api.validateApiKey();
      if (v.userId) cfgScope.setUserId(v.userId, tokenFp);
      return v.userId;
    };
    await listTodosCommand(api, defaultProjectId ?? undefined, sub, resolveUserId);
    return;
  }

  // ── inspect mode (read-only, no logo/tips) ──
  // Syntax: --inspect <todoId>[@<slice>]
  //   <slice> = Python-style on messages, e.g. :1, -3:, 5:10, 7
  if (args.inspect !== undefined) {
    const raw = String(args.inspect);
    const at = raw.indexOf("@");
    const todoId = await rid(at < 0 ? raw : raw.slice(0, at));
    const slice = at < 0 ? undefined : raw.slice(at + 1);
    if (!todoId) {
      process.stderr.write(`${RED}Error: --inspect requires a todoId${RESET}\n`);
      process.exit(2);
    }
    const todo = await api.getTodo(todoId!);
    if (args.json) {
      let messages = todo.messages || [];
      if (slice) {
        try { messages = applySlice(messages, slice); }
        catch (e: any) { process.stderr.write(`${RED}${e.message}${RESET}\n`); process.exit(2); }
      }
      const mode: InspectMode = args.debug ? "debug" : args.detailed ? "detailed" : "default";
      const format: InspectFormat = args["format-anthropic"] ? "anthropic" : "compact";
      process.stdout.write(JSON.stringify(toAnthropicShape(messages, mode, format), null, 2) + "\n");
      return;
    }
    const mode: InspectMode = args.debug ? "debug" : args.detailed ? "detailed" : "default";
    const format: InspectFormat = args["format-anthropic"] ? "anthropic" : "compact";
    // The project's own state (tfa-cli project states), while the todo is still on its base status.
    const stateDef = todo.state ? ((await api.listTodoStates(todo.projectId).catch(() => [])) as any[]).find(d => d.slug === todo.state && unseenStatus(todo.status) === d.base) : undefined;
    printFullChat(todo, getFrontendUrl(apiUrl, todoId!), slice, mode, format, args.full, stateDef?.name);
    return;
  }

  // ── logo ──
  if (process.stderr.isTTY) printLogo();

  // ── template mode ──
  if (args.template) {
    if (!args["no-bridge"] && !args["no-watch"]) await ensureBridgeRunning(apiUrl, apiKey);
    const templateId = args.template as string;

    // Fetch spec to show info
    const spec: RegistrySpec = await api.getRegistrySpec(templateId);
    process.stderr.write(`${DIM}Template:${RESET} ${BRAND}${spec.name}${RESET}\n`);
    if (spec.description) process.stderr.write(`${DIM}${spec.description}${RESET}\n`);

    // Resolve project — ignore a cached default the account can no longer access
    const projects = await api.listProjects();
    let projectId = (args.project as string) || getEnv("PROJECT_ID");
    if (!projectId) {
      const cached = cfgScope.data.default_project_id;
      projectId = (cached && projects.some((p: any) => getItemId(p) === cached) ? cached : null)
        || projects.find((p: any) => p.project?.isDefault)?.project?.id
        || projects[0]?.project?.id;
    }
    if (!projectId) { process.stderr.write("Error: No project found\n"); process.exit(1); }

    // Trailing prompt overrides the spec's default user message (spec name+description);
    // `start <id>` consumed positionals[1], so skip it there.
    const promptWords = positionals[0] === "start" ? positionals.slice(2) : positionals;
    const content = (promptArg(promptWords) ?? "").trim();
    const todo = await api.startFromSpec(projectId, templateId, {
      ...(content ? { content } : {}),
      ...(groupTag ? { groupTag } : {}),
      ...(groupName ? { groupName } : {}),
      ...(startAt ? { scheduledTimestamp: startAt } : {}),
    });
    const todoId = todo.id;
    cfgScope.setLastTodoId(todoId);

    const frontendUrl = getFrontendUrl(apiUrl, todoId);

    if (args.json) {
      console.log(JSON.stringify({ ...todo, frontend_url: frontendUrl }, null, 2));
    } else if (args["no-watch"]) {
      // --no-watch: this is the whole output — confirm start on stdout for machine callers
      console.log(`created ${todoId}`);
      describeStart(startAt);
    } else {
      process.stderr.write(`${DIM}TODO:${RESET} ${CYAN}${frontendUrl}${RESET}\n`);
    }

    if (!args["no-watch"]) {
      const ws = new FrontendWebSocket(apiUrl, apiKey);
      setActiveRun({ ws, projectId, todoId });
      await ws.connect();
      const autoApprove = !!args["dangerously-skip-permissions"];
      let agent: any = todo.agentSettings || { id: todo.agentSettingsId };
      if (args["allow-all"]) {
        const perms = agent.permissions || { allow: [], ask: [], deny: [] };
        agent = { ...agent, permissions: { ...perms, allow: [...(perms.allow || []), "*:*"] } };
      }

      await watchTodo(ws, todoId, projectId, {
        json: !!args.json, autoApprove, agentSettings: agent, apiUrl: api.apiUrl,
      });

      if (!args["non-interactive"]) {
        process.stderr.write(`\n${"─".repeat(40)}\n`);
        await interactiveLoop(ws, api, todoId, projectId, agent, !!args.json, autoApprove, cfg);
      }

      await ws.close();
    }
    return;
  }

  // Validate if --safe
  if (args.safe) {
    const v = await api.validateApiKey();
    if (!v.valid) { process.stderr.write(`Error: ${v.error}\n`); process.exit(1); }
    process.stderr.write(`API key valid (user: ${v.userId})\n`);
  }

  // ── resume mode ──
  if (args.resume || args.continue) {
    if (!args["no-bridge"]) await ensureBridgeRunning(apiUrl, apiKey);
    const todoId = (await rid(args.resume as string)) || cfgScope.data.last_todo_id;
    if (!todoId) { process.stderr.write("Error: No recent todo found\n"); process.exit(1); }

    const todo = await api.getTodo(todoId);
    const projectId = todo.projectId;
    // getTodo only returns agentSettingsId; addMessage needs the full settings (id+name+…),
    // so fetch them when the todo didn't inline them.
    let agent = todo.agentSettings || await api.getAgentSettings(todo.agentSettingsId);
    if (args.model) agent = { ...agent, model: args.model };

    // Display existing messages
    for (const msg of todo.messages || []) {
      const role = msg.role === "user" ? `${CYAN}You${RESET}` : `${GREEN}AI${RESET}`;
      process.stderr.write(`${role}: ${(msg.content || "").slice(0, 200)}\n`);
    }

    process.stderr.write(`\n${"─".repeat(40)}\nResumed: ${CYAN}${getFrontendUrl(apiUrl, todoId)}${RESET}\n`);

    const ws = new FrontendWebSocket(apiUrl, apiKey);
    await ws.connect();

    // A prompt passed on resume (positional or stdin) is appended to the existing
    // todo and watched — same as the create path. Without it we'd just idle in the
    // interactive loop, so `-n` resume would detach having sent nothing.
    const autoApprove = !!args["dangerously-skip-permissions"];
    const followUp = promptArg(positionals) ?? (process.stdin.isTTY ? "" : await readStdin());
    if (followUp) {
      cfg.addToHistory(followUp);
      await appendTracked(api, ws, projectId, followUp, agent, todoId);
      await linkToSpawningBlock(api, todoId);
      await watchTodo(ws, todoId, projectId, { json: !!args.json, autoApprove, agentSettings: agent, apiUrl: api.apiUrl });
    }
    if (!args["non-interactive"]) {
      await interactiveLoop(ws, api, todoId, projectId, agent, !!args.json, autoApprove, cfg);
    }
    await ws.close();
    return;
  }

  if (args["user-id"] && !args["no-watch"]) {
    process.stderr.write("Error: --user-id uses admin HTTP impersonation and requires --no-watch\n");
    process.exit(2);
  }

  // Validate the prompt before spawning bridges/sockets: unquoted words or a
  // lone word are mistyped commands, never a todo.
  const argPrompt = promptArg(positionals);

  // ── start independent work early ──
  const ws = args["no-watch"] ? null : new FrontendWebSocket(apiUrl, apiKey);
  const wsReady = ws ? ws.connect() : null;
  // --isolated replaces the persistent bridge with its own ephemeral one, so
  // never auto-spawn the daemon alongside it.
  const bridgeReady = !args["no-bridge"] && !args["no-watch"] && !args.isolated
    ? ensureBridgeRunning(apiUrl, apiKey)
    : null;
  // Ephemeral todo-scoped bridge (mayfly): the todoId is minted HERE so the
  // bridge can register under `mayfly-<todoId>` before the todo exists; the
  // create below then reuses the same id. Workspace = --path/cwd. While the
  // bridge lives, the backend scopes this todo's dispatches to EXACTLY it.
  const isolatedTodoId = args.isolated ? randomUUID() : undefined;
  const mayfly = isolatedTodoId
    ? await spawnMayflyBridge(apiUrl, isolatedTodoId, realpathSync(resolve((args.path as string) || ".")), { debug: !!args.debug, apiKey })
    : null;
  if (mayfly) {
    process.stderr.write(`${DIM}Isolated bridge:${RESET} ${CYAN}mayfly-${isolatedTodoId}${RESET}\n`);
    stopRunOnExit(); // the run dies with this bridge anyway — stop it cleanly
    onShutdown(mayfly.stop);
    // The todo is scoped to this bridge alone — without it the agent can only fail.
    mayfly.child.on("exit", (code, sig) => {
      if (!mayfly.stopped()) void shutdown(1, `${RED}Error: isolated bridge died (${sig ?? `code ${code}`}) — stopping todo${RESET}`);
    });
  }

  // ── pre-resolve agent by --agent name or --path ──
  let preMatchedAgent: any = null;
  let agents: any[] | null = null;

  if (args.agent) {
    agents = await api.listAgentSettings();
    const { match, ambiguous } = resolveAgentMatch(agents, args.agent as string);
    if (ambiguous) {
      process.stderr.write(`Error: Ambiguous agent '${args.agent}' — ${ambiguous.length} matches. Re-run with the exact id:\n`);
      for (const a of ambiguous) process.stderr.write(`  ${getDisplayName(a)}  ${DIM}${getItemId(a)}${RESET}\n`);
      process.exit(1);
    }
    if (!match) {
      process.stderr.write(`Error: Agent '${args.agent}' not found\n`);
      process.exit(1);
    }
    preMatchedAgent = match;
    cfgScope.setDefaultAgent(getDisplayName(preMatchedAgent), preMatchedAgent);
  } else {
    // Resolve from --path or cwd
    const pathArg = (args.path as string) || ".";
    const resolved = realpathSync(resolve(pathArg));
    const matches = await api.listAgentSettings({ workspacePath: resolved });
    if (matches.length > 0) {
      preMatchedAgent = matches[0];
      cfgScope.setDefaultAgent(getDisplayName(preMatchedAgent), preMatchedAgent);
    } else if (args.path) {
      // Explicit --path with no match — auto-create
      process.stderr.write(`No agent found for '${formatPathWithTilde(resolved)}', creating one...\n`);
      try {
        preMatchedAgent = await autoCreateAgent(api, resolved);
        cfgScope.setDefaultAgent(getDisplayName(preMatchedAgent), preMatchedAgent);
      } catch (e: any) {
        process.stderr.write(`Error: Failed to auto-create agent: ${e.message}\n`);
        process.exit(1);
      }
    } else if (getEnv("AGENT_SETTINGS_ID")) {
      // Agent shell: the bridge exports the calling todo's agent, so a spun-off todo
      // runs on it instead of auto-creating an agent per working folder.
      const id = getEnv("AGENT_SETTINGS_ID");
      preMatchedAgent = (await api.listAgentSettings()).find((a: any) => getItemId(a) === id) ?? null;
    }
  }

  if (preMatchedAgent) {
    const paths = getAgentWorkspacePaths(preMatchedAgent);
    const pathLabel = paths.length === 1 ? "Path" : "Paths";
    const pathStr = paths.length === 1 
      ? formatPathWithTilde(paths[0]) 
      : JSON.stringify(paths.map(formatPathWithTilde));
    const model = (args.model as string) || preMatchedAgent.model;
    const modelSuffix = model ? ` ${DIM}│ Model:${RESET} ${CYAN}${model}${RESET}` : "";
    process.stderr.write(
      `${DIM}Agent:${RESET} ${BRAND}${getDisplayName(preMatchedAgent)}${RESET} ${DIM}│ ${pathLabel}:${RESET} ${CYAN}${pathStr}${RESET}${modelSuffix}\n`,
    );
  }
  process.stderr.write(`${DIM}Tip: ${randomTip()}${RESET}\n`);

  // ── read content ──
  const content = argPrompt ?? (await readStdin());

  // ── select project + agent ──
  // Env inheritance: an agent shell exports TODOFORAI_PROJECT_ID for its todo's
  // project, so spun-off todos land in the SAME project by default instead of
  // whatever project this machine's config last cached. --project still wins.
  const envProjectId = getEnv("PROJECT_ID");
  const hasProject = args.project || envProjectId || cfgScope.data.default_project_id;
  const storedAgent = cfgScope.data.default_agent_settings;
  const hasAgent = preMatchedAgent || (storedAgent?.id && !args.agent);

  let projects: any[] | null = null;
  if (!hasProject || !hasAgent || args.safe || args.debug) {
    projects = await api.listProjects();
    if (!hasAgent && !agents) agents = await api.listAgentSettings();
  }

  // Select project
  let projectId: string;
  let projectName: string;
  if (args.project || envProjectId) {
    projectId = (args.project as string) || envProjectId;
    projectName = projectId;
    if (projects) {
      const match = projects.find((p: any) => getItemId(p) === projectId);
      if (match) projectName = getDisplayName(match);
    }
  } else if (cfgScope.data.default_project_id && !projects) {
    projectId = cfgScope.data.default_project_id;
    projectName = cfgScope.data.default_project_name || projectId;
  } else {
    const sel = await selectProject(
      projects!,
      cfgScope.data.default_project_id,
      (id, name) => cfgScope.setDefaultProject(id, name),
    );
    projectId = sel.id;
    projectName = sel.name;
  }

  // Select agent
  let agent: any;
  if (preMatchedAgent) {
    agent = preMatchedAgent;
  } else if (storedAgent?.id && !agents) {
    agent = storedAgent;
  } else {
    agent = await selectAgent(
      agents!,
      cfgScope.data.default_agent_name,
      (name, settings) => cfgScope.setDefaultAgent(name, settings),
    );
  }

  // The frontend socket must be connected to avoid missing early events, and
  // the local bridge must be online before the backend snapshots available devices.
  if (wsReady) await wsReady;
  if (bridgeReady) await bridgeReady;

  // ── create todo ──
  if (args.model) agent = { ...agent, model: args.model };
  if (args["raw-sysmsg"]) {
    const sysmsg = readFileSync(resolve(args["raw-sysmsg"] as string), "utf-8");
    agent = { ...agent, systemMessage: sysmsg, systemMessageMode: "raw" };
  }
  if (args["allow-all"]) {
    const perms = agent.permissions || { allow: [], ask: [], deny: [] };
    agent = { ...agent, permissions: { ...perms, allow: [...(perms.allow || []), "*:*"] } };
  }
  cfg.addToHistory(content);
  // From here on the run exists server-side: an exit detaches (--isolated: stops).
  // A signal while the create is in flight waits for it (see trackStart).
  const created = api.addMessage(projectId, content, agent, isolatedTodoId, undefined, startAt, groupTag || undefined, groupName);
  if (ws) trackStart(ws, projectId, created.then((t: any) => t.id));
  let todo: any;
  try {
    todo = await created;
  } catch (e: any) {
    // Cached default project may belong to another account or be deleted.
    // Only clear the cache when the cache actually picked the project — an
    // env-selected (TODOFORAI_PROJECT_ID) 403 is not the cache's fault.
    if (!args.project && !envProjectId && cfgScope.data.default_project_id === projectId && /failed: 403/.test(e.message || "")) {
      cfgScope.clearDefaultProject();
      // Throw, not exit: an in-progress shutdown owns the exit (finish defers to it).
      throw new Error(`Not authorized for cached default project ${projectName} (${projectId}) — cleared it. Re-run to pick a project.`);
    }
    throw e;
  }
  const actualTodoId = todo.id || randomUUID();
  cfgScope.setLastTodoId(actualTodoId);

  await linkToSpawningBlock(api, actualTodoId);

  const frontendUrl = getFrontendUrl(apiUrl, actualTodoId);

  if (args.json) {
    console.log(JSON.stringify({ ...todo, frontend_url: frontendUrl }, null, 2));
  } else if (!ws) {
    // --no-watch: this is the whole output — confirm start on stdout for machine callers
    console.log(`created ${actualTodoId}`);
    describeStart(startAt);
  } else {
    process.stderr.write(`${DIM}TODO:${RESET} ${CYAN}${frontendUrl}${RESET}\n`);
  }

  // ── watch ──
  if (ws) {
    const autoApprove = !!args["dangerously-skip-permissions"];

    await watchTodo(ws, actualTodoId, projectId, {
      json: !!args.json,
      autoApprove,
      agentSettings: agent,
      apiUrl: api.apiUrl,
    });

    // ── interactive follow-up ──
    if (!args["non-interactive"]) {
      process.stderr.write(`\n${"─".repeat(40)}\n`);
      await interactiveLoop(ws, api, actualTodoId, projectId, agent, !!args.json, autoApprove, cfg);
    }

    await ws.close();
  }
  mayfly?.stop();
}

// Preserve any exit code set during the run (e.g. watchTodo on a non-success
// terminal status); `process.exit(0)` would mask a failed run as success.
// finish() defers to an in-progress shutdown, which owns the exit.
main().then(() => finish(process.exitCode ?? 0)).catch((e) => {
  process.stderr.write(`Error: ${e.message}\n`);
  finish(1);
});
