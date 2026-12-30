// The comparison shown before the user picks a version of a note.
import assert from "node:assert/strict";
import test from "node:test";
import { loadSource } from "./source.mjs";

const { diffLines } = await loadSource({ textDiff: ["diffLines"] });
const lines = (count) => Array.from({ length: count }, (_, index) => `Line ${index}`);
const changes = (ops) => ops.filter((op) => op.type !== "ctx").map((op) => `${op.type} ${op.line}`);

test("one change deep in a very long note is shown as one change", () => {
  const before = lines(20000);
  const after = [...before];
  after[15000] = "Changed";
  const ops = diffLines(before, after);
  assert.deepEqual(changes(ops).sort(), ["add Changed", "remove Line 15000"]);
  assert.equal(ops.length, 20001);
});

test("a comparison always contains every line of both versions", () => {
  for (const [a, b] of [[[], ["x"]], [["x"], []], [["a", "a"], ["a"]], [["a", "b", "c"], ["c", "b", "a"]], [["a"], ["a"]]]) {
    const ops = diffLines(a, b);
    assert.deepEqual(ops.filter((op) => op.type !== "add").map((op) => op.line), a);
    assert.deepEqual(ops.filter((op) => op.type !== "remove").map((op) => op.line), b);
  }
});
