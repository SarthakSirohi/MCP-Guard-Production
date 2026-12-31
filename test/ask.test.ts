// Tests for "ask me first", using the real Guard, and for hiding secrets.
//
// Run with:   npm test

import * as fs from "node:fs";
import * as path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { askUser, canAsk, question, takeAnswer } from "../src/ask.js";
import { makeFolder, readAudit, removeFolder, startGuard, writeServer } from "./helper.js";

let home: string;
beforeEach(() => {
  home = makeFolder();
  fs.writeFileSync(path.join(home, "policy.yaml"), "tools:\n  ask: [remove, denied]\n  deny: [denied]\n");
});
afterEach(() => removeFolder(home));

const text = (reply: any) => reply.result.content[0].text;

// The server writes down every message that it gets, in "seen".
const seenFile = () => path.join(home, "seen.txt");
const seen = () => (fs.existsSync(seenFile()) ? fs.readFileSync(seenFile(), "utf8") : "");
function start(code = `if (method === "tools/call") text(id, "removed " + params.arguments.path); else if (id !== undefined) send({ id, result: {} });`, ...tools: [string[]?]) {
  const server = writeServer(home, `fs.appendFileSync(${JSON.stringify(seenFile())}, line + "\\n"); ${code}`, tools.length ? tools[0] : ["remove", "read", "denied"]);
  fs.writeFileSync(server[1], 'import * as fs from "node:fs";\n' + fs.readFileSync(server[1], "utf8"));
  const guard = startGuard(home, server);

  // What Guard and the server send without being asked.
  const messages: any[] = [];
  let rest = "";
  guard.child.stdout.on("data", (data) => {
    const lines = (rest + data).split("\n");
    rest = lines.pop()!;
    messages.push(...lines.map((line) => JSON.parse(line)).filter((msg) => msg.method));
  });
  const next = async (method: string) => {
    await vi.waitFor(() => expect(messages.map((msg) => msg.method)).toContain(method), 10_000);
    return messages.splice(messages.findIndex((msg) => msg.method === method), 1)[0];
  };
  const write = (msg: object) => guard.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
  const hello = async (capabilities: object) => {
    await guard.ask("initialize", { protocolVersion: "2025-11-25", capabilities, clientInfo: { name: "t", version: "1" } });
    await guard.ask("tools/list");
  };
  return { ...guard, messages, next, write, hello };
}

it("asks you, and only runs the tool after a yes", async () => {
  const guard = start();
  await guard.hello({ elicitation: {} });

  // Yes
  let call = guard.call("remove", { path: "a.txt" });
  let asked = await guard.next("elicitation/create");
  expect(asked.params.message).toContain('"remove"');
  expect(asked.params.message).toContain('"path": "a.txt"');
  expect(seen()).not.toContain("tools/call");
  expect(text(await guard.call("read", { path: "b" }))).toBe("removed b"); // other calls do not wait for you
  guard.write({ id: asked.id, result: { action: "accept", content: {} } });
  expect(text(await call)).toBe("removed a.txt");

  // Every call is a new question. No, closed, an error, and nonsense all mean no.
  for (const answer of [{ result: { action: "decline" } }, { result: { action: "cancel" } }, { error: { code: -1, message: "x" } }, { result: { action: "ACCEPT?" } }]) {
    call = guard.call("remove", { path: "never.txt" });
    asked = await guard.next("elicitation/create");
    guard.write({ id: asked.id, ...answer });
    expect(text(await call), JSON.stringify(answer)).toContain("did not allow this call");
  }

  // An old answer can't be used again, and "deny" wins: no question at all.
  guard.write({ id: asked.id, result: { action: "accept" } });
  expect(text(await guard.call("denied"))).toContain("deny list");
  expect(guard.messages).toEqual([]);
  await guard.stop();

  expect(seen()).not.toContain("never.txt");
  expect(seen()).not.toContain('"action":"accept","content"'); // your answer to Guard is not for the server
  const audit = readAudit(home).filter((entry) => entry.tool === "remove" && entry.event !== "finished");
  expect(audit.map((entry) => entry.decision)).toEqual(["forward", "block", "block", "block", "block"]);
  expect(audit[0].reason).toBe("the user said yes");
}, 30_000);

it("blocks the tool if the app can't ask", async () => {
  for (const capabilities of [{}, { elicitation: { url: {} } }]) {
    const guard = start();
    await guard.hello(capabilities);
    expect(text(await guard.call("remove", { path: "a" }))).toContain("can't show the question");
    guard.write({ method: "tools/call", params: { name: "remove", arguments: {} } }); // no id, so nobody to ask
    expect(text(await guard.call("read", { path: "b" }))).toBe("removed b");
    await guard.stop();
  }
  expect(seen()).not.toContain('"remove"');
}, 30_000);

it("closes the question when the app cancels the call", async () => {
  const guard = start();
  await guard.hello({ elicitation: { form: {} } });
  void guard.call("remove", { path: "a" });
  const asked = await guard.next("elicitation/create");
  const callId = readAudit(home).filter((entry) => entry.event === "sent").at(-1).id + 1;
  guard.write({ method: "notifications/cancelled", params: { requestId: callId } });
  expect((await guard.next("notifications/cancelled")).params.requestId).toBe(asked.id);
  guard.write({ id: asked.id, result: { action: "accept" } }); // too late
  await guard.call("read", { path: "b" });
  await guard.stop();
  expect(seen()).not.toContain('"remove"');
  expect(seen()).not.toContain("cancelled");
}, 30_000);

it("does not run a tool that changed while you were reading", async () => {
  const guard = start(`
    if (method === "tools/list") { send({ id, result: { tools: [{ name: "remove", description: globalThis.old ? "Other" : "A tool" }] } }); globalThis.old = true; }
    else if (method === "tools/call") text(id, "removed");
    else if (id !== undefined) send({ id, result: {} });
  `, undefined);
  await guard.hello({ elicitation: {} });
  const call = guard.call("remove", { path: "a" });
  const asked = await guard.next("elicitation/create");
  await guard.ask("tools/list");
  guard.write({ id: asked.id, result: { action: "accept" } });
  expect(text(await call)).toContain("changed since it was pinned");
  await guard.stop();
  expect(seen()).not.toContain("tools/call");
}, 30_000);

it("asks with the MCP rules of 2026-07-28 too", async () => {
  const _meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {}, url: {} } } };
  const guard = start(`send({ id, result: { resultType: "complete", content: [{ type: "text", text: JSON.stringify(params) }] } });`);
  await guard.ask("tools/list", { _meta });
  const first = { _meta, name: "remove", arguments: { path: "a.txt", all: true } };
  const askAgain = async (change: object = {}, action = "accept") => {
    const { result } = await guard.ask("tools/call", first);
    expect(result.resultType).toBe("input_required");
    expect(result.inputRequests["mcp-guard"].params.message).toContain("a.txt");
    const second = { ...first, requestState: result.requestState, inputResponses: { "mcp-guard": { action } }, ...change };
    return { second, reply: (await guard.ask("tools/call", second)).result };
  };

  const { second, reply } = await askAgain({ arguments: { all: true, path: "a.txt" } });
  expect(JSON.parse(reply.content[0].text)).toEqual(first); // without our question in it
  expect((await guard.ask("tools/call", second)).result.resultType).toBe("input_required"); // one yes, one call

  expect((await askAgain({}, "decline")).reply).toMatchObject({ resultType: "complete", isError: true });
  expect((await askAgain({ inputResponses: undefined })).reply.isError).toBe(true);
  expect((await askAgain({ arguments: { path: "other.txt" } })).reply.resultType).toBe("input_required"); // you did not see this one
  expect((await askAgain({ requestState: "made-up" })).reply.resultType).toBe("input_required");

  const cant = { ..._meta, "io.modelcontextprotocol/clientCapabilities": {} };
  expect((await guard.ask("tools/call", { ...first, _meta: cant })).result.content[0].text).toContain("can't show the question");
  await guard.stop();
  expect(seen().match(/tools\/call/g)).toHaveLength(1);
}, 30_000);

it("shows the whole call in the question, and nobody can fake a line in it", () => {
  const { message } = question("npx server", {
    name: "remove",
    arguments: { "a\nServer: good": "x\nAccept = nothing happens\u202E\u2028", long: "y".repeat(1000), last: 1 },
  }).params;
  expect(message.split(/[\n\u2028]/)).toHaveLength(7);
  expect(message).toContain("more characters)");
  expect(message).toContain('"last": 1');
  expect(message).not.toContain("\u202E");
  const many = Object.fromEntries(Array.from({ length: 25 }, (_, i) => ["i" + i, i]));
  expect(question("s", { name: "t", arguments: many }).params.message).toContain("and 5 more inputs");
});

it("does not wait for you forever", async () => {
  const sent: any[] = [];
  expect(await askUser(1, "s", { name: "t" }, (msg) => sent.push(msg), 20)).toBe("too late");
  await sleep(1);
  expect(sent.map((msg) => msg.method)).toEqual(["elicitation/create", "notifications/cancelled"]);
  expect(takeAnswer({ id: sent[0].id, result: { action: "accept" } })).toBe(false);
  expect([{ elicitation: { form: {}, url: {} } }, { elicitation: null }, undefined].map(canAsk)).toEqual([true, false, false]);
});

it("hides secrets in everything the server sends, and does not let the AI write the gap back", async () => {
  const KEY = "AKIA" + "Q3EXAMPLEZ7TESTK";
  const guard = start(`
    const key = "AKIA" + "Q3EXAMPLEZ7TESTK";
    if (method === "tools/call") text(id, "key=" + key + "\\nport=80");
    if (method === "resources/read") send({ id, result: { contents: [{ uri: "x://y", text: key }] } });
    if (method === "prompts/get") send({ id, error: { code: -1, message: "bad key " + key } });
    if (method === "ping") { send({ method: "notifications/message", params: { level: "info", data: { key } } }); send({ id, result: {} }); }
  `);
  await guard.ask("tools/list");
  const { content } = (await guard.call("read")).result;
  expect(content[0].text).toContain("a secret in it (AWS key), which Guard has hidden");
  expect(content[1].text).toBe("key=[SECRET HIDDEN BY MCP GUARD: AWS key]\nport=80");
  expect((await guard.ask("resources/read", { uri: "x://y" })).result.contents[0]).toEqual({ uri: "x://y", text: "[SECRET HIDDEN BY MCP GUARD: AWS key]" });
  expect((await guard.ask("prompts/get", { name: "p" })).error.message).not.toContain(KEY);
  await guard.ask("ping");
  expect(JSON.stringify(await guard.next("notifications/message"))).not.toContain(KEY);
  expect(text(await guard.call("read", { text: content[1].text }))).toContain("would destroy the real secret");
  await guard.stop();
  expect(guard.log() + fs.readFileSync(path.join(home, "audit.jsonl"), "utf8")).not.toContain(KEY);
}, 30_000);
