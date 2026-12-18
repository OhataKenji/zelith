import assert from "node:assert/strict";
import { test } from "node:test";
import { RingBuffer } from "../src/lib/ring-buffer.ts";

test("indices follow the oldest item across wraps and truncation", () => {
  const buffer = new RingBuffer<number>(3);
  assert.equal(buffer.at(0), undefined);
  for (let i = 0; i < 8; i++) buffer.write(buffer.length, i);
  assert.equal(buffer.length, 3);
  assert.equal(buffer.at(0), 5);
  assert.equal(buffer.at(2), 7);
  assert.equal(buffer.at(-1), undefined);
  assert.equal(buffer.at(3), undefined);
  buffer.truncate(1);
  assert.equal(buffer.at(1), undefined);
  buffer.write(buffer.length, 8);
  assert.equal(buffer.at(1), 8);
  assert.equal(buffer.at(2), undefined);
});

test("a single slot supports overwrite and reuse after clearing", () => {
  const buffer = new RingBuffer<string>(1);
  buffer.write(buffer.length, "first");
  buffer.write(buffer.length, "second");
  assert.equal(buffer.at(0), "second");
  buffer.truncate(0);
  assert.equal(buffer.length, 0);
  buffer.write(buffer.length, "third");
  assert.equal(buffer.at(0), "third");
});

test("replacing a wrapped entry preserves its neighbors", () => {
  const buffer = new RingBuffer<number>(3);
  for (let i = 0; i < 5; i++) buffer.write(buffer.length, i);
  buffer.write(1, 9);
  assert.deepEqual([buffer.at(0), buffer.at(1), buffer.at(2)], [2, 9, 4]);
});

test("invalid capacities and truncation lengths are rejected", () => {
  for (const capacity of [0, -1, 1.5]) assert.throws(() => new RingBuffer(capacity), RangeError);
  const buffer = new RingBuffer<number>(2);
  buffer.write(buffer.length, 1);
  assert.throws(() => buffer.write(2, 3), RangeError);
  for (const length of [-1, 0.5, 2]) assert.throws(() => buffer.truncate(length), RangeError);
  assert.equal(buffer.at(0), 1);
});
