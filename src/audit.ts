// MCP Guard: the audit log (Guard's notebook)
//
// Every request that Guard passes along becomes TWO lines in audit.jsonl:
//   "sent"      written BEFORE the request is passed along
//   "finished"  written when the reply comes back
// A "sent" line without a "finished" line means: no reply ever came
// (for example, the server crashed). A blocked message gets one line.
// JSONL = one JSON object per line.

import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { redact } from "./detectors/secrets.js";
import { homeFile } from "./home.js";
import type { RequestId } from "./pending.js";

export const auditFile = (number = 0) => homeFile(number ? `audit.${number}.jsonl` : "audit.jsonl");

const MAX_SIZE = 10 * 1024 * 1024; // 10 MB. Then a new file starts.
const KEEP = 3; // old files: audit.1.jsonl (the newest) to audit.3.jsonl

// A random name for this run of Guard. Request ids start again from a low
// number in every run, so only session + id together point to one request.
const SESSION = randomUUID();

// All your servers share one log, so each line says which server it is about.
let server: string | undefined;
export const setAuditServer = (name: string) => (server = name);

export type AuditEntry = {
  event?: "sent" | "finished"; // only for requests that were passed along
  id?: RequestId; // the request's id: the same in "sent" and "finished"
  dir: "toServer" | "toHost"; // which way the message was going
  method: string;
  tool?: string; // only for tool calls
  decision: "forward" | "block" | "flag"; // flag = passed along, but looks bad
  reason?: string; // why it was blocked or flagged
  ms?: number; // how long the reply took
};

// audit.jsonl is full: audit.2 becomes audit.3, audit.1 becomes audit.2, ...
function startNewFileIfFull() {
  const size = fs.statSync(auditFile(), { throwIfNoEntry: false })?.size ?? 0;
  if (size < MAX_SIZE) return;
  try {
    for (let number = KEEP - 1; number >= 0; number--) {
      if (fs.existsSync(auditFile(number))) fs.renameSync(auditFile(number), auditFile(number + 1));
    }
  } catch {
    // Another Guard is doing the same right now. Fine: the next line tries again.
  }
}

export function writeAudit(entry: AuditEntry) {
  // ts is the time right now. "...entry" copies in all the other fields.
  const record = { ts: new Date().toISOString(), session: SESSION, server, ...entry };

  // Take secrets out of every text first, or the log itself would leak them.
  const line = JSON.stringify(record, (_key, value) =>
    typeof value === "string" ? redact(value) : value,
  );

  try {
    startNewFileIfFull();
    fs.appendFileSync(auditFile(), line + "\n", { mode: 0o600 });
  } catch (error) {
    // Could not write (for example, the disk is full). Say so, but keep running.
    console.error("[guard] could not write the audit log:", error);
  }
}
