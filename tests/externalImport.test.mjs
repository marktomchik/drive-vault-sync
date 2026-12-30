// Files that other apps put into the vault folder on Google Drive.
import assert from "node:assert/strict";
import test from "node:test";
import { bytes, loadSource, manifestOf, sha } from "./source.mjs";
import { savedState } from "./engineOptions.mjs";

const { GoogleDriveClient, SyncEngine, ...external } = await loadSource({
  drive: ["GoogleDriveClient"],
  sync: ["SyncEngine"],
  externalImport: ["ExternalPathResolver", "alreadyAdopted", "findAllExternalFiles", "findChangedExternalFiles", "importExternalFiles", "planExternalImport"]
});
const { ExternalPathResolver, alreadyAdopted, findAllExternalFiles, findChangedExternalFiles, importExternalFiles, planExternalImport } = external;

/** The real client with only the requests to Google replaced. */
class FakeDrive extends GoogleDriveClient {
  log = { downloads: [], created: [], updated: [], trashed: [] };

  constructor({ changed = [], folder = [], contents = {}, gone = new Set() } = {}) {
    super({}, {});
    Object.assign(this, { changed, folder, contents, gone });
  }
  async listFilesChangedSince() { return this.changed; }
  async listVaultFiles() { return this.folder; }
  async getParentsInfo(id) { return { id, name: "x", parents: [] }; }
  async ensureFolderPath(parts) { return `folder:${parts.join("/")}`; }
  async requestJson(url) {
    const id = decodeURIComponent(url.split("/files/")[1].split("?")[0]);
    return { id, trashed: this.gone.has(id) };
  }
  async downloadFile(id) {
    this.log.downloads.push(id);
    if (!(id in this.contents)) throw new Error("download failed");
    return bytes(this.contents[id]);
  }
  async createFile(name, folder) {
    this.log.created.push(`${folder}/${name}`);
    return { id: `own${this.log.created.length}`, name, headRevisionId: "own-rev" };
  }
  async updateContent(id) {
    this.log.updated.push(id);
    return { id, headRevisionId: "upd-rev" };
  }
  async trashFile(id) { this.log.trashed.push(id); }
}

const resolver = { resolve: async (file) => file.path };
const none = () => false;
const entry = (path, fields) => ({ path, hash: "old", size: 3, deleted: false, updatedAt: 1, ...fields });
const stateOf = (files) => ({ filesFolderId: "files", rootFolderId: "root", manifest: manifestOf(files) });

test("the vault path is built from parent folders; files outside the vault folder have none", async () => {
  const folders = { sub: { name: "1 Щоденник", parents: ["files"] }, out: { name: "Other", parents: ["my-drive"] } };
  const paths = new ExternalPathResolver({ getParentsInfo: async (id) => { if (!folders[id]) throw new Error("404"); return folders[id]; } }, "files", "root");
  assert.equal(await paths.resolve({ name: "a.md", parents: ["sub"] }), "1 Щоденник/a.md");
  assert.equal(await paths.resolve({ name: "a.md", parents: ["files"] }), "a.md");
  assert.equal(await paths.resolve({ name: "a.md", parents: ["root"] }), null);
  assert.equal(await paths.resolve({ name: "a.md", parents: ["out"] }), null);
});

test("plan: dot-folders, oversized, older-than-vault, older-than-deletion and duplicates are skipped", async () => {
  const drive = new FakeDrive({ changed: [
    { id: "a", path: "Reports/data.json", size: "7", modifiedTime: "2026-11-09T10:00:00Z", createdTime: "2026-11-09T10:00:00Z", headRevisionId: "r1" },
    { id: "b", path: ".obsidian/plugins/x/main.js", size: "3", modifiedTime: "2026-11-09T10:00:00Z" },
    { id: "c", path: "big.pdf", size: String(50 * 1048576), modifiedTime: "2026-11-09T10:00:00Z" },
    { id: "d", path: "Notes/old.md", size: "3", modifiedTime: "2026-01-01T00:00:00Z" },
    { id: "e", path: "Notes/gone.md", size: "3", modifiedTime: "2026-11-09T00:00:00Z", createdTime: "2026-01-01T00:00:00Z" },
    { id: "f1", path: "dup.md", size: "1", modifiedTime: "2026-11-01T00:00:00Z" },
    { id: "f2", path: "dup.md", size: "1", modifiedTime: "2026-11-05T00:00:00Z" },
    { id: "g", path: "Notes/edited.md", size: "4", modifiedTime: "2026-11-09T12:00:00Z" }
  ] });
  const manifest = manifestOf({
    "Notes/old.md": entry("Notes/old.md", { driveFileId: "x1", updatedAt: Date.parse("2026-06-01T00:00:00Z") }),
    "Notes/gone.md": entry("Notes/gone.md", { driveFileId: "x2", deleted: true, deletedAt: Date.parse("2026-05-01T00:00:00Z"), updatedAt: 0 }),
    "Notes/edited.md": entry("Notes/edited.md", { driveFileId: "x3", updatedAt: Date.parse("2026-11-01T00:00:00Z") })
  });
  const candidates = await findChangedExternalFiles(drive, resolver, 0, new Set(["x1", "x2", "x3"]), none, none);
  assert.equal(candidates.some((candidate) => candidate.path.startsWith(".obsidian")), false);
  const { plan, skipped } = planExternalImport(manifest, candidates, {}, 20 * 1048576);
  assert.deepEqual(plan.map((item) => `${item.action}:${item.path}`).sort(), ["new:Reports/data.json", "new:dup.md", "update:Notes/edited.md"]);
  assert.equal(plan.find((item) => item.path === "dup.md").file.id, "f2");
  assert.deepEqual(skipped.map((item) => item.reason).sort(), ["older-duplicate", "older-than-deletion", "older-than-vault-copy", "too-large"]);
  assert.equal(drive.log.downloads.length, 0, "planning never downloads");
});

test("import copies into plugin-owned files, leaves originals alone and keeps identical local files", async () => {
  const drive = new FakeDrive({
    changed: [
      { id: "a", path: "Reports/data.json", size: "7", modifiedTime: "2026-11-09T10:00:00Z", headRevisionId: "r1" },
      { id: "s", path: "same.md", size: "2", modifiedTime: "2026-11-09T10:00:00Z", headRevisionId: "r1" },
      { id: "u", path: "Notes/edited.md", size: "3", modifiedTime: "2026-11-09T12:00:00Z", headRevisionId: "r5" }
    ],
    contents: { a: "{\"a\":1}", s: "hi", u: "new" }
  });
  const state = stateOf({ "Notes/edited.md": entry("Notes/edited.md", { driveFileId: "x3" }) });
  const candidates = await findChangedExternalFiles(drive, resolver, 0, new Set(["x3"]), none, none);
  const own = [];
  const result = await importExternalFiles(drive, state, planExternalImport(state.manifest, candidates, {}, 1e9), 1000, {
    local: { "same.md": { hash: await sha("hi") } },
    maxBytes: 1e9,
    saveOwn: async (entries) => { own.push(entries); }
  });
  assert.deepEqual(result.added, ["Reports/data.json"]);
  assert.deepEqual(result.updated, ["Notes/edited.md"]);
  assert.deepEqual([...drive.log.downloads].sort(), ["a", "s", "u"]);
  assert.deepEqual(drive.log.created, ["folder:Reports/data.json"]);
  assert.deepEqual(drive.log.updated, ["x3"], "only the plugin's own copy is updated");
  assert.equal(state.manifest.files["Reports/data.json"].driveFileId, "own1");
  assert.equal(state.manifest.files["Reports/data.json"].hash, await sha("{\"a\":1}"));
  assert.equal(state.manifest.files["same.md"], undefined, "identical local file: the engine uploads it itself");
  assert.equal(own.length, 1);
  assert.deepEqual(drive.log.trashed, [], "the import itself never trashes anything");
  // Unchanged originals and own copies are not candidates again.
  const skip = alreadyAdopted({ ...result.adopted, ...own[0] });
  assert.equal(skip({ id: "a", headRevisionId: "r1" }), true);
  assert.equal(skip({ id: "s", headRevisionId: "r1" }), true);
  assert.equal(skip({ id: "a", headRevisionId: "r2" }), false);
  assert.equal(skip({ id: "own1", headRevisionId: "zzz" }), true);
});

test("a trashed vault copy is not updated in the trash (a new one is created); a live one is updated in place", async () => {
  for (const [gone, created, updated] of [[["own"], ["folder:People/Olena.md"], []], [[], [], ["own"]]]) {
    const drive = new FakeDrive({ contents: { u: "new text" }, gone: new Set(gone) });
    const state = stateOf({ "People/Olena.md": entry("People/Olena.md", { driveFileId: "own" }) });
    const candidates = [{ file: { id: "u", size: "8", modifiedTime: "2026-11-23T11:37:00Z", headRevisionId: "r1" }, path: "People/Olena.md" }];
    const result = await importExternalFiles(drive, state, planExternalImport(state.manifest, candidates, {}, 1e9), 1000, { maxBytes: 1e9 });
    assert.deepEqual(drive.log.created, created);
    assert.deepEqual(drive.log.updated, updated);
    assert.deepEqual(result.trash, ["u"]);
  }
});

test("an original identical to the vault copy is only marked for tidy-up", async () => {
  const drive = new FakeDrive({ contents: { d: "same" } });
  const state = stateOf({ "a.md": entry("a.md", { driveFileId: "own", hash: await sha("same") }) });
  const candidates = [{ file: { id: "d", size: "4", modifiedTime: "2026-11-23T11:37:00Z" }, path: "a.md" }];
  const result = await importExternalFiles(drive, state, planExternalImport(state.manifest, candidates, {}, 1e9), 1000, { maxBytes: 1e9 });
  assert.deepEqual(result.trash, ["d"]);
  assert.deepEqual(drive.log.created, []);
});

test("the full check skips known, adopted, Google-native, dot and ignored files", async () => {
  const file = (id, path, mimeType = "text/markdown") => ({ id, path, mimeType });
  const drive = new FakeDrive({ folder: [
    file("known", "a.md"), file("seen", "b.md"), file("doc", "c", "application/vnd.google-apps.document"),
    file("dot", ".obsidian/x.json"), file("ign", "skip/me.md"), file("own", "d.md"), file("new", "1 Щоденник/note.md")
  ] });
  const found = await findAllExternalFiles(drive, "files", new Set(["known"]), new Set(["seen"]), (path) => path.startsWith("skip/"), (item) => item.id === "own");
  assert.deepEqual(found.map((candidate) => candidate.file.id), ["new"]);
});

// The same through the sync engine -------------------------------------------------------------

function createEngine(drive, options = {}, settings = {}) {
  const calls = { blind: 0, held: [], fullAt: [], logs: [] };
  const saved = { lastExternalScanAt: Date.now(), lastExternalFullScanAt: Date.now() };
  const engine = new SyncEngine({
    drive,
    ...savedState(saved, { externalImportMode: "on", externalMaxFileSizeMB: 1000, externalTrashOriginals: true, externalDedupe: true, ...settings },
      ({ lastExternalFullScanAt }) => { if (lastExternalFullScanAt) calls.fullAt.push(lastExternalFullScanAt); }),
    appendLog: async (event) => { calls.logs.push(event); },
    canSeeExternalFiles: () => true,
    isIgnoredPath: none,
    onExternalBlind: () => { calls.blind += 1; },
    onExternalHeld: (count) => { calls.held.push(count); },
    ...options
  });
  return { engine, calls, saved };
}
const missed = () => new FakeDrive({
  folder: [{ id: "other-app", path: "1 Щоденник/note.md", mimeType: "text/markdown", size: "5", modifiedTime: "2026-11-23T11:37:00Z", headRevisionId: "r1" }],
  contents: { "other-app": "hello" }
});

test("a manual sync imports a file the quick check missed and tidies up only after the index is saved", async () => {
  const drive = missed();
  const state = stateOf();
  const { engine, calls } = createEngine(drive);
  assert.ok(await engine.importExternalFiles(state, {}, true) > 0);
  assert.ok(state.manifest.files["1 Щоденник/note.md"]);
  assert.deepEqual(drive.log.created, ["folder:1 Щоденник/note.md"]);
  assert.deepEqual(drive.log.trashed, [], "nothing is trashed before the index is saved");
  await engine.finishExternalImport();
  assert.deepEqual(drive.log.trashed, ["other-app"]);
  assert.equal(calls.fullAt.length, 1);
});

test("an automatic sync runs only the quick check", async () => {
  const drive = missed();
  const { engine, calls } = createEngine(drive);
  await engine.importExternalFiles(stateOf(), {}, false);
  await engine.finishExternalImport();
  assert.deepEqual(drive.log.created, []);
  assert.equal(calls.fullAt.length, 0);
});

test("the whole folder is checked again when the chosen hours have passed", async () => {
  for (const [hoursAgo, created] of [[5, 0], [7, 1]]) {
    const drive = missed();
    const { engine, saved } = createEngine(drive, {}, { externalFullScanHours: 6 });
    saved.lastExternalFullScanAt = Date.now() - hoursAgo * 3_600_000;
    await engine.importExternalFiles(stateOf(), {}, false);
    assert.equal(drive.log.created.length, created, `${hoursAgo} hours`);
  }
});

test("tidy-up can be turned off", async () => {
  const drive = missed();
  const { engine } = createEngine(drive, {}, { externalTrashOriginals: false });
  await engine.importExternalFiles(stateOf(), {}, true);
  await engine.finishExternalImport();
  assert.equal(drive.log.created.length, 1);
  assert.deepEqual(drive.log.trashed, []);
});

test("a failed download is retried: no scan time is recorded and nothing is trashed", async () => {
  const drive = missed();
  drive.contents = {};
  const { engine, calls } = createEngine(drive);
  assert.equal(await engine.importExternalFiles(stateOf(), {}, true), undefined);
  await engine.finishExternalImport();
  assert.deepEqual(drive.log.trashed, []);
  assert.equal(calls.fullAt.length, 0);
});

test("limited sign-in with import on tells the user; import off stays silent", async () => {
  const limited = createEngine(new FakeDrive(), { canSeeExternalFiles: () => false });
  await limited.engine.importExternalFiles(stateOf(), {}, true);
  assert.equal(limited.calls.blind, 1);
  const off = createEngine(new FakeDrive(), { canSeeExternalFiles: () => false }, { externalImportMode: "off" });
  await off.engine.importExternalFiles(stateOf(), {}, true);
  assert.equal(off.calls.blind, 0);
});

test("more than 50 files wait for the user's approval", async () => {
  const folder = Array.from({ length: 51 }, (_, i) => ({ id: `f${i}`, path: `${i}.md`, mimeType: "text/markdown", size: "1", modifiedTime: "2026-11-23T11:37:00Z" }));
  const drive = new FakeDrive({ folder, contents: Object.fromEntries(folder.map((file) => [file.id, "x"])) });
  let approved = false;
  const { engine, calls } = createEngine(drive, { consumeExternalLargeImportApproval: () => approved });
  assert.equal(await engine.importExternalFiles(stateOf(), {}, true), undefined);
  assert.deepEqual(calls.held, [51]);
  assert.deepEqual(drive.log.downloads, []);
  approved = true;
  assert.ok(await engine.importExternalFiles(stateOf(), {}, true) > 0);
  assert.equal(drive.log.created.length, 51);
});
