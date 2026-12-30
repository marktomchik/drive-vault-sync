// "Keep only the newest copy of a note": which same-named Drive files may go to the trash.
import assert from "node:assert/strict";
import test from "node:test";
import { savedState } from "./engineOptions.mjs";
import { loadSource } from "./source.mjs";

const { GoogleDriveClient, SyncEngine, pickOlderCopies, trashOlderCopies } = await loadSource({
  drive: ["GoogleDriveClient"],
  sync: ["SyncEngine"],
  externalImport: ["pickOlderCopies", "trashOlderCopies"]
});
const min = 60e3;
const day = 864e5;
const now = Date.parse("2026-11-27T12:00:00Z");
const iso = (time) => new Date(time).toISOString();
const note = "1 Щоденник/VITA NOVA.md";
const manifest = (fields = {}) => ({ files: { [note]: { path: note, driveFileId: "keep", updatedAt: now - 10 * min, mtime: now - 11 * min, deleted: false, ...fields } } });
const copy = (id, age, path = note, mimeType = undefined) => ({ id, path, mimeType, modifiedTime: iso(now - age) });
const picked = (index, files, skip) => pickOlderCopies(index, files, now, skip).map((item) => item.id).sort();

test("older same-named copies are picked, the index copy stays", () => {
  const files = [copy("keep", 10 * min), copy("old-app", 3 * day), copy("old-own", 2 * day), copy("other", 5 * day, "1 Щоденник/інша.md")];
  assert.deepEqual(picked(manifest(), files), ["old-app", "old-own"]);
});

test("a copy newer than the vault version is not touched (the import takes it first)", () => {
  assert.deepEqual(picked(manifest(), [copy("keep", 10 * min), copy("newer", 5 * min)]), []);
});

test("very fresh copies, deleted notes, unknown paths and missing index copies are left alone", () => {
  assert.deepEqual(picked(manifest({ updatedAt: now }), [copy("keep", 0), copy("fresh", 30e3)]), []);
  const two = [copy("keep", day), copy("old", 2 * day)];
  assert.deepEqual(picked(manifest({ deleted: true }), two), []);
  assert.deepEqual(picked({ files: {} }, two), []);
  assert.deepEqual(picked(manifest({ driveFileId: "gone" }), two), []);
});

test("folders, Google Docs and already-trashed ids are skipped", () => {
  const files = [
    copy("keep", 10 * min),
    copy("doc", day, note, "application/vnd.google-apps.document"),
    copy("dir", day, note, "application/vnd.google-apps.folder"),
    copy("done", day),
    copy("old", day)
  ];
  assert.deepEqual(picked(manifest(), files, new Set(["done"])), ["old"]);
});

/** The real client with only the requests to Google replaced. */
class FakeDrive extends GoogleDriveClient {
  trashed = [];
  constructor(files) {
    super({}, {});
    this.files = files;
  }
  async listVaultFiles() { return this.files.map((file) => ({ ...file, name: file.path.split("/").pop() })); }
  async ensureFolderPath(parts) { return `folder:${parts.join("/")}`; }
  async requestJson(url) {
    const folder = /'folder:([^']*)' in parents/.exec(new URL(url).searchParams.get("q"))[1];
    return { files: this.files.filter((file) => file.path.split("/").slice(0, -1).join("/") === folder).map((file) => ({ ...file, name: file.path.split("/").pop() })) };
  }
  async trashFile(id) { this.trashed.push(id); }
}

test("per-note mode trashes only older copies of that note; whole-folder mode cleans every note", async () => {
  const other = "1 Щоденник/x.md";
  const files = [copy("keep", 10 * min), copy("old", day), copy("x-keep", day, other), copy("x-old", 2 * day, other)];
  const index = manifest();
  index.files[other] = { path: other, driveFileId: "x-keep", updatedAt: now - day, deleted: false };
  const state = { filesFolderId: "root", manifest: index };
  const one = new FakeDrive(files);
  assert.equal((await trashOlderCopies(one, state, [note], new Set(), now)).trashed, 1);
  assert.deepEqual(one.trashed, ["old"]);
  const all = new FakeDrive(files);
  const result = await trashOlderCopies(all, state, null, new Set(), now);
  assert.deepEqual(all.trashed.sort(), ["old", "x-old"]);
  assert.deepEqual(result.paths.sort(), [note, other].sort());
});

test("the engine trashes originals and older copies once, and only while the setting is on", async () => {
  const at = Date.now();
  const files = [["keep", 1], ["old", 2], ["orig", 3]].map(([id, days]) => ({ id, path: note, modifiedTime: iso(at - days * day) }));
  const state = { filesFolderId: "root", manifest: { files: { [note]: { path: note, driveFileId: "keep", updatedAt: at - day, deleted: false } } } };
  const run = async (enabled) => {
    const drive = new FakeDrive(files);
    const logs = [];
    const engine = new SyncEngine({ drive, ...savedState({}, { externalDedupe: enabled }), appendLog: async (event, details) => { logs.push([event, details]); } });
    engine.pendingTrash = enabled ? ["orig"] : [];
    engine.pendingDedupe = { state, paths: [note] };
    await engine.finishExternalImport();
    await engine.finishExternalImport();
    return { trashed: drive.trashed.sort(), logs };
  };
  const on = await run(true);
  assert.deepEqual(on.trashed, ["old", "orig"]);
  assert.ok(on.logs.some(([event, details]) => event === "sync-engine-older-copies-trashed" && details.trashed === 1));
  assert.deepEqual((await run(false)).trashed, []);
});
