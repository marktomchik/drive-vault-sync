// Recent notes are transferred first.
import assert from "node:assert/strict";
import test from "node:test";
import { loadSource } from "./source.mjs";

const { DEFAULT_SETTINGS, recentFirst, recentFirstMetas } = await loadSource({ types: ["DEFAULT_SETTINGS"], syncOrder: ["recentFirst", "recentFirstMetas"] });
const day = 864e5;
const now = Date.parse("2026-11-23T12:00:00Z");

test("the default is 14 days", () => assert.equal(DEFAULT_SETTINGS.recentFirstDays, 14));

test("files from the last 14 days come first, newest first; the rest keep their order", () => {
  const paths = ["old-b.md", "week.md", "old-a.md", "today.md", "cloud-only.md", "yesterday.md", "15-days.md"];
  const local = {
    "old-b.md": { mtime: now - 100 * day },
    "week.md": { mtime: now - 7 * day },
    "old-a.md": { mtime: now - 30 * day },
    "today.md": { mtime: now - 3600e3 },
    "yesterday.md": { mtime: now - day },
    "15-days.md": { mtime: now - 15 * day }
  };
  const files = { "cloud-only.md": { mtime: now - 40 * day, updatedAt: now - 2 * day }, "old-a.md": { mtime: now - 30 * day, updatedAt: now - 30 * day } };
  assert.deepEqual(recentFirst(paths, local, files, now, 14), ["today.md", "yesterday.md", "cloud-only.md", "week.md", "old-b.md", "old-a.md", "15-days.md"]);
});

test("0 days keeps the old order", () => {
  assert.deepEqual(recentFirst(["b", "a"], { a: { mtime: now } }, {}, now, 0), ["b", "a"]);
});

test("a whole-cloud download goes newest first too", () => {
  const metas = [{ path: "old.md", mtime: now - 60 * day }, { path: "new.md", mtime: now - day }, { path: "newer.md", updatedAt: now - 3600e3 }];
  assert.deepEqual(recentFirstMetas(metas, now, 14).map((meta) => meta.path), ["newer.md", "new.md", "old.md"]);
});
