import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { build } from "esbuild";

const outfile = path.join(tmpdir(), `dvs-test-sync-${Date.now()}.mjs`);
const shimPath = path.resolve("tests/obsidian-shim.mjs");
await build({
  stdin: {
    contents: `
      export { SyncEngine } from "./src/sync";
      export { GoogleDriveProvider } from "./src/provider";
      export { LocalVaultScanner } from "./src/scanner";
      export { OfflineSyncQueue } from "./src/offlineQueue";
    `,
    resolveDir: process.cwd(),
    loader: "ts"
  },
  outfile,
  bundle: true,
  platform: "node",
  format: "esm",
  plugins: [{
    name: "obsidian-shim",
    setup(pluginBuild) {
      // External, so the test and the bundle share one copy (instanceof TFile must work across both).
      pluginBuild.onResolve({ filter: /^obsidian$/ }, () => ({ path: pathToFileURL(shimPath).href, external: true }));
      pluginBuild.onResolve({ filter: /^qrcode$/ }, () => ({ path: "qrcode", namespace: "stub" }));
      pluginBuild.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: "export async function toDataURL() { return ''; }", loader: "js" }));
    }
  }]
});
globalThis.window = globalThis;
const shim = await import(pathToFileURL(shimPath).href);
const { SyncEngine, GoogleDriveProvider, LocalVaultScanner, OfflineSyncQueue } = await import(`${pathToFileURL(outfile).href}?${Date.now()}`);

/** Minimal in-memory vault with the parts of the Obsidian API the engine uses. */
function createVault(initial = {}) {
  const files = new Map();
  let clock = 1000;
  const put = (filePath, content) => {
    const file = files.get(filePath)?.file ?? new shim.TFile(filePath);
    file.stat = { mtime: ++clock, size: Buffer.byteLength(content) };
    files.set(filePath, { file, content });
  };
  for (const [filePath, content] of Object.entries(initial)) put(filePath, content);
  const vault = {
    files,
    put,
    getFiles: () => [...files.values()].map((entry) => entry.file),
    getAbstractFileByPath: (filePath) => files.get(filePath)?.file ?? null,
    read: async (file) => files.get(file.path).content,
    readBinary: async (file) => new TextEncoder().encode(files.get(file.path).content).buffer,
    create: async (filePath, content) => put(filePath, content),
    createBinary: async (filePath, content) => put(filePath, new TextDecoder().decode(content)),
    modify: async (file, content) => put(file.path, content),
    modifyBinary: async (file, content) => put(file.path, new TextDecoder().decode(content)),
    createFolder: async () => undefined,
    adapter: {
      exists: async () => false,
      mkdir: async () => undefined,
      write: async (filePath, content) => put(filePath, content),
      writeBinary: async (filePath, content) => put(filePath, new TextDecoder().decode(content))
    }
  };
  const openViews = [];
  const app = {
    vault,
    openViews,
    fileManager: { trashFile: async (file) => { files.delete(file.path); } },
    workspace: { getLeavesOfType: (type) => (type === "markdown" ? openViews.map((view) => ({ view })) : []) }
  };
  return { vault, app };
}

/** In-memory stand-in for the Google Drive client. */
function createDrive({ failUploadFor = new Set() } = {}) {
  const blobs = new Map();
  let nextId = 1;
  const state = {
    rootFolderId: "root",
    filesFolderId: "files",
    manifest: { version: 1, vaultId: "vault", updatedAt: 0, files: {} }
  };
  const drive = {
    blobs,
    state,
    saved: 0,
    async loadRemoteState() {
      return { ...state, manifest: JSON.parse(JSON.stringify(state.manifest)) };
    },
    async saveManifest(remoteState) {
      drive.saved += 1;
      state.manifest = JSON.parse(JSON.stringify(remoteState.manifest));
    },
    async uploadVaultFile(filePath, content, _mime, _folder, existingId) {
      if (failUploadFor.has(filePath)) throw new Error(`Upload rejected for ${filePath}`);
      const id = existingId ?? `f${nextId++}`;
      blobs.set(id, typeof content === "string" ? content : new TextDecoder().decode(content));
      return { id, headRevisionId: `r${nextId}` };
    },
    async downloadFile(id) {
      return new TextEncoder().encode(blobs.get(id)).buffer;
    },
    async trashFile(id) {
      blobs.delete(id);
    },
    async createBackup() {
      return {};
    }
  };
  return drive;
}

async function sha(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function createEngine({ app, drive }) {
  const pluginData = { index: {}, localManifest: undefined, offlineQueue: [], failures: [] };
  const progressStates = [];
  const provider = new GoogleDriveProvider(drive, () => "Folder", () => "vault", () => "device-a", () => "Laptop");
  const scanner = new LocalVaultScanner(app.vault, () => ".sync/");
  const offlineQueue = new OfflineSyncQueue(() => pluginData.offlineQueue, async (items) => { pluginData.offlineQueue = items; }, () => "device-a");
  const engine = new SyncEngine({
    app,
    scanner,
    drive,
    provider,
    offlineQueue,
    getRemoteFolderName: () => "Folder",
    getVaultId: () => "vault",
    getIndex: () => pluginData.index,
    setIndex: async (index) => { pluginData.index = index; },
    getLocalManifest: () => pluginData.localManifest,
    setLocalManifest: async (manifest) => { pluginData.localManifest = manifest; },
    getOfflineQueueItems: () => pluginData.offlineQueue,
    getMaxDeletionPercent: () => 100,
    getConflictPolicy: () => "keep-both",
    getDeviceId: () => "device-a",
    getDeviceName: () => "Laptop",
    getAppliedCommandIds: () => [],
    setAppliedCommandIds: async () => undefined,
    getBackupEnabled: () => false,
    getBackupMode: () => "safety-only",
    getBackupIntervalMinutes: () => 30,
    getMaxBackups: () => 10,
    appendLog: async () => undefined,
    persistFailures: async (failures) => { pluginData.failures = failures; },
    onProgress: (state) => progressStates.push({ stage: state.stage, active: state.active, total: state.total })
  });
  return { engine, pluginData, progressStates };
}

test("uploads new local notes and downloads new cloud notes, reporting every stage", async () => {
  const { app, vault } = createVault({ "Local.md": "from laptop" });
  const drive = createDrive();
  drive.blobs.set("cloud1", "from phone");
  drive.state.manifest.files["Phone.md"] = {
    path: "Phone.md", driveFileId: "cloud1", hash: await sha("from phone"), size: 10, deleted: false, updatedAt: 1, deviceId: "device-b"
  };
  const { engine, progressStates } = createEngine({ app, drive });

  const summary = await engine.syncNow(false);

  assert.equal(summary.uploads, 1);
  assert.equal(summary.downloads, 1);
  assert.equal(summary.errors, 0);
  assert.equal(vault.files.get("Phone.md").content, "from phone");
  assert.ok(drive.state.manifest.files["Local.md"]);
  const stages = new Set(progressStates.map((state) => state.stage));
  for (const stage of ["remote", "scanning", "planning", "transferring", "saving"]) assert.ok(stages.has(stage), `missing stage ${stage}`);
  const final = engine.getProgress();
  assert.equal(final.active, false);
  assert.equal(final.counts.upload, 1);
  assert.equal(final.counts.download, 1);
  assert.ok(engine.consumeLocalWrites().has("Phone.md"), "downloads are reported as own writes");
});

test("a second sync without changes transfers nothing", async () => {
  const { app } = createVault({ "Note.md": "hello" });
  const drive = createDrive();
  const { engine } = createEngine({ app, drive });
  await engine.syncNow(false);
  const second = await engine.syncNow(false);
  assert.equal(second.uploads + second.downloads + second.localDeletes + second.remoteDeletes, 0);
});

test("deleting a note locally marks it deleted in the cloud", async () => {
  const { app, vault } = createVault({ "Keep.md": "keep", "Gone.md": "bye" });
  const drive = createDrive();
  const { engine } = createEngine({ app, drive });
  await engine.syncNow(false);
  vault.files.delete("Gone.md");
  const summary = await engine.syncNow(false);
  assert.equal(summary.remoteDeletes, 1);
  assert.equal(drive.state.manifest.files["Gone.md"].deleted, true);
  assert.equal(engine.getProgress().counts["delete-remote"], 1);
});

test("one failing file does not stop the rest of the sync", async () => {
  const { app } = createVault({ "Good.md": "ok", "Bad.md": "broken" });
  const drive = createDrive({ failUploadFor: new Set(["Bad.md"]) });
  const { engine, pluginData } = createEngine({ app, drive });
  const summary = await engine.syncNow(false);
  assert.equal(summary.uploads, 1);
  assert.equal(summary.errors, 1);
  assert.ok(drive.state.manifest.files["Good.md"]);
  assert.equal(pluginData.failures.length, 1);
  assert.equal(pluginData.failures[0].path, "Bad.md");
  const failedRow = engine.getProgress().items.find((item) => item.path === "Bad.md");
  assert.equal(failedRow.status, "error");
  assert.match(failedRow.detail, /Upload rejected/);
});

test("edits on two devices in different paragraphs are merged automatically", async () => {
  const { app, vault } = createVault({ "Daily.md": "Intro\n\nTasks\n" });
  const drive = createDrive();
  const { engine } = createEngine({ app, drive });
  await engine.syncNow(false);

  vault.put("Daily.md", "Intro\nLocal line\n\nTasks\n");
  const remoteText = "Intro\n\nTasks\nRemote line\n";
  const remoteEntry = drive.state.manifest.files["Daily.md"];
  drive.blobs.set(remoteEntry.driveFileId, remoteText);
  remoteEntry.hash = await sha(remoteText);
  remoteEntry.deviceId = "device-b";

  const summary = await engine.syncNow(false);
  assert.equal(summary.conflicts, 0);
  const merged = vault.files.get("Daily.md").content;
  assert.match(merged, /Local line/);
  assert.match(merged, /Remote line/);
  assert.equal(engine.getProgress().counts.merge, 1);
});

test("the scanner reads no more files at once than its concurrency allows", async () => {
  const { app } = createVault(Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`note-${i}.png`, "x"])));
  let reading = 0;
  let peak = 0;
  const readBinary = app.vault.readBinary;
  app.vault.readBinary = async (file) => {
    peak = Math.max(peak, ++reading);
    await new Promise((resolve) => setTimeout(resolve, 1));
    reading -= 1;
    return readBinary(file);
  };
  await new LocalVaultScanner(app.vault, () => "", 2).scan();
  assert.equal(peak, 2);
});

test("stale entries for files gone everywhere are pruned and not counted as work", async () => {
  const { app } = createVault({ "Note.md": "hello" });
  const drive = createDrive();
  const { engine, pluginData } = createEngine({ app, drive });
  await engine.syncNow(false);
  pluginData.index["Ghost.md"] = { path: "Ghost.md", lastSyncedHash: "abc", deleted: true };
  pluginData.localManifest.records["Ghost.md"] = { path: "Ghost.md", lastKnownLocalHash: null, lastKnownRemoteHash: null, deleted: true };
  const summary = await engine.syncNow(false);
  assert.equal(summary.uploads + summary.downloads + summary.localDeletes + summary.remoteDeletes, 0);
  assert.equal(engine.getProgress().total, 0, "nothing should be counted as pending work");
  assert.equal(pluginData.index["Ghost.md"], undefined);
  assert.equal(pluginData.localManifest.records["Ghost.md"], undefined);
});

test("an in-sync file wrongly flagged as deleted gets the flag cleared", async () => {
  const { app } = createVault({ "Note.md": "hello" });
  const drive = createDrive();
  const { engine, pluginData } = createEngine({ app, drive });
  await engine.syncNow(false);
  pluginData.index["Note.md"] = { ...pluginData.index["Note.md"], deleted: true };
  pluginData.localManifest.records["Note.md"] = { ...pluginData.localManifest.records["Note.md"], lastKnownLocalHash: null, lastKnownRemoteHash: null, deleted: true };
  const summary = await engine.syncNow(false);
  assert.equal(summary.uploads + summary.downloads + summary.localDeletes + summary.remoteDeletes, 0);
  assert.equal(pluginData.index["Note.md"].deleted, false);
  assert.equal(pluginData.localManifest.records["Note.md"].deleted, false);
});

test("files that reappear locally after a cloud deletion are re-uploaded and counted up front", async () => {
  const { app, vault } = createVault({ "A.md": "a", "B.md": "b", "C.md": "c" });
  const drive = createDrive();
  const { engine, progressStates } = createEngine({ app, drive });
  await engine.syncNow(false);
  for (const name of ["A.md", "B.md", "C.md"]) vault.files.delete(name);
  await engine.syncNow(false);
  assert.equal(drive.state.manifest.files["A.md"].deleted, true);
  for (const name of ["A.md", "B.md", "C.md"]) vault.put(name, name[0].toLowerCase());
  progressStates.length = 0;
  const summary = await engine.syncNow(false);
  assert.equal(summary.uploads, 3);
  assert.equal(summary.localDeletes, 0);
  assert.ok(vault.files.has("A.md"), "the local file must survive");
  assert.equal(drive.state.manifest.files["A.md"].deleted, false);
  const firstTransfer = progressStates.find((state) => state.stage === "transferring");
  assert.equal(firstTransfer.total, 3, "the total is known before the first upload");
});

/** Simulates another device having changed a synced note in the cloud. */
async function changeInCloud(drive, filePath, text) {
  const entry = drive.state.manifest.files[filePath];
  drive.blobs.set(entry.driveFileId, text);
  entry.hash = await sha(text);
  entry.size = Buffer.byteLength(text);
  entry.deviceId = "device-b";
}

test("text typed between the scan and the upload is uploaded with its own hash", async () => {
  const { app, vault } = createVault({ "Note.md": "first words" });
  const drive = createDrive();
  const { engine, pluginData } = createEngine({ app, drive });
  const provider = engine.options.provider;
  const listChanges = provider.listChanges.bind(provider);
  // The user keeps typing right after the scan.
  provider.listChanges = async () => {
    vault.put("Note.md", "first words and more typing");
    return listChanges();
  };

  await engine.syncNow(false);

  const remote = drive.state.manifest.files["Note.md"];
  assert.equal(drive.blobs.get(remote.driveFileId), "first words and more typing");
  assert.equal(remote.hash, await sha("first words and more typing"), "cloud hash must match the uploaded text");
  assert.equal(pluginData.index["Note.md"].lastSyncedHash, remote.hash);
  provider.listChanges = listChanges;
  const second = await engine.syncNow(false);
  assert.equal(second.uploads + second.downloads + second.conflicts, 0, "nothing left to do afterwards");
});

test("cloud changes are not written into a note that is open and being typed in", async () => {
  const { app, vault } = createVault({ "Diary.md": "Morning\n\nEvening\n" });
  const drive = createDrive();
  const { engine } = createEngine({ app, drive });
  await engine.syncNow(false);
  await changeInCloud(drive, "Diary.md", "Morning\n\nEvening\nFrom laptop\n");

  const file = vault.files.get("Diary.md").file;
  file.stat = { ...file.stat, mtime: Date.now() }; // just saved by the editor
  app.openViews.push(new shim.MarkdownView(file, "Morning\n\nEvening\n"));

  const held = await engine.syncNow(false);
  assert.equal(held.deferred, 1);
  assert.equal(held.errors, 0);
  assert.equal(vault.files.get("Diary.md").content, "Morning\n\nEvening\n", "the open note is left alone");

  // The user typed more, then paused: the next sync merges both sides.
  vault.put("Diary.md", "Morning\nTyped on phone\n\nEvening\n");
  file.stat = { ...file.stat, mtime: Date.now() - 60000 };
  app.openViews[0].text = "Morning\nTyped on phone\n\nEvening\n";
  const merged = await engine.syncNow(false);
  assert.equal(merged.deferred, 0);
  const text = vault.files.get("Diary.md").content;
  assert.match(text, /Typed on phone/);
  assert.match(text, /From laptop/);
});

test("unsaved editor text blocks the write even when the file looks idle", async () => {
  const { app, vault } = createVault({ "Note.md": "saved text" });
  const drive = createDrive();
  const { engine } = createEngine({ app, drive });
  await engine.syncNow(false);
  await changeInCloud(drive, "Note.md", "saved text\nfrom laptop");
  const file = vault.files.get("Note.md").file;
  app.openViews.push(new shim.MarkdownView(file, "saved text plus unsaved typing"));

  const summary = await engine.syncNow(false);
  assert.equal(summary.deferred, 1);
  assert.equal(vault.files.get("Note.md").content, "saved text");
});

test("a download never replaces text typed while it was in flight", async () => {
  const { app, vault } = createVault({ "Note.md": "line one\n" });
  const drive = createDrive();
  const { engine } = createEngine({ app, drive });
  await engine.syncNow(false);
  await changeInCloud(drive, "Note.md", "line one\nfrom laptop\n");
  const provider = engine.options.provider;
  const download = provider.download.bind(provider);
  provider.download = async (filePath) => {
    const result = await download(filePath);
    vault.put("Note.md", "line one\ntyped meanwhile\n"); // typed during the download
    return result;
  };

  const summary = await engine.syncNow(false);
  assert.equal(summary.deferred, 1);
  assert.equal(vault.files.get("Note.md").content, "line one\ntyped meanwhile\n");
  provider.download = download;

  await engine.syncNow(false);
  assert.match(vault.files.get("Note.md").content, /typed meanwhile/);
  assert.match(vault.files.get("Note.md").content, /from laptop/);
});

test("a note being typed in is not deleted by a deletion from another device", async () => {
  const { app, vault } = createVault({ "Gone.md": "text" });
  const drive = createDrive();
  const { engine } = createEngine({ app, drive });
  await engine.syncNow(false);
  Object.assign(drive.state.manifest.files["Gone.md"], { deleted: true, deviceId: "device-b", deletedAt: Date.now() });
  const file = vault.files.get("Gone.md").file;
  file.stat = { ...file.stat, mtime: Date.now() };
  app.openViews.push(new shim.MarkdownView(file, "text"));
  assert.equal((await engine.syncNow(false)).deferred, 1);
  assert.ok(vault.files.has("Gone.md"), "the open note stays");
  app.openViews.length = 0;
  file.stat = { ...file.stat, mtime: Date.now() - 60000 };
  assert.equal((await engine.syncNow(false)).localDeletes, 1);
});
