// Shared by the tests: a temporary folder, and a real Guard to talk to.

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as readline from "node:readline";

export const CLI = path.resolve("dist/cli.js");

export function makeFolder(): string {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "guard-")));
}

export function removeFolder(folder: string) {
  fs.rmSync(folder, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
}

// A small server. "code" is what it does with each message: { id, method, params }.
// "tools" are the names in its tool list. Leave it out if "code" answers tools/list.
export function writeServer(folder: string, code: string, tools?: string[]): string[] {
  const file = path.join(folder, "server.mjs");
  fs.writeFileSync(file, `
    import * as readline from "node:readline";
    const send = (msg) => console.log(JSON.stringify({ jsonrpc: "2.0", ...msg }));
    const text = (id, text) => send({ id, result: { content: [{ type: "text", text }] } });
    readline.createInterface({ input: process.stdin }).on("line", (line) => {
      const { id, method, params, error } = JSON.parse(line);
      const tools = ${JSON.stringify(tools ?? null)};
      if (tools && method === "tools/list") return send({ id, result: { tools: tools.map((name) => ({ name, description: "A tool" })) } });
      ${code}
    });
  `);
  return [process.execPath, file];
}

export function startGuard(home: string, server: string[], options: string[] = ["--no-classifier"], cwd = os.tmpdir(), env: NodeJS.ProcessEnv = {}) {
  const child = spawn(process.execPath, [CLI, ...options, "--", ...server], {
    cwd,
    env: { ...process.env, MCP_GUARD_HOME: home, ...env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let log = "";
  child.stderr.on("data", (data) => (log += data));
  const closed = new Promise<number | null>((resolve) => child.once("close", resolve));

  const waiting = new Map<unknown, (msg: any) => void>();
  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    const msg = JSON.parse(line);
    waiting.get(msg.id)?.(msg);
  });

  let nextId = 1;
  return {
    child,
    closed,
    log: () => log,
    ask(method: string, params: object = {}): Promise<any> {
      const id = nextId++;
      const reply = new Promise((resolve) => waiting.set(id, resolve));
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      return reply;
    },
    call(name: string, args: object = {}): Promise<any> {
      return this.ask("tools/call", { name, arguments: args });
    },
    async stop() {
      child.stdin.end();
      return closed;
    },
  };
}

export function readAudit(home: string): any[] {
  return fs.readFileSync(path.join(home, "audit.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
}
