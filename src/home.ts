// MCP Guard: where Guard keeps its own files
//
// Everything goes into ONE folder for each user (~/.mcp-guard), and not into
// the folder Guard was started from. Some apps start it in a folder where it
// may not write, and then it could not save anything.
//
//   pins.json      the fingerprint of every tool (see detectors/pins.ts)
//   audit.jsonl    the log
//   policy.yaml    your rules, used when there is no --policy
//   models/        the AI model
//   backups/       copies of the settings that "mcp-guard init" changed

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export function homeFolder(): string {
  return process.env.MCP_GUARD_HOME ?? path.join(os.homedir(), ".mcp-guard");
}

export function homeFile(...names: string[]): string {
  return path.join(homeFolder(), ...names);
}

// Throws an error if the folder can't be made or can't be written to.
export function makeHomeFolder() {
  // 0o700 = only you may look inside (on Windows, your user folder does this)
  fs.mkdirSync(homeFolder(), { recursive: true, mode: 0o700 });
  fs.accessSync(homeFolder(), fs.constants.W_OK);
}

export function modelFolder(): string {
  return process.env.MCP_GUARD_MODEL_DIR ?? homeFile("models");
}

// Write a file in one go: first a copy next to it, then swap. If the computer
// stops halfway, the old file is still complete.
export function writeWhole(file: string, text: string, mode = 0o600) {
  const copy = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(copy, text, { mode });
    fs.renameSync(copy, file);
  } catch (error) {
    fs.rmSync(copy, { force: true });
    throw error;
  }
}
