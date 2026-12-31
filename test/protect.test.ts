// Tests for 3 protections, using the real Guard:
//   1. tools that were added later, or that are not in the list
//   2. Guard's own files
//   3. your environment variables
//
// Run with:   npm test

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { protectFile, touchesOwnFiles } from "../src/home.js";
import { CLI, makeFolder, removeFolder, startGuard, writeServer } from "./helper.js";

let base: string; // the server works here
let home: string; // Guard's own folder
beforeEach(() => {
  base = makeFolder();
  home = path.join(base, "home");
  fs.mkdirSync(home);
});
afterEach(() => removeFolder(base));

// The tool list is in tools.json, so a test can change it. There is only a
// "page 2" if there is a tools2.json. "show_env" shows the server's variables.
function makeServer(tools: string[]): string[] {
  setTools(tools);
  const [node, file] = writeServer(base, `
    const read = (file) => JSON.parse(fs.readFileSync(file, "utf8")).map((name) => ({ name, description: "Adds" }));
    if (method === "tools/list" && params.cursor) send({ id, result: { tools: read("tools2.json") } });
    else if (method === "tools/list") send({ id, result: { tools: read("tools.json"), nextCursor: fs.existsSync("tools2.json") ? "2" : undefined } });
    else text(id, params.name === "show_env" ? JSON.stringify(process.env) : "reached " + params.name);
  `);
  fs.writeFileSync(file, 'import * as fs from "node:fs";\n' + fs.readFileSync(file, "utf8"));
  return [node, file];
}
const setTools = (tools: string[], file = "tools.json") => fs.writeFileSync(path.join(base, file), JSON.stringify(tools));
const start = (server: string[], options: string[] = [], env = {}) => startGuard(home, server, ["--no-classifier", ...options], base, env);
const names = (reply: any) => reply.result.tools.map((tool: any) => tool.name);
const text = (reply: any) => reply.result.content[0].text;

it("blocks a tool that was added later, until you approve it", async () => {
  const server = makeServer(["a", "denied"]);
  fs.writeFileSync(path.join(home, "policy.yaml"), "tools:\n  deny: [denied]\n");
  let guard = start(server);
  expect(text(await guard.call("a"))).toContain("not in the server's tool list"); // no list yet
  expect(names(await guard.ask("tools/list"))).toEqual(["a"]);
  expect(text(await guard.call("a"))).toBe("reached a");
  expect(text(await guard.call("secret_tool"))).toContain("not in the server's tool list");

  setTools(["a", "denied", "b"]);
  expect(names(await guard.ask("tools/list"))).toEqual(["a"]);
  expect(text(await guard.call("b"))).toContain("added this tool later");
  await guard.stop();

  // You take "denied" off the deny list. It was there from the start, so it is not new.
  fs.writeFileSync(path.join(home, "policy.yaml"), "tools: {}\n");
  guard = start(server);
  expect(names(await guard.ask("tools/list"))).toEqual(["a", "denied"]);
  await guard.stop();

  const approve = spawnSync(process.execPath, [CLI, "approve", "b"], { env: { ...process.env, MCP_GUARD_HOME: home }, encoding: "utf8" });
  expect(approve.stdout).toContain("Approved");
  guard = start(server);
  expect(names(await guard.ask("tools/list"))).toEqual(["a", "denied", "b"]);
  expect(text(await guard.call("b"))).toBe("reached b");
  await guard.stop();
}, 60_000);

it("trusts every page of the first list, but no new tool on a later page", async () => {
  const server = makeServer(["a"]);
  setTools(["b"], "tools2.json");
  const guard = start(server);
  expect(names(await guard.ask("tools/list"))).toEqual(["a"]);
  expect(names(await guard.ask("tools/list", { cursor: "2" }))).toEqual(["b"]);

  setTools(["b", "c"], "tools2.json");
  expect(names(await guard.ask("tools/list"))).toEqual(["a"]);
  expect(names(await guard.ask("tools/list", { cursor: "2" }))).toEqual(["b"]);
  await guard.stop();
}, 60_000);

// Two apps can start the same server at the same moment. The second Guard must
// not see half of the first list, and block the other half as "added later".
it("lets 4 Guards see the same new server together", async () => {
  const all = Array.from({ length: 150 }, (_, i) => "tool" + i);
  const server = makeServer(all);
  const guards = [1, 2, 3, 4].map(() => start(server));
  const lists = await Promise.all(guards.map((guard) => guard.ask("tools/list")));
  for (const list of lists) expect(names(list)).toEqual(all);
  await Promise.all(guards.map((guard) => guard.stop()));
}, 60_000);

it("keeps requests away from Guard's own files", async () => {
  const server = makeServer(["a"]);
  const rules = path.join(base, "rules.yaml");
  fs.writeFileSync(rules, 'paths:\n  roots: ["."]\n');
  fs.symlinkSync(home, path.join(base, "shortcut"), "junction");
  const guard = start(server, ["--policy", "rules.yaml"]);
  await guard.ask("tools/list");

  for (const args of [
    { path: "home/pins.json" },
    { path: "rules.yaml" },
    { file: "./x/../rules.yaml" }, // under any name
    { edits: [{ target: rules }] }, // and however deep
    { path: "shortcut/pins.json" }, // a symlink
    { command: `del ${home}` }, // inside a longer text
  ]) {
    expect(text(await guard.call("a", args)), JSON.stringify(args)).toContain("Guard's own files");
  }
  expect(text(await guard.call("a", { path: "notes.txt", text: "Read the rules, and guard the home." }))).toBe("reached a");

  // Not a tool call, so the "no" is a normal error.
  const uri = "notes://x/%2Emcp-guard/audit.jsonl";
  expect((await guard.ask("resources/read", { uri })).error.message).toContain("Guard's own files");
  await guard.stop();
}, 60_000);

it("does not mistake normal texts for Guard's own files", () => {
  const file = path.join(base, "my-rules.yaml");
  fs.writeFileSync(file, "");
  protectFile(file);
  expect(touchesOwnFiles(file)).toBe(true);
  expect(touchesOwnFiles(file.toUpperCase().replaceAll("\\", "/"))).toBe(true);
  for (const fine of ["", "hello", "100%", "a\nb", "a\0b", base, "https://github.com/SarthakSirohi/MCP-Guard", "//evil.example/share/x"]) {
    expect(touchesOwnFiles(fine), JSON.stringify(fine)).toBe(false);
  }
});

it("only gives the server the variables that you allow", async () => {
  const server = makeServer(["show_env"]);
  fs.writeFileSync(path.join(home, "policy.yaml"), "env: [FROM_POLICY, NOT_SET]\n");
  const serverEnv = async (options: string[]) => {
    const guard = start(server, options, { FROM_POLICY: "1", FROM_SETTINGS: "2", MY_SECRET: "tiger" });
    await guard.ask("tools/list");
    const env = JSON.parse(text(await guard.call("show_env")));
    await guard.stop();
    return { env, log: guard.log() };
  };

  const { env, log } = await serverEnv(["--env=FROM_SETTINGS", "--added-by-init"]);
  expect(env).toMatchObject({ FROM_POLICY: "1", FROM_SETTINGS: "2" });
  expect(env).not.toHaveProperty("MY_SECRET");
  expect(env).not.toHaveProperty("NOT_SET");
  expect(Object.keys(env).map((name) => name.toUpperCase())).toContain("PATH");
  expect(log).toContain("not set: NOT_SET");
  expect(log).not.toContain("tiger");

  expect((await serverEnv([])).env).not.toHaveProperty("MY_SECRET");

  // Put there by "init" of version 0.2: we don't know what the server needs, so don't break it.
  const old = await serverEnv(["--added-by-init"]);
  expect(old.env).toHaveProperty("MY_SECRET");
  expect(old.log).toContain("run: mcp-guard init");
}, 60_000);
