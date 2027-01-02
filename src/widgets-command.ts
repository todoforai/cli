// Deprecated legacy alias: `tfa-cli widgets …` runs `tfa-show widgets …` (the shared command) in-process. Out of --help.

import type { ApiClient } from "@shared/api";
import { showCli } from "@shared/fbe/shellCli/show";
import { runShared } from "./shell-io";

export async function widgetsCommand(api: ApiClient, positionals: string[], args: Record<string, any>, projectId?: string) {
  const flags = [args.json && "--json", args.title !== undefined && ["--title", String(args.title)], args.group && ["--group", String(args.group)]].filter(Boolean).flat() as string[];
  await runShared(showCli, ["widgets", ...flags, "--", ...positionals.slice(1)], api, projectId);
}
