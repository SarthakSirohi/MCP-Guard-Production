// MCP Guard: the model helper, a background program that holds the AI model
//
// The first Guard starts it (see client.ts). It stops by itself when no Guard
// has been connected for 5 minutes, and then the memory is free again.
//
//   Guard asks:     { id, text, ms }    ms = how long it may take
//   helper replies: { id, score }  or  { id, error }

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as net from "node:net";
import * as readline from "node:readline";
import { loadClassifier, scoreText } from "../detectors/classifier.js";
import { helperAddress, newNonce, proof, readKey, sameProof } from "./protocol.js";

const IDLE_MS = Number(process.env.MCP_GUARD_HELPER_IDLE_MS ?? 5 * 60_000);
const address = helperAddress();
const key = readKey();

let connections = 0;
let isLoading = true;
loadClassifier().catch(() => {}).finally(() => (isLoading = false));

// Stop when nobody needs us. But never in the middle of the download.
let quietSince = Date.now();
setInterval(() => {
  if (connections > 0 || isLoading) quietSince = Date.now();
  if (Date.now() - quietSince > IDLE_MS) process.exit(0);
}, Math.min(IDLE_MS, 5000));

// Tool lists are asked for again and again, so remember the last scores.
const remembered = new Map<string, number>();

async function score(text: string, ms: number): Promise<number> {
  const id = createHash("sha256").update(text).digest("hex");
  const known = remembered.get(id);
  if (known !== undefined) return known;

  await loadClassifier();
  const result = await scoreText(text, Date.now() + ms);
  if (remembered.size >= 5000) remembered.delete(remembered.keys().next().value!); // the oldest
  remembered.set(id, result);
  return result;
}

const server = net.createServer((socket) => {
  connections++;
  socket.on("close", () => connections--);
  socket.on("error", () => socket.destroy());
  const send = (message: object) => {
    if (!socket.destroyed) socket.write(JSON.stringify(message) + "\n");
  };

  // First: is this really our Guard? It gets 5 seconds to prove it.
  let trusted = false;
  const nonce = newNonce();
  send({ nonce });
  setTimeout(() => trusted || socket.destroy(), 5000).unref();

  const lines = readline.createInterface({ input: socket });
  lines.on("error", () => {}); // it repeats the errors of the socket
  lines.on("line", async (line) => {
    let message: any;
    try {
      message = JSON.parse(line);
    } catch {
      return socket.destroy();
    }

    if (!trusted) {
      const guardNonce = String(message?.nonce);
      if (!sameProof(message?.proof, proof(key, "guard", nonce, guardNonce))) return socket.destroy();
      trusted = true;
      return send({ proof: proof(key, "helper", nonce, guardNonce) });
    }

    try {
      send({ id: message.id, score: await score(String(message.text), Number(message.ms)) });
    } catch (error) {
      send({ id: message.id, error: (error as Error).message });
    }
  });
});

// Two Guards can start two helpers at the same time. Only one gets the address.
server.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code !== "EADDRINUSE" || process.platform === "win32") process.exit(0);

  // Mac and Linux: a helper that crashed leaves its file behind.
  net
    .connect(address)
    .on("connect", () => process.exit(0)) // no, it is alive
    .on("error", () => {
      fs.rmSync(address, { force: true });
      server.listen(address);
    });
});
server.listen(address, () => {
  if (process.platform !== "win32") fs.chmodSync(address, 0o600);
});
