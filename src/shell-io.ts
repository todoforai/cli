/** Runs a shared tfa-* command (shared-fbe shellCli) in-process: the legacy `tfa-cli widgets` / `tfa-cli chat` aliases. */
import { readFileSync, statSync } from "fs";
import { basename, resolve } from "path";
import type { ApiClient } from "@shared/api";
import { restBasePath } from "@shared/api";
import { runShellCli } from "@shared/fbe/shellCli";
import type { CliHttpReply, CliIo, ShellCli } from "@shared/fbe/shellCli/core";
import { getEnv } from "./args";

export async function runShared(cli: ShellCli, argv: string[], api: ApiClient, projectId?: string) {
  const send = async (path: string, init: RequestInit): Promise<CliHttpReply> => {
    const res = await fetch(`${api.apiUrl}${restBasePath(api.apiKey)}${path}`, { ...init, headers: { ...init.headers, "x-api-key": api.apiKey } });
    const bytes = new Uint8Array(await res.arrayBuffer());
    return { status: res.status, text: new TextDecoder().decode(bytes), bytes };
  };
  const io: CliIo = {
    http: (method, path, json) => send(path, json === undefined ? { method } : { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(json) }),
    upload: (path, fields, file, method = "POST") => {
      const form = new FormData();
      for (const [k, v] of Object.entries(fields)) form.append(k, v);
      if (file) form.append("file", new Blob([file.bytes as Uint8Array<ArrayBuffer>], { type: file.type }), file.name);
      return send(path, { method, body: form });
    },
    stdin: async () => process.stdin.isTTY ? null : readFileSync(0),
    file: async (p) => { const abs = resolve(p); try { return statSync(abs).isFile() ? { name: basename(abs), bytes: readFileSync(abs) } : null; } catch { return null; } },
    env: { todoId: getEnv("TODO_ID"), projectId, agentSettingsId: getEnv("AGENT_SETTINGS_ID") || undefined, timeZone: getEnv("TIMEZONE") || undefined, cwd: process.cwd(), stdoutTty: !!process.stdout.isTTY },
  };
  const r = await runShellCli(cli, argv, io);
  process.stdout.write(r.stdout);
  process.stderr.write(r.stderr);
  process.exitCode = r.code;
}
