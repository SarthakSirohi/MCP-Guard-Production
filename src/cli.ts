#!/usr/bin/env node
// The "mcp-guard" command: which part of Guard do you want?

import * as fs from "node:fs";
import { VERSION } from "./version.js";

const HELP = `MCP Guard ${VERSION}: a local guard between your AI app and its MCP servers

  mcp-guard init                 put Guard in front of your servers
                                 (run it again after you add a new server)
  mcp-guard undo                 take it away again
  mcp-guard log [number]         show the last things Guard blocked or warned about
  mcp-guard approve              show the tools that are blocked or have a warning
  mcp-guard approve <tool>       allow this tool, exactly as it is now
  mcp-guard scan -- <command>    check the tools of one server, once
                                 (this RUNS the server: see the README)

  mcp-guard [--policy file] [--no-classifier] [--env=NAME,NAME] -- <command> <args...>
                                 start one server behind Guard. Your AI app
                                 does this for you after "init".
`;

const [name, ...args] = process.argv.slice(2);

async function showLog(count: number) {
  const { auditFile } = await import("./audit.js");
  const { printable } = await import("./approve.js");
  // The newest old file too, because audit.jsonl may have just been started.
  const lines = [auditFile(1), auditFile()].filter((file) => fs.existsSync(file)).flatMap((file) => fs.readFileSync(file, "utf8").split("\n"));
  const entries = lines.flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return []; // an empty or half-written line
    }
  });
  const found = entries.filter((entry) => entry.decision !== "forward").slice(-count);
  for (const { ts, decision, tool, method, reason, server } of found) {
    console.log(printable(`${ts}  ${decision === "block" ? "BLOCKED" : "WARNING"}  ${tool ?? method}: ${reason}\n    server: ${server}`));
  }
  if (found.length === 0) console.log("Nothing was blocked or flagged.");
  console.log(`\nThe whole log: ${auditFile()}`);
}

async function runApprove(tool: string | undefined) {
  const { approve, printable, readWaiting } = await import("./approve.js");
  if (tool) {
    const keys = approve(tool);
    for (const key of keys) console.log("Approved: " + printable(key));
    if (keys.length) console.log("Restart your AI app to use it.");
    else console.log(`No tool "${tool}" is waiting. To see the list: mcp-guard approve`);
    return keys.length ? 0 : 1;
  }

  const waiting = Object.entries(readWaiting());
  const groups = [
    { title: "BLOCKED. Your AI can't use these tools until you approve them:", blocked: true },
    { title: "WARNING ONLY. These tools work, but Guard is not sure about their text. Approve one to stop the warning:", blocked: false },
    { title: "FROM AN OLDER VERSION of Guard, blocked or with a warning:", blocked: undefined },
  ];
  for (const { title, blocked } of groups) {
    const tools = waiting.filter(([, entry]) => entry.blocked === blocked);
    if (tools.length) console.log(title + "\n");
    for (const [key, { tool, reason, description }] of tools) {
      console.log(printable(`${tool}\n  server and tool: ${key}\n  why: ${reason}\n  its description now: ${description}\n`));
    }
  }
  console.log(waiting.length ? "Read each description. If you trust the tool: mcp-guard approve <tool>" : "No tools are waiting.");
  return 0;
}

try {
  if (name === undefined || name === "help" || name === "--help" || name === "-h") {
    console.log(HELP);
  } else if (name === "--version" || name === "-v") {
    console.log(VERSION);
  } else if (name === "init" || name === "undo") {
    const { runInit } = await import("./init.js");
    process.exitCode = await runInit(name, args);
  } else if (name === "log") {
    await showLog(Math.max(1, Number.parseInt(args[0]) || 20));
  } else if (name === "approve") {
    process.exitCode = await runApprove(args[0]);
  } else if (name === "scan") {
    process.argv.splice(2, 1); // scan.ts reads the command line itself
    await import("./scan.js");
  } else if (name.startsWith("--")) {
    await import("./guard.js");
  } else {
    console.error(`Unknown command "${name}".\n\n${HELP}`);
    process.exitCode = 1;
  }
} catch (error) {
  console.error("mcp-guard: " + (error as Error).message);
  process.exitCode = 1;
}
