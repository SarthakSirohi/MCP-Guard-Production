// Tests for reading lines without filling the memory.
//
// Run with:   npm test

import { Readable } from "node:stream";
import { expect, it } from "vitest";
import { findId, readLines } from "../src/lines.js";

async function read(pieces: string[], max?: number) {
  const lines = [];
  for await (const line of readLines(Readable.from(pieces.map((piece) => Buffer.from(piece))), max)) lines.push(line);
  return lines;
}

it("reads lines that arrive in pieces", async () => {
  const lines = await read(["on", "e\r\ntwo\n\nth", "ree"]);
  expect(lines.map((line) => line.text)).toEqual(["one", "two", "", "three"]);
});

it("keeps a character whole that is cut in the middle", async () => {
  const bytes = Buffer.from("é\n");
  const lines = [];
  for await (const line of readLines(Readable.from([bytes.subarray(0, 1), bytes.subarray(1)]))) lines.push(line.text);
  expect(lines).toEqual(["é"]);
});

it("throws away a line that is too long, but not the next one", async () => {
  const lines = await read(['{"id":7,"x":"', "a".repeat(50), "a".repeat(50), '"}\nnext\n'], 60);
  expect(lines.map((line) => line.tooLong)).toEqual([true, false]);
  expect(findId(lines[0].text)).toBe(7);
  expect(lines[1].text).toBe("next");
});

it("finds the id only at the start or the end", () => {
  expect(findId('{"jsonrpc":"2.0","id":"a\\"b","result":{')).toBe('a"b');
  expect(findId('{"result":{"x":1 ... "}]},"jsonrpc":"2.0","id":3}')).toBe(3);
  expect(findId('{"result":{"id":5,"x":" ... "}}')).toBeUndefined();
});
