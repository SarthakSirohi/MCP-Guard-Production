// MCP Guard: read a stream line by line, but not forever
//
// Node's own readline keeps a line in memory until it ends. A bad server could
// send one endless line and fill your memory. Here a line that is too long is
// thrown away. Only its start and end are kept, to find out which request it
// belongs to.

import type { Readable } from "node:stream";

export const MAX_LINE = 50 * 1024 * 1024; // 50 MB. Big screenshots are a few MB.
const KEEP = 4096;

export type Line = { text: string; tooLong: boolean };

export async function* readLines(stream: Readable, max = MAX_LINE): AsyncGenerator<Line> {
  let parts: Buffer[] = [];
  let size = 0;
  let start: Buffer | undefined; // only if this line is too long
  let end = Buffer.alloc(0);

  const add = (part: Buffer) => {
    size += part.length;
    if (size <= max) return void parts.push(part);
    start ??= Buffer.concat([...parts, part]).subarray(0, KEEP);
    end = Buffer.concat([end, part.subarray(-KEEP)]).subarray(-KEEP);
    parts = [];
  };
  const finish = (): Line => {
    const text = start ? `${start} ${end}` : Buffer.concat(parts).toString("utf8").replace(/\r$/, "");
    const line = { text, tooLong: start !== undefined };
    parts = [];
    size = 0;
    start = undefined;
    end = Buffer.alloc(0);
    return line;
  };

  for await (const chunk of stream as AsyncIterable<Buffer>) {
    let from = 0;
    for (let at = chunk.indexOf(10); at !== -1; at = chunk.indexOf(10, from)) {
      add(chunk.subarray(from, at)); // 10 is "\n"
      yield finish();
      from = at + 1;
    }
    if (from < chunk.length) add(chunk.subarray(from));
  }
  if (size > 0) yield finish(); // the last line can end without "\n"
}

// Find the id in a message that is too long to read. It is the first or the
// last field, so look only there. In the middle, a server could write anything.
export function findId(text: string): string | number | undefined {
  const id = String.raw`"id"\s*:\s*(-?\d+|"(?:[^"\\]|\\.)*")`;
  const match =
    text.match(new RegExp(String.raw`^\s*\{\s*(?:"jsonrpc"\s*:\s*"2\.0"\s*,\s*)?${id}`)) ??
    text.match(new RegExp(String.raw`${id}\s*(?:,\s*"jsonrpc"\s*:\s*"2\.0"\s*)?\}\s*$`));
  return match ? JSON.parse(match[1]) : undefined;
}
