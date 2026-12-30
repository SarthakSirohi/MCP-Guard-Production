// MCP Guard: start the real server, and really stop it
//
// "npx some-server" starts a program that starts another program. On Windows,
// npx, pnpm, yarn, ... are also not real programs but ".cmd" files. cross-spawn
// knows how to start those, and how to pass strange arguments safely.

import { spawnSync, type ChildProcess } from "node:child_process";
import spawn from "cross-spawn";

const isWindows = process.platform === "win32";

export function startServer(command: string, args: string[]): ChildProcess {
  return spawn(command, args, {
    // [stdin, stdout, stderr]
    //   "pipe"    = give Guard a pipe, so we can write to it / read from it
    //   "inherit" = share Guard's own stderr, so the server's logs still show
    stdio: ["pipe", "pipe", "inherit"],
    windowsHide: true,
    // Mac and Linux: give the server its own group, so we can stop the whole group.
    detached: !isWindows,
  });
}

// Stop the server AND every program it started.
export function killServer(child: ChildProcess, force = false) {
  if (child.pid === undefined) return;
  if (isWindows) {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    return;
  }
  try {
    process.kill(-child.pid, force ? "SIGKILL" : "SIGTERM"); // minus = the whole group
  } catch {
    // It has already stopped.
  }
}
