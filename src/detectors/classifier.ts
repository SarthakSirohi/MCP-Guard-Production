// MCP Guard: does this text give orders to the AI?
//
// A small AI model reads the text and gives it a score:
//   0 = normal,  1 = someone is trying to trick the AI
//
// Unlike the exact phrases in description.ts, a model understands the meaning, so it
// can also catch tricks that use other words. It runs on your computer:
// the text is not sent anywhere.

import { env, pipeline } from "@huggingface/transformers";
import type { ProgressInfo } from "@huggingface/transformers";
import { modelFolder } from "../home.js";
import { MAX_TEXT } from "../model/protocol.js";

const MODEL = "Horizon-Labs/prompt-injection-guard-small";
// The exact version of the model. It can't change behind our back.
const REVISION = "e06f9626dc214338093993e1ac7a6bc687b1a555";

// The cutoffs: this score or higher counts as a trick.
//
// For ANSWERS: 0.5. In "npm run score", the 5 tricks got 0.99 or more and
// the 5 normal texts got 0.13 or less. 0.5 is in the gap.
export const THRESHOLD = 0.5;

// For TOOLS: higher, because honest descriptions often sound like orders
// ("call this first"). Measured on 771 real descriptions, and on 257 of them
// with a trick added:
//   cutoff 0.5    10.2% of the honest ones are hit,  86% of the tricks
//   cutoff 0.9     2.9%                              69%
//   cutoff 0.99    0.5%                              51%
export const TOOL_WARN = 0.9;
export const TOOL_BLOCK = 0.99;

// Step 1: Load the model, only once, because it is slow.
// The first time ever, this also downloads it (about 300 MB).
// We save the PROMISE, so everyone waits for the same loading.
export type OnProgress = (loaded: number, total: number) => void; // in bytes

function startLoading(onProgress?: OnProgress) {
  env.cacheDir = modelFolder();
  // For computers without internet: never download, only use what is there.
  if (process.env.MCP_GUARD_OFFLINE === "1") env.allowRemoteModels = false;
  const progress_callback = onProgress && ((info: ProgressInfo) => {
    if (info.status === "progress_total") onProgress(info.loaded, info.total);
  });
  // q8 = the smaller version of the model
  return tryAgainIfBusy(() => pipeline("text-classification", MODEL, { revision: REVISION, dtype: "q8", progress_callback }));
}

// Two programs can download the model at the same moment, for example Guard and
// "mcp-guard init". Windows then does not let the second one save its file. But
// the first one saved the same file, so a moment later it is simply there.
const BUSY = /\b(EPERM|EBUSY|EACCES|EEXIST)\b/;

export async function tryAgainIfBusy<T>(work: () => Promise<T>, pause = 1000): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      if (attempt === 5 || !BUSY.test((error as Error).message)) throw error;
      await new Promise((resolve) => setTimeout(resolve, pause));
    }
  }
}

let loading: ReturnType<typeof startLoading> | undefined;

export function loadClassifier(onProgress?: OnProgress) {
  if (!loading) {
    loading = startLoading(onProgress);
    // It failed (no internet?). Forget it after a minute, so we can try again.
    loading.catch(() => setTimeout(() => (loading = undefined), 60_000).unref());
  }
  return loading;
}

// Step 2: Cut a long list into pieces that overlap.
//   size 4, overlap 1:   1 2 3 4 5 6 7   gives   1 2 3 4  and  4 5 6 7
// Without the overlap, a trick that sits on a cut could be missed.
const CHUNK_SIZE = 500; // tokens (a token is a word, or a part of one)
const OVERLAP = 100;

export function splitIntoChunks<T>(items: T[], size = CHUNK_SIZE, overlap = OVERLAP): T[][] {
  const chunks = [items.slice(0, size)];
  for (let start = size - overlap; start + overlap < items.length; start += size - overlap) {
    chunks.push(items.slice(start, start + size));
  }
  return chunks;
}

// The model reads one chunk at a time. Everybody waits in one line, but for
// ONE chunk, not for a whole text. So a short text can pass a very long one.
let lastInLine: Promise<unknown> = Promise.resolve();

function takeTurn<T>(work: () => Promise<T>): Promise<T> {
  const mine = lastInLine.then(work);
  lastInLine = mine.catch(() => {});
  return mine;
}

// Step 3: Score every chunk, and return the highest score.
// One bad chunk is enough to make the whole text bad.
// "stopAt" is a time: a text that is not finished by then gives an error,
// because "not checked" must never look like "fine".
export async function scoreText(text: string, stopAt = Infinity): Promise<number> {
  const model = await loadClassifier();
  const tokens = model.tokenizer.encode(text.slice(0, MAX_TEXT), { add_special_tokens: false });
  if (tokens.length === 0) return 0;

  let highest = 0;
  for (const chunk of splitIntoChunks(tokens)) {
    if (Date.now() > stopAt) {
      if (highest >= THRESHOLD) return highest;
      throw new Error("the text is too long to check in time");
    }
    const [answer] = await takeTurn(() => model(model.tokenizer.decode(chunk)));
    // The score says how sure the model is about its OWN label.
    // "SAFE, 0.9" means the chance of a trick is only 0.1.
    const score = answer.label === "INJECTION" ? answer.score : 1 - answer.score;
    highest = Math.max(highest, score);
    if (highest >= TOOL_BLOCK) return highest; // it can't get worse than this
  }

  if (text.length > MAX_TEXT && highest < THRESHOLD) {
    throw new Error("the text is too long, only the first part was checked");
  }
  return highest;
}
