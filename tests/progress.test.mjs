import assert from "node:assert/strict";
import test from "node:test";
import { loadSource } from "./source.mjs";

const { SyncProgressTracker, progressPercent, isIndeterminate } = await loadSource({ progress: ["SyncProgressTracker", "progressPercent", "isIndeterminate"] });

test("tracks stages, transfers, counters and errors", () => {
  const emitted = [];
  const tracker = new SyncProgressTracker((state) => emitted.push(state.stage));
  tracker.begin("Sync");
  assert.equal(tracker.getState().active, true);
  assert.equal(isIndeterminate(tracker.getState()), true);

  tracker.setScanProgress(5, 10);
  assert.equal(tracker.getState().stage, "scanning");
  assert.equal(progressPercent(tracker.getState()), 50);

  tracker.setStage("transferring", "Transferring files…");
  tracker.growTotalBy(3);
  tracker.start("a.md", "upload");
  tracker.finish("a.md");
  tracker.start("b.md", "download");
  tracker.finish("b.md", "error", "HTTP 500");
  tracker.markDone("c.md", "delete-remote");

  const state = tracker.getState();
  assert.equal(state.completed, 3);
  assert.equal(state.total, 3);
  assert.equal(state.counts.upload, 1);
  assert.equal(state.counts["delete-remote"], 1);
  assert.equal(state.counts.error, 1);
  assert.equal(state.items.find((item) => item.path === "b.md").detail, "HTTP 500");
  assert.equal(progressPercent(state), 100);
  assert.ok(emitted.length > 0);
});

test("fail() reuses an existing error row instead of double counting", () => {
  const tracker = new SyncProgressTracker(() => undefined);
  tracker.begin();
  tracker.setStage("transferring", "");
  tracker.start("x.md", "upload");
  tracker.finish("x.md", "error", "first");
  tracker.fail("x.md", "final message");
  const state = tracker.getState();
  assert.equal(state.counts.error, 1);
  assert.equal(state.items.length, 1);
  assert.equal(state.items[0].detail, "final message");

  tracker.fail("y.md", "never started", "download");
  assert.equal(tracker.getState().counts.error, 2);
});

test("end() keeps rows visible and closes unfinished ones", () => {
  const tracker = new SyncProgressTracker(() => undefined);
  tracker.begin();
  tracker.start("slow.md", "upload");
  tracker.end("Network down");
  const state = tracker.getState();
  assert.equal(state.active, false);
  assert.equal(state.error, "Network down");
  assert.equal(state.items[0].status, "error");
});

test("files that failed stay in the list however many files follow, and their number matches the counter", () => {
  const tracker = new SyncProgressTracker(() => undefined);
  tracker.begin();
  tracker.setStage("transferring", "");
  for (let index = 0; index < 6; index += 1) tracker.fail(`bad${index}.md`, "HTTP 500", "upload");
  for (let index = 0; index < 1000; index += 1) tracker.markDone(`good${index}.md`, "upload");
  tracker.start("cut-off.md", "download");
  tracker.end("Network down");
  const state = tracker.getState();
  assert.equal(state.items.filter((item) => item.status === "error").length, 7);
  assert.equal(state.counts.error, 7);
  assert.ok(state.items.length <= 300, `${state.items.length} rows`);
  assert.equal(state.items[0].path, "cut-off.md");
});
