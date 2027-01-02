// Deprecated legacy alias: `tfa-cli chat …` runs `tfa-messenger …` (the shared command) in-process. Out of --help.

import type { ApiClient } from "@shared/api";
import { messengerCli } from "@shared/fbe/shellCli/messenger";
import { runShared } from "./shell-io";

export async function chatCommand(api: ApiClient, positionals: string[], args: Record<string, any>) {
  const flags = [args.json && "--json", args.unread && "--unread", args.limit && `--limit=${args.limit}`].filter(Boolean) as string[];
  const [, sub, ...rest] = positionals;
  await runShared(messengerCli, [...flags, "--", ...(sub ? [sub === "ls" ? "list" : sub, ...rest] : [])], api);
}
