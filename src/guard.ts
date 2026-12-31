// MCP Guard: the proxy with an AI classifier
//
// Guard sits in the middle, between the host and the real server:
//
//   Host (Claude Desktop)  <-->  Guard (this file)  <-->  Real server
//
// Guard checks each message (policy + detectors), records it, and passes
// it along, blocks it, or flags it (a warning, but still passed along).
//
// How to start it:
//   mcp-guard [--policy file] [--no-classifier] [--env=NAME,NAME] -- <command> <args...>
//
// Run it:   npm run inspect:guard

import * as fs from "node:fs";
import * as path from "node:path";
import type { Writable } from "node:stream";
import { askInReply, askUser, canAsk, cancelCall, CANT_ASK, SAID_NO, takeAnswer, takeSecondCall, TOO_LATE } from "./ask.js";
import { addWaiting, isApproved, printable, readWaiting, removeWaiting } from "./approve.js";
import { setAuditServer, writeAudit } from "./audit.js";
import { checkPins, loadPins, pinKey } from "./detectors/pins.js";
import { hideSecrets, redact } from "./detectors/secrets.js";
import { homeFile, homeFolder, makeHomeFolder, protectFile } from "./home.js";
import { blockedTools, listedTools, inspectAnswer, inspectToHost, inspectToolText, inspectToServer, inspectTool, setScorer } from "./inspect.js";
import { findId, readLines } from "./lines.js";
import type { Line } from "./lines.js";
import { classify } from "./messages.js";
import { askHelper } from "./model/client.js";
import { addRequest, hostRequests, serverRequests, takeRequest, usesNewSpec } from "./pending.js";
import type { PendingRequest, RequestId, RequestMessage } from "./pending.js";
import { checkTool, loadPolicy, mustAsk, textInputs } from "./policy.js";
import type { Policy } from "./policy.js";
import { addWarning, blockedError, sayNo } from "./reply.js";
import { killServer, serverEnvironment, startServer } from "./server-process.js";

// console.error writes to STDERR, so it never mixes with the
// protocol messages on STDOUT. Never use console.log in this file!
function log(message: string) {
  console.error("[guard] " + printable(redact(message)));
}

function stopWith(message: string): never {
  log(message);
  process.exit(1);
}

// Step 1: Read the command line.
// Everything BEFORE "--" is for Guard.
// Everything AFTER "--" is how to start the real server.
const USAGE = "Usage: mcp-guard [--policy file] [--no-classifier] [--env=NAME,NAME] -- <command> <args...>";
const allArgs = process.argv.slice(2); // skip "node" and "guard.ts"
const dashIndex = allArgs.indexOf("--"); // -1 means "not found"
if (dashIndex === -1 || dashIndex === allArgs.length - 1) stopWith(USAGE);

const [command, ...commandArgs] = allArgs.slice(dashIndex + 1);
let policyFile: string | undefined;
let useClassifier = true;
let addedByInit = false;
let envNames: string[] | undefined; // the variables that the server may have

const guardArgs = allArgs.slice(0, dashIndex);
while (guardArgs.length > 0) {
  const arg = guardArgs.shift();
  if (arg === "--policy") policyFile = guardArgs.shift() ?? stopWith("--policy needs a file name");
  else if (arg === "--no-classifier") useClassifier = false;
  else if (arg === "--added-by-init") addedByInit = true; // also a mark for "mcp-guard undo"
  else if (arg?.startsWith("--env=")) envNames = arg.slice("--env=".length).split(",").filter(Boolean);
  // A typo must not silently turn a protection off.
  else stopWith(`unknown option "${arg}". ${USAGE}`);
}

// The name we use for this server in the pins and the log: how it is started.
// redact, because a command can contain an API key.
// "node server.js" is another server in every folder, so then add the folder.
const usesThisFolder = [command, ...commandArgs].some((arg) => !path.isAbsolute(arg) && fs.existsSync(arg));
const serverName = redact([command, ...commandArgs].join(" ") + (usesThisFolder ? ` (in ${process.cwd()})` : ""));
setAuditServer(serverName);

// Guard needs its own folder, for the pins and the log. If it can't have one,
// stop and say why.
try {
  makeHomeFolder();
} catch (error) {
  stopWith(`could not use the folder ${homeFolder()}: ${(error as Error).message}. Set MCP_GUARD_HOME to a folder where Guard may write`);
}

// Load the rules. If the policy is broken, stop: running without
// rules while the user thinks they are protected would be worse.
let policy: Policy | undefined;
if (!policyFile && fs.existsSync(homeFile("policy.yaml"))) policyFile = homeFile("policy.yaml");
if (policyFile) {
  try {
    policy = loadPolicy(policyFile);
    protectFile(policyFile);
    log("policy loaded: " + policyFile);
  } catch (error) {
    stopWith("could not load the policy: " + (error as Error).message);
  }
} else {
  log("no policy, so only the detectors are on");
}

const blockFlagged = policy?.onFlag === "block";

// Same for the pins: a broken file means we can't see changes, so stop.
try {
  loadPins();
} catch (error) {
  stopWith(`could not read ${homeFile("pins.json")}: ${(error as Error).message}`);
}

// Start loading the AI model now, but don't wait for it here. It runs in the
// model helper, which all Guards share. If it can't load, Guard keeps going:
// every text it could not check is then flagged, never silently passed.
setScorer(askHelper);
if (useClassifier) {
  log("loading the classifier (the first time, this downloads about 300 MB)");
  askHelper("hello").then(
    () => log("classifier ready"),
    (error) => log(`could not load the classifier: ${error.message}. Answers will be marked as "not checked". To turn it off, add --no-classifier`),
  );
} else {
  log("the classifier is off");
}

// The longest that the host has to wait for the classifier. Most apps give up
// after 60 seconds, so be faster than that.
const ANSWER_TIME = 25_000;
const TOOL_LIST_TIME = 45_000;

// Step 2: Start the real server as our child process.
log("starting: " + [command, ...commandArgs].join(" "));

// Which environment variables does it get? "mcp-guard init" writes down the
// names from the server's own settings. Before version 0.3 it did not, and then
// we can't know which ones the server needs. So don't break it, but say so.
let serverEnv: NodeJS.ProcessEnv = process.env;
if (addedByInit && !envNames) {
  log("the server gets ALL your environment variables. To limit that, run: mcp-guard init");
} else {
  const names = [...(envNames ?? []), ...(policy?.env ?? [])];
  serverEnv = serverEnvironment(names);
  log("the server only gets these environment variables: " + Object.keys(serverEnv).join(", "));
  const notSet = names.filter((name) => process.env[name] === undefined);
  if (notSet.length > 0) log("these are allowed, but not set: " + notSet.join(", "));
}
const child = startServer(command, commandArgs, serverEnv);

// Write one message. If the other side reads slowly, wait for it, so the
// messages don't pile up in our memory.
async function send(stream: Writable, line: string) {
  if (stream.destroyed || stream.writableEnded) return;
  if (!stream.write(line + "\n")) {
    await new Promise<void>((resolve) => {
      stream.once("drain", resolve);
      stream.once("close", resolve);
    });
  }
}
const sendToHost = (message: string | object) =>
  send(process.stdout, typeof message === "string" ? message : JSON.stringify(message));
const sendToServer = (message: string | object) =>
  send(child.stdin!, typeof message === "string" ? message : JSON.stringify(message));

// Turn a line of text into an object, or undefined if it is not valid JSON.
function parseLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

// Tools whose text could not be checked yet. Only used with "onFlag: block".
const uncheckedTools = new Map<string, string>();

// Compare a list of tools with the pins. A long list comes in pages, and they
// belong together. So only the first page decides if new tools are trusted.
// (After it, the server has pins, and the next page would look "added later".)
let trustNewTools = false;
function comparePins(tools: any[], isNextPage: boolean): (string | undefined)[] {
  try {
    const { problems, trustNew } = checkPins(serverName, tools, isNextPage ? trustNewTools : undefined);
    trustNewTools = trustNew;
    return problems;
  } catch (error) {
    // We could not read or save the pins. Not sure = block.
    trustNewTools = false;
    return tools.map(() => "the pin could not be checked: " + (error as Error).message);
  }
}

// Take the bad tools out of a tools/list reply: first the ones your policy
// denies, then the ones a detector catches. The AI model is sometimes wrong,
// so it blocks only if it is very sure. Else it only gives a warning, unless
// your policy says "onFlag: block".
async function checkToolList(reply: any, isNextPage: boolean) {
  if (!Array.isArray(reply.result.tools)) return reply; // not a normal list

  const stopAt = Date.now() + TOOL_LIST_TIME;
  const toolNames = reply.result.tools.map((tool: any) => String(tool?.name));
  const waiting = readWaiting();
  const fineNow: string[] = []; // on the waiting list, but nothing is wrong anymore
  const pinProblems = comparePins(reply.result.tools, isNextPage);
  const tools = [];
  for (const [index, tool] of reply.result.tools.entries()) {
    const name = String(tool?.name);
    const record = (decision: "block" | "flag", reason: string) =>
      writeAudit({ dir: "toHost", method: "tools/list", tool: name, decision, reason });
    const howToApprove = `If you trust it, run: mcp-guard approve ${name}`;

    // Your policy denies it: hide it. It has a pin now, so it does not look
    // "added later" when you change your policy.
    if (policy && checkTool(name, policy)) continue;

    const reason = inspectTool(tool, serverName, pinProblems[index]);
    if (reason) {
      log(`ALERT: tool "${name}" is blocked: ${reason}. ${howToApprove}`);
      record("block", reason);
      addWaiting(serverName, tool, reason, true);
      continue;
    }

    uncheckedTools.delete(name);
    const found = useClassifier && !isApproved(serverName, tool) ? await inspectToolText(tool, stopAt, toolNames) : undefined;
    if (!found && useClassifier && Object.hasOwn(waiting, pinKey(serverName, tool))) fineNow.push(pinKey(serverName, tool));
    if (found) {
      const block = found.sure || blockFlagged;
      log(`ALERT: the text of tool "${name}" is flagged: ${found.reason}${block ? ", so it is blocked" : ""}. ${howToApprove}`);
      record(block ? "block" : "flag", found.reason);
      if (!found.unchecked) addWaiting(serverName, tool, found.reason, block);
      if (block) {
        // Calling it is blocked too. But a tool that was only not checked YET
        // gets another chance with the next list.
        (found.unchecked ? uncheckedTools : blockedTools).set(name, found.reason);
        continue;
      }
    }
    tools.push(tool);
  }
  removeWaiting(fineNow);
  // Only now: before this, they were not checked. (The bad ones are in blockedTools.)
  for (const tool of reply.result.tools) listedTools.set(String(tool?.name), textInputs(tool));
  return { ...reply, result: { ...reply.result, tools } };
}

// Take the secrets out of a message from the server. Not out of the id and the
// method: those are not for the AI, and the app needs them as they are.
function withoutSecrets(msg: any): { safe: any; found: string[] } {
  const { result, error, params } = msg;
  const { value, found } = hideSecrets({ result, error, params });
  return { safe: { ...msg, ...value }, found }; // JSON leaves out what is undefined
}

// Look for tricks and secrets in what the server sends. "safe" is the message
// that may go to the host, "flag" says what was wrong with it.
async function checkAnswer(msg: any): Promise<{ safe: any; changed: boolean; flag?: string }> {
  const body = msg.result ?? msg.error ?? msg.params ?? {};
  const trick = useClassifier ? await inspectAnswer(body, Date.now() + ANSWER_TIME) : undefined;
  const { safe, found } = withoutSecrets(msg);
  const secret = found.length > 0 && `it had a secret in it (${found.join(", ")}), which Guard has hidden`;
  return { safe, changed: found.length > 0, flag: [trick, secret].filter(Boolean).join(", and ") || undefined };
}

// Guard can't read this message, so it is not passed along. But if someone is
// waiting for this answer, tell them, or they would wait forever.
async function refuse(id: RequestId | undefined, request: PendingRequest | undefined, dir: "toServer" | "toHost", reason: string) {
  log(`a message was blocked (${dir}): ${reason}`);
  writeAudit({ event: request && "finished", id, dir, method: request?.method ?? "unknown", tool: request?.toolName, decision: "block", reason });
  if (id === undefined || !request) return;
  const no = sayNo(id, request.method, reason, request.newSpec);
  await (dir === "toHost" ? sendToHost(no) : sendToServer(no));
}

// Say no to a message from the host.
async function blockFromHost(msg: any, id: RequestId | undefined, reason: string) {
  const method = typeof msg?.method === "string" ? msg.method : "unknown";
  const tool = typeof msg?.params?.name === "string" ? msg.params.name : undefined;
  writeAudit({ id, dir: "toServer", method, tool, decision: "block", reason });
  // Only a request waits for a reply. A notification has no id.
  if (id !== undefined) await sendToHost(sayNo(id, method, reason, usesNewSpec(msg?.params)));
}

// Why may this message not go to the server? undefined = it may.
function problemWith(msg: any): string | undefined {
  const result = inspectToServer(msg, policy);
  if (result.action === "block") return result.reason ?? "not allowed";
  return msg?.method === "tools/call" ? uncheckedTools.get(String(msg.params?.name)) : undefined;
}

// Pass a request along. "text" is the message as the host wrote it.
function passRequest(msg: RequestMessage, text: string | object, reason?: string) {
  const sent = addRequest(hostRequests, msg);
  // Write it down BEFORE it is passed along. If the server crashes and
  // never replies, the log still shows that this request was made.
  writeAudit({ event: "sent", id: msg.id, dir: "toServer", method: sent.method, tool: sent.toolName, decision: "forward", reason });
  return sendToServer(text);
}

// What can the host do? It says so once, in "initialize". Since July 2026 it
// says so in every request instead.
let hostCapabilities: unknown;

// This tool is on your "ask" list, so ask you first (see ask.ts).
async function askFirst(msg: RequestMessage, text: string) {
  const { id, params = {} } = msg;
  const cantAsk = () => {
    log(`tool "${params.name}" is on your "ask" list, but this app can't show the question, so it is blocked`);
    return blockFromHost(msg, id, CANT_ASK);
  };

  if (usesNewSpec(params)) {
    const second = takeSecondCall(params);
    if (second && !second.yes) return blockFromHost(msg, id, SAID_NO);
    if (second) {
      const call = { ...msg, params: second.params };
      const problem = problemWith(call);
      return problem ? blockFromHost(msg, id, problem) : passRequest(call, call, "the user said yes");
    }
    const meta = params._meta as Record<string, unknown>;
    if (!canAsk(meta["io.modelcontextprotocol/clientCapabilities"])) return cantAsk();
    return sendToHost(askInReply(id, serverName, params));
  }

  if (!canAsk(hostCapabilities)) return cantAsk();
  const answer = await askUser(id, serverName, params, sendToHost);
  if (answer === "cancelled") return writeAudit({ id, dir: "toServer", method: msg.method, tool: String(params.name), decision: "block", reason: "the call was cancelled before the user answered" });
  // Check it again: the tool can have changed while you were reading.
  const problem = answer === "no" ? SAID_NO : answer === "too late" ? TOO_LATE : problemWith(msg);
  return problem ? blockFromHost(msg, id, problem) : passRequest(msg, text, "the user said yes");
}

// Step 3: Host -> Guard -> server
async function checkFromHost({ text, tooLong }: Line) {
  if (!tooLong && text.trim() === "") return;
  const msg = tooLong ? undefined : parseLine(text);
  const kind = classify(msg);
  const { id: rawId, method, params } = (msg ?? {}) as { id?: unknown; method?: unknown; params?: { [key: string]: unknown } };
  const id = typeof rawId === "string" || typeof rawId === "number" ? rawId : tooLong ? findId(text) : undefined;

  // The host answers a request from the server.
  if (kind === "success" || kind === "error") {
    if (takeAnswer(msg)) return; // no, it is your answer to Guard's question
    const request = id === undefined ? undefined : takeRequest(serverRequests, id);
    if (request) {
      writeAudit({ event: "finished", id, dir: "toHost", method: request.method, decision: "forward", ms: Date.now() - request.startedAt });
    }
    return sendToServer(text);
  }

  const problem = tooLong ? "the message is too long" : problemWith(msg);
  if (problem) return blockFromHost(msg, id, problem);

  if (method === "tools/call" && mustAsk(String(params?.name), policy)) {
    if (kind !== "request") return blockFromHost(msg, id, CANT_ASK); // nobody waits for an answer
    // Don't wait for you here: your answer comes in through this same function.
    void askFirst(msg as RequestMessage, text).catch(failed);
    return;
  }

  // The server never saw this call, because you did not answer yet.
  if (method === "notifications/cancelled" && cancelCall(params?.requestId)) return;

  if (method === "initialize") hostCapabilities = params?.capabilities;
  return kind === "request" ? passRequest(msg as RequestMessage, text) : sendToServer(text);
}

// Step 4: Server -> Guard -> host
async function checkFromServer({ text, tooLong }: Line) {
  if (!tooLong && text.trim() === "") return;
  const msg = tooLong ? undefined : parseLine(text);
  const kind = classify(msg);
  const { id: rawId, method } = (msg ?? {}) as { id?: unknown; method?: string };
  const id = typeof rawId === "string" || typeof rawId === "number" ? rawId : tooLong ? findId(text) : undefined;

  // An answer belongs to a request from the host. This has to happen before
  // the first "await", so two answers can never take the same request.
  const isRequest = kind === "request" || kind === "notification";
  const request = id === undefined || isRequest ? undefined : takeRequest(hostRequests, id);

  if (tooLong) return refuse(id, request, "toHost", "the message is too long");
  const result = inspectToHost(msg, request !== undefined);
  if (result.action === "block") return refuse(id, request, "toHost", result.reason!);

  if (kind === "notification") {
    // The server says its tools changed. The host will ask for the list
    // again, and checkToolList compares the new tools with their pins.
    if (method === "notifications/tools/list_changed") {
      log("the server says its tools changed");
      writeAudit({ dir: "toHost", method, decision: "forward" });
    }
    const { safe, found } = withoutSecrets(msg); // it can be a line for the app's log
    return sendToHost(found.length > 0 ? safe : text);
  }

  const ms = request && Date.now() - request.startedAt; // before the classifier adds its own time

  if (request?.method === "tools/list" && kind === "success") {
    writeAudit({ event: "finished", id, dir: "toServer", method: request.method, decision: "forward", ms });
    return sendToHost(await checkToolList(msg, request.isNextPage === true));
  }

  // Anything else the server sends can reach the AI too, so read it.
  const { safe, changed, flag } = await checkAnswer(msg);
  const blocked = flag !== undefined && blockFlagged;
  const decision = blocked ? "block" : flag ? "flag" : "forward";
  if (flag) {
    const what = request?.toolName ? `answer of tool "${request.toolName}"` : `"${request?.method ?? method ?? kind}" message`;
    log(`ALERT: the ${what} is flagged: ${flag}`);
  }

  if (request) {
    // dir is the way the REQUEST went
    writeAudit({ event: "finished", id, dir: "toServer", method: request.method, tool: request.toolName, decision, reason: flag, ms });
    if (blocked) return sendToHost(sayNo(id!, request.method, flag, request.newSpec));
    if (flag && request.method === "tools/call") return sendToHost(addWarning(safe, flag));
    return sendToHost(changed ? safe : text);
  }

  // A request from the server itself, or an error that belongs to nothing.
  if (blocked) {
    writeAudit({ id, dir: "toHost", method: method ?? "unknown", decision, reason: flag });
    if (kind === "request") await sendToServer(blockedError(id!, flag));
    return;
  }
  if (kind === "request") {
    const asked = addRequest(serverRequests, msg as RequestMessage);
    writeAudit({ event: "sent", id, dir: "toHost", method: asked.method, tool: asked.toolName, decision, reason: flag });
  }
  return sendToHost(changed ? safe : text);
}

// Something unexpected went wrong with one message. Don't pass it along.
function failed(error: unknown) {
  log("a message could not be checked, so it was dropped: " + (error as Error).message);
}

async function readHost() {
  for await (const line of readLines(process.stdin)) {
    await checkFromHost(line).catch(failed);
  }
}

// A slow check of one answer must not hold up the others, so don't wait for
// it here. MCP allows answers in any order. But never more than 32 at once.
const AT_THE_SAME_TIME = 32;

async function readServer() {
  const busy = new Set<Promise<void>>();
  for await (const line of readLines(child.stdout!)) {
    const work: Promise<void> = checkFromServer(line).catch(failed).finally(() => busy.delete(work));
    busy.add(work);
    if (busy.size >= AT_THE_SAME_TIME) await Promise.race(busy);
  }
  await Promise.all(busy);
}
const serverDone = readServer().catch(failed);

// Step 5: Stop cleanly.

// Let the last messages leave before we stop.
function exit(code: number) {
  process.stdout.write("", () => process.exit(code));
  setTimeout(() => process.exit(code), 1000).unref();
}

// The host hung up. Close the server's stdin so it can finish and stop by
// itself. If it is still running after 1 second, stop it. (Not longer: most
// apps stop Guard itself after 2 seconds, and then the server would stay.)
let stopping = false;
function stopServer() {
  if (stopping) return;
  stopping = true;
  child.stdin!.end();
  setTimeout(() => killServer(child), 1000);
  setTimeout(() => killServer(child, true), 1700);
  setTimeout(() => process.exit(0), 3000);
}

readHost()
  .catch(failed)
  .finally(() => {
    log("host disconnected, stopping the server");
    stopServer();
  });
process.stdout.on("error", stopServer); // the host is gone

// Someone stops Guard itself. Then the server has to stop too.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, stopServer);

// The server stopped. Finish checking its last answers, then stop too,
// with the same exit code (null if the server was killed, so 1 instead).
child.on("close", async (code) => {
  await serverDone;
  log("server stopped with code " + code);
  exit(code ?? 1);
});

// The server could not be started at all (for example, a typo).
child.on("error", (error) => stopWith("could not start the server: " + error.message));

// We tried to write to a server that has already stopped.
child.stdin!.on("error", (error) => log("could not write to the server: " + error.message));
