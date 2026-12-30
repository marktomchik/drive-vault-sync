// Files that could not be sent while there was no connection.
import assert from "node:assert/strict";
import test from "node:test";
import { loadSource } from "./source.mjs";

const { OfflineSyncQueue } = await loadSource({ offlineQueue: ["OfflineSyncQueue"] });

function savedQueue(items = []) {
  const disk = { items, saves: 0 };
  const queue = new OfflineSyncQueue(() => disk.items, async (next) => { disk.items = next; disk.saves += 1; }, () => "phone");
  return { disk, queue };
}

test("a file that fails again and again is listed once, with this device's id", async () => {
  const { disk, queue } = savedQueue();
  for (const path of ["Notes/a.md", "b.md", "Notes/a.md"]) await queue.enqueue("upload", path);
  assert.deepEqual(disk.items.map((item) => item.path), ["b.md", "Notes/a.md"]);
  assert.ok(disk.items.every((item) => item.type === "upload" && item.deviceId === "phone" && item.createdAt > 0 && item.id));
});

test("the list survives a restart and is emptied after a successful sync, without needless writes", async () => {
  const saved = [{ id: "1", type: "upload", path: "a.md", createdAt: 1, deviceId: "phone" }];
  const { disk, queue } = savedQueue(saved);
  await queue.enqueue("upload", "b.md");
  assert.equal(disk.items.length, 2, "what 1.3.4 saved is kept");
  await queue.clear();
  await queue.clear();
  assert.deepEqual([disk.items, disk.saves], [[], 2]);
});
