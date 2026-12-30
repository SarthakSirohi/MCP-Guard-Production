// MCP Guard: ask the model helper for scores (see protocol.ts for the why)

import { spawn } from "node:child_process";
import * as net from "node:net";
import * as os from "node:os";
import * as readline from "node:readline";
import { fileURLToPath } from "node:url";
import { MAX_TEXT, helperAddress, newNonce, proof, readKey, sameProof } from "./protocol.js";

type Waiting = { resolve: (score: number) => void; reject: (error: Error) => void };
type Connection = { socket: net.Socket; waiting: Map<number, Waiting> };

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function startHelper() {
  // From the source folder, the helper is a .ts file, and Node needs tsx for it.
  const isSource = import.meta.url.endsWith(".ts");
  const file = fileURLToPath(new URL(isSource ? "./helper.ts" : "./helper.js", import.meta.url));
  const args = isSource ? ["--import", import.meta.resolve("tsx"), file] : [file];

  // detached = it keeps running when this Guard stops, because others may use it
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    cwd: os.homedir(), // not your project folder: Windows would not let you delete it
  });
  child.on("error", () => {}); // connecting will fail, and that is reported
  child.unref();
}

// One try to connect. Both sides prove that they know the key.
function tryConnect(): Promise<Connection> {
  return new Promise((resolve, reject) => {
    const key = readKey();
    const socket = net.connect(helperAddress());
    const waiting: Connection["waiting"] = new Map();
    const myNonce = newNonce();
    let helperNonce: string | undefined;
    let trusted = false;

    const timer = setTimeout(() => socket.destroy(new Error("no answer")), 5000);
    socket.on("error", () => {}); // "close" always comes after it
    socket.on("close", () => {
      clearTimeout(timer);
      const error = new Error("the model helper stopped");
      reject(error);
      for (const one of waiting.values()) one.reject(error);
      if (current?.socket === socket) current = undefined;
    });

    const lines = readline.createInterface({ input: socket });
    lines.on("error", () => {}); // it repeats the errors of the socket
    lines.on("line", (line) => {
      let message: any;
      try {
        message = JSON.parse(line);
      } catch {
        return void socket.destroy();
      }

      if (trusted) {
        const one = waiting.get(message.id);
        waiting.delete(message.id);
        if (typeof message.score === "number") one?.resolve(message.score);
        else one?.reject(new Error(String(message.error)));
      } else if (helperNonce === undefined) {
        helperNonce = String(message.nonce);
        socket.write(JSON.stringify({ nonce: myNonce, proof: proof(key, "guard", helperNonce, myNonce) }) + "\n");
      } else if (sameProof(message.proof, proof(key, "helper", helperNonce, myNonce))) {
        trusted = true;
        clearTimeout(timer);
        resolve({ socket, waiting });
      } else {
        socket.destroy(); // someone else pretends to be the helper
      }
    });
  });
}

type Current = { socket?: net.Socket; ready: Promise<Connection> };
let current: Current | undefined;

// Connect, and start the helper if it is not running yet.
async function openConnection(): Promise<Connection> {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      return await tryConnect();
    } catch {
      if (attempt % 20 === 0) startHelper(); // at 0, 5 and 10 seconds
      await pause(250);
    }
  }
  throw new Error("could not start the model helper");
}

function connection(): Promise<Connection> {
  if (!current) {
    const mine: Current = { ready: openConnection() };
    current = mine;
    mine.ready.then(
      ({ socket }) => {
        mine.socket = socket;
        if (socket.destroyed && current === mine) current = undefined;
      },
      () => {
        if (current === mine) current = undefined;
      },
    );
  }
  return current.ready;
}

let nextId = 1;

async function askOnce(text: string, stopAt: number): Promise<number> {
  const { socket, waiting } = await connection();
  const id = nextId++;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    const ms = Math.min(stopAt - Date.now(), 24 * 3600_000); // JSON has no "Infinity"
    socket.write(JSON.stringify({ id, text, ms }) + "\n");
  });
}

// The score of a text, like scoreText in classifier.ts, but from the helper.
// Gives an error if there is no score at the time "stopAt".
export async function askHelper(text: string, stopAt = Infinity): Promise<number> {
  // The helper does not read more than this anyway (see classifier.ts).
  const ask = () => askOnce(text.slice(0, MAX_TEXT + 1), stopAt);
  // The helper can stop at any moment (a crash). Then try once more.
  const work = ask().catch((error) => (error.message === "the model helper stopped" ? ask() : Promise.reject(error)));
  if (stopAt === Infinity) return work;

  let timer: NodeJS.Timeout;
  const tooLate = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("the AI model was not ready in time")), Math.max(0, stopAt - Date.now()));
  });
  return Promise.race([work, tooLate]).finally(() => clearTimeout(timer));
}
