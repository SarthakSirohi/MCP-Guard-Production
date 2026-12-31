// MCP Guard: "ask me first"
//
// For the tools on your "ask" list, Guard asks you before every call:
//
//   App  -- call delete_file -->  Guard
//   App  <-- "may it run?" -----  Guard
//   App  -- "yes" ------------->  Guard  -- call delete_file -->  Server
//
// MCP has a message for this: "elicitation/create". The app shows it to YOU, not
// to the AI, so the AI can't say yes for you. Not every app can do that. Then the
// tool stays blocked.
//
// The MCP rules of July 2026 do it another way: Guard answers the call with a
// question, and the app sends the same call again, with your answer in it.

import { randomUUID } from "node:crypto";
import { printable } from "./approve.js";
import { canonicalJson } from "./detectors/pins.js";
import type { RequestId } from "./pending.js";

type Params = Record<string, any>;
export type Answer = "yes" | "no" | "cancelled" | "too late";

export const SAID_NO = "the user was asked, and did not allow this call. Do not try to do the same in another way";
export const CANT_ASK = "the user wants to be asked before this tool runs, but this app can't show the question";
export const TOO_LATE = "the user was asked, but did not answer in time";

// Can the app show a question? It says so in its "capabilities".
// An empty "elicitation" means yes. Only "url" means: links, but no questions.
export function canAsk(capabilities: any): boolean {
  const elicitation = capabilities?.elicitation;
  if (typeof elicitation !== "object" || elicitation === null) return false;
  return "form" in elicitation || !("url" in elicitation);
}

// Everything in the question that comes from the AI or the server is written as
// JSON, on one line. So it can't look like a line that Guard wrote.
const MAX_INPUTS = 20;
const MAX_LENGTH = 300;

function short(text: string): string {
  const oneLine = printable(text).replace(/[\n\u2028\u2029]/g, " ");
  const rest = oneLine.length - MAX_LENGTH;
  return rest > 0 ? `${oneLine.slice(0, MAX_LENGTH)}... (and ${rest} more characters)` : oneLine;
}

export function question(server: string, params: Params) {
  const inputs = Object.entries(params.arguments ?? {});
  const lines = inputs.slice(0, MAX_INPUTS).map(([name, value]) => `  ${short(JSON.stringify(name))}: ${short(JSON.stringify(value))}`);
  if (inputs.length > MAX_INPUTS) lines.push(`  (and ${inputs.length - MAX_INPUTS} more inputs)`);
  const message = [
    `MCP Guard: may the AI use the tool ${short(JSON.stringify(params.name))}?`,
    `Server: ${short(server)}`,
    lines.length ? "Inputs:" : "It has no inputs.",
    ...lines,
    "Accept = run it this one time. Decline = do not run it.",
  ].join("\n");
  // No fields to fill in: accept or decline is the whole answer.
  return { method: "elicitation/create", params: { message, requestedSchema: { type: "object", properties: {} } } };
}

// ---- The old way: Guard sends the question, and waits for the answer ----

const TIME_TO_ANSWER = 5 * 60_000;
type Waiting = { callId: RequestId; done: (answer: Answer) => void };
const waiting = new Map<RequestId, Waiting>(); // the id of the question -> who waits for it

// "send" gives a message to the app.
export function askUser(callId: RequestId, server: string, params: Params, send: (message: object) => unknown, time = TIME_TO_ANSWER): Promise<Answer> {
  const id = "mcp-guard-" + randomUUID(); // the server can't guess it
  return new Promise((resolve) => {
    const done = (answer: Answer) => {
      if (!waiting.delete(id)) return;
      clearTimeout(timer);
      // Nobody needs the answer anymore, so the app can close the question.
      if (answer === "cancelled" || answer === "too late") send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id } });
      resolve(answer);
    };
    const timer = setTimeout(() => done("too late"), time);
    timer.unref();
    waiting.set(id, { callId, done });
    send({ jsonrpc: "2.0", id, ...question(server, params) });
  });
}

// Is this message from the app an answer to our question? Then it is not for
// the server. Only a clear "accept" is a yes.
export function takeAnswer(msg: any): boolean {
  const asked = waiting.get(msg?.id);
  if (!asked) return false;
  asked.done(msg.result?.action === "accept" ? "yes" : "no");
  return true;
}

// The app does not want the call anymore, while you still see the question.
export function cancelCall(callId: unknown): boolean {
  const found = [...waiting.values()].find((one) => one.callId === callId);
  found?.done("cancelled");
  return found !== undefined;
}

// ---- The new way: the call comes twice ----

const KEY = "mcp-guard";
const MAX_ASKED = 100;
const asked = new Map<string, Params>(); // requestState -> the call that we asked about

const sameCall = (a: Params, b: Params) => a.name === b.name && canonicalJson(a.arguments ?? {}) === canonicalJson(b.arguments ?? {});

// The answer to the first call: a question.
export function askInReply(id: RequestId, server: string, params: Params) {
  const requestState = "mcp-guard-" + randomUUID();
  asked.set(requestState, params);
  if (asked.size > MAX_ASKED) asked.delete(asked.keys().next().value!); // the oldest one
  const result = { resultType: "input_required", inputRequests: { [KEY]: question(server, params) }, requestState };
  return { jsonrpc: "2.0", id, result };
}

// Is this the second call? Returns your answer, and what to send to the server:
// the first call, without our question in it. Every question counts only once,
// and only for exactly the call that you saw.
export function takeSecondCall(params: Params): { yes: boolean; params: Params } | undefined {
  const first = asked.get(params.requestState);
  if (!first || !sameCall(first, params)) return undefined;
  asked.delete(params.requestState);
  return { yes: params.inputResponses?.[KEY]?.action === "accept", params: { ...first, _meta: params._meta } };
}
