// Edits of the same note on two devices: put together when they do not touch each other, otherwise the user decides.
import assert from "node:assert/strict";
import test from "node:test";
import { loadSource } from "./source.mjs";

const { MergeEngine } = await loadSource({ merge: ["MergeEngine"] });
const merge = (base, local, remote, path = "Daily.md") => new MergeEngine().merge(path, base, local, remote);

test("text added in two places of a note is kept from both devices", () => {
  const { status, content } = merge("# Day\n\n## Plan\n", "# Day\nfrom the laptop\n\n## Plan\n", "# Day\n\n## Plan\nfrom the phone\n");
  assert.equal(status, "merged");
  assert.equal(content, "# Day\nfrom the laptop\n\n## Plan\nfrom the phone\n");
});

for (const [what, base, local, remote] of [
  ["the same line changed in two ways", "- [ ] call\n", "- [x] call\n", "- [ ] call today\n"],
  ["a line deleted here and changed there", "one\ntwo\n", "one\n", "one\ntwo and a half\n"]
]) {
  test(`${what} is a question for the user`, () => assert.equal(merge(base, local, remote).status, "conflict"));
}

test("files that break when their lines are mixed are never merged", () => {
  for (const path of ["data.json", "Plan.canvas", ".obsidian/app.json"]) {
    assert.equal(merge("{\n\n\n}", "{\n\"a\":1\n\n\n}", "{\n\n\n\"b\":1\n}", path).status, "conflict", path);
  }
});
