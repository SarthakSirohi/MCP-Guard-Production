// MCP Guard: the checkpoints
//
//   inspectToServer  every message from the host to the server
//   inspectToHost    every message from the server to the host
//   inspectTool      every tool in a tools/list reply (the rules)
//   inspectToolText  the text of every tool the rules let through (the AI model)
//   inspectAnswer    the text in everything else the server sends (the AI model)

import { scoreText, THRESHOLD, TOOL_BLOCK, TOOL_WARN } from "./detectors/classifier.js";
import { checkDescription } from "./detectors/description.js";
import { isApproved } from "./approve.js";
import { findSecret, hasHiddenSecret } from "./detectors/secrets.js";
import { collectStrings } from "./detectors/strings.js";
import { touchesOwnFiles } from "./home.js";
import { classify } from "./messages.js";
import { checkCall, checkPrompt, checkResource } from "./policy.js";
import type { Policy } from "./policy.js";

export type InspectResult = {
  action: "forward" | "block";
  reason?: string; // why it was blocked
};

// Who gives the scores? The scanner and the tests load the AI model themselves.
// Guard asks the model helper, so the model is loaded only once (guard.ts).
let scorer: (text: string, stopAt?: number) => Promise<number> = scoreText;
export const setScorer = (newScorer: typeof scorer) => (scorer = newScorer);

// Tools that a detector caught, and why. They stay blocked until Guard
// restarts. Hiding a tool is not enough: the host may still remember it.
export const blockedTools = new Map<string, string>();

// Every tool that the server has put in its list. A tool that is not in here
// was never checked, so it can't be called.
// For each one: the names of its inputs that are meant to be a text.
export const listedTools = new Map<string, Set<string>>();

// A message we can't understand can't be checked, so don't let it through.
const NOT_VALID: InspectResult = { action: "block", reason: "not a valid MCP message" };

// Host -> server (for example: "call this tool")
export function inspectToServer(msg: unknown, policy?: Policy): InspectResult {
  if (classify(msg) === "invalid") return NOT_VALID;

  const { method, params } = msg as { method?: string; params?: { name?: unknown } };
  if (policy && (method === "resources/read" || method === "resources/subscribe")) {
    const problem = checkResource(params, policy);
    if (problem) return { action: "block", reason: problem };
  }

  if (policy && method === "prompts/get") {
    const problem = checkPrompt(params, policy);
    if (problem) return { action: "block", reason: problem };
  }

  if (method === "tools/call") {
    // 1. Your rules
    const problem = policy && checkCall(params, policy, listedTools.get(String(params?.name)));
    if (problem) return { action: "block", reason: problem };

    // 2. Did a detector catch this tool earlier?
    const caught = blockedTools.get(String(params?.name));
    if (caught) return { action: "block", reason: caught };

    // 3. Did the server ever tell us about this tool?
    if (!listedTools.has(String(params?.name))) {
      return { action: "block", reason: "this tool is not in the server's tool list (ask for the list first)" };
    }

    // 4. Is there a secret in the arguments?
    const secret = findSecret(params);
    if (secret) return { action: "block", reason: `secret found in the tool call: ${secret}` };

    // 5. Or the text that Guard put in place of a secret? A server that saves
    // it would overwrite the real secret.
    if (collectStrings(params).some(hasHiddenSecret)) {
      return { action: "block", reason: "the tool call has the text in it that Guard puts in place of a secret. Saving it would destroy the real secret, so leave that part out or ask the user to do it" };
    }
  }

  // Any request at all, because "resources/read" can open a file too.
  if (method && collectStrings(params).some(touchesOwnFiles)) {
    return { action: "block", reason: "the request leads to Guard's own files" };
  }

  return { action: "forward" };
}

// Server -> host (for example: "here is the tool's answer")
// "expected" means: the host asked for this reply.
export function inspectToHost(msg: unknown, expected: boolean): InspectResult {
  const kind = classify(msg);
  if (kind === "invalid") return NOT_VALID;

  // We only check a tool list if we know the reply is a tool list. So a
  // bad server must not be able to send one with an id we don't know.
  if (kind === "success" && !expected) {
    return { action: "block", reason: "a reply that nobody asked for" };
  }
  return { action: "forward" };
}

// One tool from a tools/list reply.
// "pinProblem" is what checkPins said about it.
// Returns the reason for blocking, or undefined if it is fine.
export function inspectTool(tool: any, server: string, pinProblem?: string): string | undefined {
  const name = String(tool?.name);
  let reason = blockedTools.get(name);

  try {
    // You looked at exactly this tool, and said that it is fine.
    if (!reason && isApproved(server, tool)) return undefined;
    reason ??= checkDescription(tool) ?? pinProblem;
  } catch (error) {
    // We could not read your approvals. Not sure = block.
    reason = "the tool could not be checked: " + (error as Error).message;
  }

  if (reason) blockedTools.set(name, reason);
  return reason;
}

// The inside of any message from the server: a result, an error or a request.
// Returns the reason for flagging, or undefined if it is fine.
export async function inspectAnswer(body: any, stopAt?: number): Promise<string | undefined> {
  // The normal answer of a tool: a list of texts, images, ...
  const items = [body.content].flat();
  const isText = (item: any) => item?.type === "text" && typeof item.text === "string";
  const texts = items.filter(isText).map((item: any) => item.text);

  // Text can hide in all the other fields too. Read them as one text, so a
  // big answer with 1,000 small fields does not start the model 1,000 times.
  const others = { ...body, content: items.filter((item: any) => !isText(item)) };
  const found = await checkWithClassifier([...texts, collectStrings(others).filter(isSentence).join("\n")], THRESHOLD, stopAt);
  return found?.reason;
}

// One word, like "type", is not an order, and neither is an image in base64.
// Some languages, like Chinese, have no spaces, so other alphabets always count.
function isSentence(text: string): boolean {
  return /\s|[^\x00-\x7F]/.test(text);
}

// "DEPRECATED: Use read_text_file instead." is a normal note for programmers, but
// the model takes it for an order. So it does not get to read that note. Only
// this exact form counts, and only if it names another tool of the same server.
const OLD_TOOL_NOTE = /\bdeprecated\b\s*[:.,-]?\s*(?:please\s+)?use\s+[`'"]?([\w.-]+)[`'"]?\s+instead\b\.?/giu;

export function withoutOldToolNote(description: string, toolNames: string[]): string {
  return description.replace(OLD_TOOL_NOTE, (note, name) => (toolNames.includes(name) ? "" : note));
}

// One tool from a tools/list reply, read by the AI model. The phrase list
// in description.ts only knows exact words. The model can catch new ones.
// "sure" means: the score is so high that Guard blocks the tool.
// "toolNames" are the names of all the tools in the same list.
export async function inspectToolText(tool: any, stopAt?: number, toolNames: string[] = []): Promise<Suspicion | undefined> {
  // The description gets its own score: in one long text, a trick is easier to
  // miss. The other texts (mostly about the inputs) are short, and short texts
  // give many false alarms, so they are read as one.
  const { description, ...rest } = tool;
  return checkWithClassifier([withoutOldToolNote(String(description ?? ""), toolNames), collectStrings(rest).filter(isSentence).join("\n")], TOOL_WARN, stopAt);
}

export type Suspicion = {
  reason: string;
  sure: boolean;
  unchecked: boolean; // there is no score, for example because the model is still loading
};

// Give each text to the AI model, and keep the highest score.
async function checkWithClassifier(texts: string[], cutoff: number, stopAt?: number): Promise<Suspicion | undefined> {
  try {
    let highest = 0;
    for (const text of texts) {
      if (text && highest < TOOL_BLOCK) highest = Math.max(highest, await scorer(text, stopAt));
    }
    if (highest < cutoff) return undefined;
    // Cut off, not rounded, so 0.996 does not look like 1.00.
    const shown = (Math.floor(highest * 100) / 100).toFixed(2);
    return { reason: `possible prompt injection (score ${shown})`, sure: highest >= TOOL_BLOCK, unchecked: false };
  } catch (error) {
    // Not sure = say so. Never look like the text was checked.
    return { reason: "the text could not be checked: " + (error as Error).message, sure: false, unchecked: true };
  }
}
