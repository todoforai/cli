import { afterEach, expect, test } from "bun:test";
import { chatCommand } from "./chat-command";

const chats = [
  { id: "c1", teamId: "t", kind: "group", name: "sales", createdBy: "me", createdAt: 0, memberIds: ["me", "bo"], lastSeq: 2, lastAt: 2, readReceipts: true, unread: 1, muted: false },
  { id: "c2", teamId: "t", kind: "dm", createdBy: "me", createdAt: 0, memberIds: ["me", "bo"], lastSeq: 0, lastAt: 1, readReceipts: true, unread: 0, muted: false },
];
const teams = [{ id: "t", members: [{ id: "me", name: "Marcell" }, { id: "bo", name: "Bence Kovács" }] }];

function fakeApi() {
  const calls: { method: string; args: any }[] = [];
  const api = {
    validateApiKey: async () => ({ valid: true, userId: "me" }),
    invokeWidget: async (_w: string, method: string, args?: any) => {
      calls.push({ method, args });
      if (method === "list") return chats;
      if (method === "teams") return teams;
      if (method === "page") return { messages: [{ id: "m2", chatId: "c1", seq: 2, authorId: "bo", body: "hi", at: 2 }], reads: {}, hasMore: false };
      if (method === "post") return { id: "m3", chatId: args.to.includes("@") ? "c2" : args.to, seq: 3, authorId: "me", body: args.body, at: 3, ...(args.agentId && { via: { agentId: args.agentId, name: "Sales AI" } }) };
    },
  };
  return { api, calls };
}
const out: string[] = [];
const log = console.log;
afterEach(() => { console.log = log; out.length = 0; delete process.env.TODOFORAI_AGENT_SETTINGS_ID; });

test("send resolves a chat by name, a DM by email, and marks an agent shell's message", async () => {
  const { api, calls } = fakeApi();
  process.env.TODOFORAI_AGENT_SETTINGS_ID = "ag1";
  await chatCommand(api as any, ["chat", "send", "#sales", "Acme", "accepted"], {});
  expect(calls.at(-1)).toMatchObject({ method: "post", args: { to: "c1", body: "Acme accepted", agentId: "ag1" } });
  await chatCommand(api as any, ["chat", "send", "bo@x.com", "hello"], {});
  expect(calls.at(-1)?.args.to).toBe("bo@x.com");
});

test("list names a DM by the other person; read --unread shows only the new ones", async () => {
  const { api } = fakeApi();
  console.log = (s: string) => out.push(s);
  await chatCommand(api as any, ["chat", "list"], { json: true });
  expect(JSON.parse(out[0]).map((c: any) => c.title)).toEqual(["sales", "Bence Kovács"]);
  out.length = 0;
  await chatCommand(api as any, ["chat", "read", "sales"], { unread: true });
  expect(out.join("\n")).toContain("Bence Kovács");
});
