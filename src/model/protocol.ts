// MCP Guard: how Guard and the model helper find and trust each other
//
// The AI model needs almost 1 GB of memory. So it does not run inside every
// Guard: it runs once, in a small background program (helper.ts), and every
// Guard asks it for scores (client.ts).
//
// They talk through a "pipe" (Windows) or "socket" (Mac, Linux): a connection
// that stays on this computer. Another user of the same computer could try to
// connect too, or pretend to be the helper. So both sides must first prove
// that they can read a secret key in your own .mcp-guard folder. The key itself
// is never sent.

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { homeFile, homeFolder } from "../home.js";
import { VERSION } from "../version.js";

// Longer texts are not read to the end. About 60 pages.
export const MAX_TEXT = 200_000;

export function helperAddress(): string {
  // The version is part of the name, so an old helper never serves a new Guard.
  const id = createHash("sha256").update(path.resolve(homeFolder()) + VERSION).digest("hex").slice(0, 16);
  if (process.platform === "win32") return `\\\\.\\pipe\\mcp-guard-${id}`;

  const file = homeFile(`helper-${id}.sock`);
  return file.length < 100 ? file : `/tmp/mcp-guard-${id}.sock`; // a longer name is not allowed
}

export function readKey(): string {
  const file = homeFile("helper.key");
  try {
    fs.writeFileSync(file, randomBytes(32).toString("hex"), { flag: "wx", mode: 0o600 }); // wx = only if it is new
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const key = fs.readFileSync(file, "utf8");
  if (key.length !== 64) throw new Error("helper.key is not complete");
  return key;
}

export const newNonce = () => randomBytes(16).toString("hex");

// Only someone with the key can work this out.
export function proof(key: string, who: "guard" | "helper", helperNonce: string, guardNonce: string): string {
  return createHmac("sha256", key).update(`${who}:${helperNonce}:${guardNonce}`).digest("hex");
}

export function sameProof(a: unknown, b: string): boolean {
  if (typeof a !== "string" || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}
