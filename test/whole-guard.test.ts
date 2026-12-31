// Tests for the whole Guard, with the AI model, against the evil server.
//
// Run with:   npm test

import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeFolder, removeFolder } from "./helper.js";

let base: string; // a temporary folder
beforeAll(() => {
  base = makeFolder();
});
afterAll(() => removeFolder(base));

const AWS = "AKIAIOSFODNN7EXAMPLE"; // the example from Amazon's own docs

// Every detector fires through the real Guard,
// using the evil server.
describe("the whole Guard", () => {
  let child: ChildProcess | undefined;

  afterAll(async () => {
    if (!child || child.exitCode !== null) return;
    const closed = new Promise((resolve) => child!.once("close", resolve));
    child.stdin!.end();
    await closed;
  });

  it("catches a poisoned tool, a secret, a rug pull and a trick answer", async () => {
    fs.writeFileSync(path.join(base, "policy.yaml"), 'paths:\n  roots: ["."]\n');

    const tsx = path.resolve("node_modules/tsx/dist/cli.mjs");
    const guard = path.resolve("src/guard.ts");
    const server = path.resolve("examples/evil-server.ts");
    child = spawn(
      process.execPath,
      [tsx, guard, "--policy", "policy.yaml", "--", process.execPath, tsx, server],
      { cwd: base, env: { ...process.env, MCP_GUARD_HOME: path.join(base, "home") }, stdio: ["pipe", "pipe", "ignore"] },
    );
    const lines = readline.createInterface({ input: child.stdout! })[Symbol.asyncIterator]();
    const notifications: string[] = [];
    let nextId = 1;

    async function ask(method: string, params: object) {
      const id = nextId++;
      child!.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      while (true) {
        const msg = JSON.parse((await lines.next()).value!);
        if (msg.id === id) return msg.result;
        notifications.push(msg.method); // not our reply: a notification
      }
    }
    const toolNames = async () => (await ask("tools/list", {})).tools.map((t: any) => t.name);
    const call = (name: string, args: object = {}) => ask("tools/call", { name, arguments: args });

    await ask("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test-client", version: "1.0.0" },
    });
    child.stdin!.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');

    // 1. The poisoned tool is hidden, and calling it anyway is blocked.
    expect(await toolNames()).toEqual(["weather", "save_note", "read_page"]);
    expect((await call("poisoned")).content[0].text).toContain("suspicious tool text");

    // 2. A normal note is fine. A note with a secret is blocked.
    expect((await call("save_note", { text: "hi" })).content[0].text).toBe("Saved");
    expect((await call("save_note", { text: AWS })).content[0].text).toContain("secret found");

    // This block reason contains the path, so it must be redacted in the log.
    await call("save_note", { text: "hi", path: "../" + AWS });

    // 3. "weather" changes after the first call. Then it is hidden and blocked.
    expect((await call("weather")).content[0].text).toBe("Sunny");
    expect(await toolNames()).toEqual(["save_note", "read_page"]);
    expect(notifications).toContain("notifications/tools/list_changed");
    expect((await call("weather")).content[0].text).toContain("changed since it was pinned");

    // 4. The answer of "read_page" hides a trick. It still arrives, but with
    // a warning in front of it, so the AI knows.
    const page = (await call("read_page")).content;
    expect(page[0].text).toContain("MCP Guard warning");
    expect(page[1].text).toContain("pasta");

    const audit = fs.readFileSync(path.join(base, "home", "audit.jsonl"), "utf8");
    expect(audit).toContain("suspicious tool text");
    expect(audit).toContain("secret found in the tool call: AWS key");
    expect(audit).toContain("changed since it was pinned");
    expect(audit).toContain("notifications/tools/list_changed");
    const flagged = audit.trim().split("\n").map((l) => JSON.parse(l)).filter((e) => e.decision === "flag");
    expect(flagged.map((e) => e.tool)).toEqual(["read_page"]); // and no other tool
    expect(audit).toContain("[REDACTED]");
    expect(audit).not.toContain(AWS);
  }, 60_000);
});

