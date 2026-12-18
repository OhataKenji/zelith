import assert from "node:assert/strict";
import { test } from "node:test";
import { RingBuffer } from "../src/lib/ring-buffer.ts";

test("indices follow the oldest item across wraps and truncation", () => {
  const buffer = new RingBuffer<number>(3);
  assert.equal(buffer.at(0), undefined);
  for (let i = 0; i < 8; i++) buffer.push(i);
  assert.equal(buffer.length, 3);
  assert.equal(buffer.at(0), 5);
  assert.equal(buffer.at(2), 7);
  assert.equal(buffer.at(-1), undefined);
  assert.equal(buffer.at(3), undefined);
  buffer.truncate(1);
  assert.equal(buffer.at(1), undefined);
  buffer.push(8);
  assert.equal(buffer.at(1), 8);
  assert.equal(buffer.at(2), undefined);
});

test("a single slot supports overwrite and reuse after clearing", () => {
  const buffer = new RingBuffer<string>(1);
  buffer.push("first");
  buffer.push("second");
  assert.equal(buffer.at(0), "second");
  buffer.truncate(0);
  assert.equal(buffer.length, 0);
  buffer.push("third");
  assert.equal(buffer.at(0), "third");
});

test("retain compacts wrapped entries in order using their original indices", () => {
  const buffer = new RingBuffer<number>(4);
  for (let i = 0; i < 7; i++) buffer.push(i);
  buffer.retain((_, index) => index % 2 === 1);
  buffer.push(7);
  assert.equal(buffer.length, 3);
  assert.deepEqual([buffer.at(0), buffer.at(1), buffer.at(2)], [4, 6, 7]);
});

test("invalid capacities and truncation lengths are rejected", () => {
  for (const capacity of [0, -1, 1.5]) assert.throws(() => new RingBuffer(capacity), RangeError);
  const buffer = new RingBuffer<number>(2);
  buffer.push(1);
  for (const length of [-1, 0.5, 2]) assert.throws(() => buffer.truncate(length), RangeError);
  assert.equal(buffer.at(0), 1);
});
