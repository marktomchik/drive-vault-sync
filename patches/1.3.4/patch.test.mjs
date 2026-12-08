// Tests for the 1.3.4 bundle (1.3.2 + "never overwrite a note while it is being typed in").
// Run: BUNDLE=out.js node --test patch.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";

const code = readFileSync(process.env.BUNDLE, "utf8");
class Base { constructor(app) { this.app = app; } }
class TAbstractFile { constructor(path) { this.path = path; this.name = path.split("/").pop(); } }
class TFile extends TAbstractFile {}
class TFolder extends TAbstractFile {}
/** Stand-in for an open note: `text` is what the editor shows (saved or not). */
class MarkdownView { constructor(file, text) { this.file = file; this.text = text; } getViewData() { return this.text; } }
const obsidian = {
  Plugin: Base, Modal: Base, PluginSettingTab: Base, ItemView: Base, Component: Base,
  Setting: class { constructor() {} setName() { return this; } setDesc() { return this; } setHeading() { return this; } addButton() { return this; } addText() { return this; } addToggle() { return this; } addDropdown() { return this; } addTextArea() { return this; } },
  Notice: class { constructor() {} hide() {} },
  TAbstractFile, TFile, TFolder, MarkdownView, normalizePath: (p) => p,
  Platform: { isMobile: false, isDesktop: true }, requestUrl: async () => { throw new Error("no network"); }
};
const ctx = { require: (m) => { if (m === "obsidian") return obsidian; throw new Error("unexpected require " + m); }, module: { exports: {} }, exports: {}, console, TextEncoder, TextDecoder, crypto: globalThis.crypto, setTimeout, clearTimeout, window: globalThis, URL, URLSearchParams, Buffer, btoa, atob };
vm.createContext(ctx);
vm.runInContext(code + "\n;globalThis.__t = { SyncEngine: bt, GoogleDriveProvider: yt, LocalVaultScanner: vt, OfflineSyncQueue: mt, K };", ctx);
const { SyncEngine, GoogleDriveProvider, LocalVaultScanner, OfflineSyncQueue, K } = ctx.__t;

function createVault(initial = {}) {
  const files = new Map();
  let clock = 1000;
  const put = (filePath, content) => {
    const file = files.get(filePath)?.file ?? new TFile(filePath);
    file.stat = { mtime: ++clock, size: Buffer.byteLength(content) };
    files.set(filePath, { file, content });
  };
  for (const [filePath, content] of Object.entries(initial)) put(filePath, content);
  const vault = {
    files, put,
    getFiles: () => [...files.values()].map((entry) => entry.file),
    getAbstractFileByPath: (filePath) => files.get(filePath)?.file ?? null,
    read: async (file) => files.get(file.path).content,
    readBinary: async (file) => new TextEncoder().encode(files.get(file.path).content).buffer,
    create: async (filePath, content) => put(filePath, content),
    createBinary: async (filePath, content) => put(filePath, new TextDecoder().decode(content)),
    modify: async (file, content) => put(file.path, content),
    modifyBinary: async (file, content) => put(file.path, new TextDecoder().decode(content)),
    process: async (file, fn) => put(file.path, fn(files.get(file.path).content)),
    createFolder: async () => undefined,
    adapter: {
      exists: async () => false, mkdir: async () => undefined,
      write: async (filePath, content) => put(filePath, content),
      writeBinary: async (filePath, content) => put(filePath, new TextDecoder().decode(content))
    }
  };
  const openViews = [];
  const app = {
    vault, openViews,
    fileManager: { trashFile: async (file) => { files.delete(file.path); } },
    workspace: { getLeavesOfType: (type) => (type === "markdown" ? openViews.map((view) => ({ view })) : []) }
  };
  return { vault, app };
}

function createDrive() {
  const blobs = new Map();
  let nextId = 1;
  const state = { rootFolderId: "root", filesFolderId: "files", manifest: { version: 1, vaultId: "vault", updatedAt: 0, files: {} } };
  const drive = {
    blobs, state,
    async loadRemoteState() { return { ...state, manifest: JSON.parse(JSON.stringify(state.manifest)) }; },
    async saveManifest(remoteState) { state.manifest = JSON.parse(JSON.stringify(remoteState.manifest)); },
    async uploadVaultFile(filePath, content, _mime, _folder, existingId) {
      const id = existingId ?? `f${nextId++}`;
      blobs.set(id, typeof content === "string" ? content : new TextDecoder().decode(content));
      return { id, headRevisionId: `r${nextId}` };
    },
    async downloadFile(id) { return new TextEncoder().encode(blobs.get(id)).buffer; },
    async trashFile(id) { blobs.delete(id); },
    async createBackup() { return {}; }
  };
  return drive;
}

async function sha(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function createEngine({ app, drive, policy = "keep-both" }) {
  const pluginData = { index: {}, localManifest: undefined, offlineQueue: [], failures: [] };
  const provider = new GoogleDriveProvider(drive, () => "Folder", () => "vault", () => "device-a", () => "Laptop");
  const scanner = new LocalVaultScanner(app.vault, () => ".sync/");
  const offlineQueue = new OfflineSyncQueue(() => pluginData.offlineQueue, async (items) => { pluginData.offlineQueue = items; }, () => "device-a");
  const engine = new SyncEngine({
    app, scanner, drive, provider, offlineQueue,
    getRemoteFolderName: () => "Folder", getVaultId: () => "vault",
    getIndex: () => pluginData.index, setIndex: async (index) => { pluginData.index = index; },
    getLocalManifest: () => pluginData.localManifest, setLocalManifest: async (m) => { pluginData.localManifest = m; },
    getOfflineQueueItems: () => pluginData.offlineQueue,
    getMaxDeletionPercent: () => 100, getConflictPolicy: () => policy,
    getDeviceId: () => "device-a", getDeviceName: () => "Laptop",
    getAppliedCommandIds: () => [], setAppliedCommandIds: async () => undefined,
    getBackupEnabled: () => false, getBackupMode: () => "safety-only", getBackupIntervalMinutes: () => 30, getMaxBackups: () => 10,
    getExternalImportMode: () => "off", getExternalDedupe: () => false,
    appendLog: async () => undefined,
    persistFailures: async (failures) => { pluginData.failures = failures; }
  });
  return { engine, pluginData };
}

async function changeInCloud(drive, filePath, text) {
  const entry = drive.state.manifest.files[filePath];
  drive.blobs.set(entry.driveFileId, text);
  entry.hash = await sha(text);
  entry.size = Buffer.byteLength(text);
  entry.deviceId = "device-b";
}

test("1.3.2 features are still in the bundle (browser sign-in, full access, import, dedupe)", () => {
  for (const marker of ["desktopClientId", "Sign in with full access", "externalImportMode", "dvsDedupe", "dvsRecentFirst"]) {
    assert.ok(code.includes(marker), `missing ${marker}`);
  }
  assert.equal(K.externalDedupe, true);
});

test("a normal sync still uploads and downloads", async () => {
  const { app, vault } = createVault({ "Local.md": "from laptop" });
  const drive = createDrive();
  drive.blobs.set("cloud1", "from phone");
  drive.state.manifest.files["Phone.md"] = { path: "Phone.md", driveFileId: "cloud1", hash: await sha("from phone"), size: 10, deleted: false, updatedAt: 1, deviceId: "device-b" };
  const { engine } = createEngine({ app, drive });
  const summary = await engine.syncNow(false);
  assert.equal(summary.uploads, 1);
  assert.equal(summary.downloads, 1);
  assert.equal(summary.errors, 0);
  assert.equal(summary.deferred, 0);
  assert.equal(vault.files.get("Phone.md").content, "from phone");
});

test("text typed between the scan and the upload is uploaded with its own hash", async () => {
  const { app, vault } = createVault({ "Note.md": "first words" });
  const drive = createDrive();
  const { engine, pluginData } = createEngine({ app, drive });
  const provider = engine.options.provider;
  const listChanges = provider.listChanges.bind(provider);
  provider.listChanges = async () => { vault.put("Note.md", "first words and more typing"); return listChanges(); };
  await engine.syncNow(false);
  const remote = drive.state.manifest.files["Note.md"];
  assert.equal(drive.blobs.get(remote.driveFileId), "first words and more typing");
  assert.equal(remote.hash, await sha("first words and more typing"));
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
  file.stat = { ...file.stat, mtime: Date.now() };
  app.openViews.push(new MarkdownView(file, "Morning\n\nEvening\n"));

  const held = await engine.syncNow(false);
  assert.equal(held.deferred, 1);
  assert.equal(held.errors, 0);
  assert.equal(vault.files.get("Diary.md").content, "Morning\n\nEvening\n");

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
  app.openViews.push(new MarkdownView(vault.files.get("Note.md").file, "saved text plus unsaved typing"));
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
    vault.put("Note.md", "line one\ntyped meanwhile\n");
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
  const entry = drive.state.manifest.files["Gone.md"];
  entry.deleted = true; entry.deviceId = "device-b"; entry.deletedAt = Date.now();
  const file = vault.files.get("Gone.md").file;
  file.stat = { ...file.stat, mtime: Date.now() };
  app.openViews.push(new MarkdownView(file, "text"));
  const summary = await engine.syncNow(false);
  assert.equal(summary.deferred, 1);
  assert.ok(vault.files.has("Gone.md"), "the open note stays");
  app.openViews.length = 0;
  file.stat = { ...file.stat, mtime: Date.now() - 60000 };
  const later = await engine.syncNow(false);
  assert.equal(later.localDeletes, 1);
  assert.ok(!vault.files.has("Gone.md"));
});

test("works when the workspace or MarkdownView is unavailable (older callers)", async () => {
  const { app, vault } = createVault({ "Note.md": "a" });
  delete app.workspace;
  const drive = createDrive();
  const { engine } = createEngine({ app, drive });
  await engine.syncNow(false);
  await changeInCloud(drive, "Note.md", "a\nb");
  const summary = await engine.syncNow(false);
  assert.equal(summary.downloads, 1);
  assert.equal(vault.files.get("Note.md").content, "a\nb");
});
