// Faster syncing must never cost a note: parallel transfers, skipped work, file size limits, stopping at any moment.
import assert from "node:assert/strict";
import test from "node:test";
import { Cloud, device, pair, resetUi, settle, ui } from "./cloud.mjs";
import { loadSource } from "./source.mjs";

const { trimSnapshots, TaskPool, stringifyEntries } = await loadSource({
  localManifest: ["trimSnapshots"], utils: ["TaskPool", "stringifyEntries"]
});
const many = (count, folder = "New/Deep") => Object.fromEntries(Array.from({ length: count }, (_, i) => [`${folder}/${i % 3}/n${i}.md`, `text ${i}`]));
/** Requests overlap only if each one takes a moment. */
const slow = (cloud) => {
  const seen = { now: 0, most: 0 };
  cloud.hook = async ({ kind }) => {
    if (kind !== "create" && kind !== "download") return;
    seen.most = Math.max(seen.most, ++seen.now);
    await new Promise((resolve) => setTimeout(resolve, 2));
    seen.now -= 1;
  };
  return seen;
};

test("files are transferred side by side, and every folder on Drive is still created once", async () => {
  resetUi();
  const cloud = new Cloud().use();
  const seen = slow(cloud);
  const files = many(30);
  const A = device(cloud, "A", files);
  const B = device(cloud, "B");
  await A.firstUpload();
  assert.ok(seen.most > 1, "uploads overlap");
  const folders = [...cloud.files.values()].filter((file) => file.mimeType.endsWith("folder")).map((file) => `${file.parents[0]}/${file.name}`);
  assert.equal(new Set(folders).size, folders.length, "no folder exists twice");
  seen.most = 0;
  await B.download();
  assert.ok(seen.most > 1, "downloads overlap");
  for (const [path, text] of Object.entries(files)) assert.equal(B.get(path), text);
});

test("one failing file does not stop the others when files are transferred side by side", async () => {
  const { cloud, A, B } = await pair({ "a.md": "a" });
  for (const [path, text] of Object.entries(many(12))) A.put(path, text);
  cloud.hook = ({ kind, name }) => (kind === "create" && name === "n5.md" ? { status: 400, reason: "badRequest" } : undefined);
  await A.sync();
  assert.deepEqual(A.failures(), ["New/Deep/2/n5.md"]);
  cloud.hook = undefined;
  await settle(A, B);
  assert.equal(B.get("New/Deep/2/n5.md"), "text 5");
  assert.equal(B.list().length, 13);
});

test("two names that differ only in letter case never overwrite each other", async () => {
  resetUi();
  const cloud = new Cloud().use();
  const A = device(cloud, "A", { "Note.md": "first", "note.md": "second", "x.md": "x" });
  const B = device(cloud, "B", {}, { caseInsensitive: true, slowDisk: true });
  await A.firstUpload();
  await B.download();
  assert.equal(B.list().filter((path) => path.toLowerCase() === "note.md").length, 1);
  assert.equal(B.failures().length, 1, "the other one is reported");
  await settle(B, A);
  assert.deepEqual([A.get("Note.md"), A.get("note.md")], ["first", "second"]);
});

test("a sync without changes writes nothing and does not download the index again", async () => {
  const { cloud, A } = await pair(many(5));
  await A.sync();
  const { index, records } = A.state;
  cloud.requests.length = 0;
  await A.sync();
  assert.equal(A.state.index, index, "the index was not saved again");
  assert.equal(A.state.records, records);
  assert.deepEqual(cloud.requests.filter(({ kind }) => !["list", "info"].includes(kind)), []);
});

test("a file too large for this device stays where it is and is never taken for deleted", async () => {
  const { cloud, A, B } = await pair({ "small.md": "s", "film.mp4": "short" }, { maxBytes: 100 });
  B.put("film.mp4", "x".repeat(200));
  B.put("new.mp4", "y".repeat(200));
  A.put("huge.mp4", "z".repeat(200));
  A.put("small.md", "s2");
  await settle(B, A, B);
  assert.equal(B.get("film.mp4"), "x".repeat(200));
  assert.equal(B.get("new.mp4"), "y".repeat(200));
  assert.equal(A.get("film.mp4"), "short");
  assert.equal(B.get("small.md"), "s2", "everything else is synced");
  assert.ok(cloud.live().includes("film.mp4") && cloud.live().includes("huge.mp4"));
  assert.equal(B.get("huge.mp4"), undefined);
  assert.deepEqual(B.failures().sort(), ["film.mp4", "huge.mp4", "new.mp4"]);
  B.put("film.mp4", "small again");
  await settle(B, A);
  assert.equal(A.get("film.mp4"), "small again");
});

test("replacing a vault with the cloud copy leaves files alone that are too large for this device", async () => {
  const { A, B } = await pair({ "a.md": "a", "film.mp4": "short" }, { maxBytes: 100 });
  A.put("a.md", "a2");
  await A.sync();
  B.put("film.mp4", "x".repeat(200));
  await B.download();
  assert.equal(B.get("film.mp4"), "x".repeat(200));
  assert.equal(B.get("a.md"), "a2");
});

test("turning the plugin off stops a sync between two files; the next one completes it", async () => {
  const { cloud, A, B } = await pair({ "a.md": "a" }, {}, { parallel: 1 });
  for (const [path, text] of Object.entries(many(10))) A.put(path, text);
  let sent = 0;
  cloud.hook = ({ kind }) => { if (kind === "create" && ++sent === 3) A.state.stopped = true; };
  await assert.rejects(A.sync(), /turned off/);
  assert.equal(sent, 3, "nothing is sent after that");
  cloud.hook = undefined;
  A.state.stopped = false;
  await settle(A, B);
  assert.equal(B.list().length, 11);
  assert.deepEqual(A.list(), B.list());
});

test("a note without a stored base text is merged with the version Google Drive still has", async () => {
  const { A, B } = await pair({ "n.md": "one\n\ntwo\n\nthree\n" });
  for (const item of [A, B]) item.state.index = Object.fromEntries(Object.entries(item.state.index).map(([path, { baseSnapshot, ...entry }]) => [path, entry]));
  A.put("n.md", "one A\n\ntwo\n\nthree\n");
  B.put("n.md", "one\n\ntwo\n\nthree B\n");
  await settle(A, B);
  assert.equal(A.get("n.md"), "one A\n\ntwo\n\nthree B\n");
  assert.equal(B.get("n.md"), A.get("n.md"));
  assert.deepEqual(ui.asked, []);
});

test("without that version on Drive both texts are kept, as before", async () => {
  const { cloud, A, B } = await pair({ "n.md": "one\n\ntwo\n" });
  for (const item of [A, B]) item.state.index = Object.fromEntries(Object.entries(item.state.index).map(([path, { baseSnapshot, ...entry }]) => [path, entry]));
  const file = cloud.files.get(cloud.manifest().files["n.md"].driveFileId);
  file.revisions[0].id = "purged";
  A.put("n.md", "one A\n\ntwo\n");
  B.put("n.md", "one\n\ntwo B\n");
  ui.conflict = () => "keep-both";
  await settle(A, B);
  const texts = A.texts().join("|");
  assert.match(texts, /one A/);
  assert.match(texts, /two B/);
});

test("only the newest base texts are stored, and one that Drive could not replace always stays", () => {
  const text = "x".repeat(25);
  const entry = (extra) => ({ lastSyncedHash: "h", lastSyncedAt: 1, deleted: false, baseSnapshot: text, lastSyncedRemoteId: "id", lastSyncedRemoteRevision: "r", ...extra });
  const index = Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`${n}.md`, entry({ path: `${n}.md` })]));
  index["1.md"] = entry({ path: "1.md", lastSyncedRemoteRevision: undefined });
  const records = Object.fromEntries(Object.keys(index).map((path) => [path, { path, lastLocalModified: Number(path[0]) }]));
  const trimmed = trimSnapshots(index, records, 100);
  const kept = Object.keys(trimmed).filter((path) => trimmed[path].baseSnapshot !== undefined);
  assert.ok(kept.includes("1.md") && kept.includes("6.md"));
  assert.ok(!kept.includes("2.md"));
  assert.ok(index["2.md"].baseSnapshot, "the given index is not changed");
  assert.equal(trimSnapshots(trimmed, records, 100), trimmed);
});

test("a pool finishes what runs before it reports the first error", async () => {
  const pool = new TaskPool(2);
  const done = [];
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  await pool.add(async () => { await wait(20); done.push("slow"); });
  await assert.rejects(async () => {
    await pool.add(async () => { throw new Error("full"); });
    for (let i = 0; i < 5; i++) await pool.add(async () => { done.push(i); });
    await pool.idle();
  }, /full/);
  assert.ok(done.includes("slow"));
  assert.ok(done.length < 6);
});

test("saving in portions gives the same JSON", async () => {
  const value = { "a \"b\".md": { x: 1, y: undefined, z: null }, "ї.md": { t: "\u2028" }, gone: undefined };
  assert.equal(await stringifyEntries(value), JSON.stringify(value));
  assert.equal(await stringifyEntries({}), "{}");
});
