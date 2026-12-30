// Several devices syncing through one in-memory Google Drive. The real engine, provider and Drive
// client run unchanged: only HTTP requests, the vault and the dialogs are replaced.
import { createHash } from "node:crypto";
import { loadSource, shim } from "./source.mjs";

export const ui = {};
globalThis.dvsTestUi = ui;
/** Default answers: postpone conflicts, keep everything in a large deletion. */
export function resetUi() {
  Object.assign(ui, { asked: [], conflict: () => "cancel", remoteDelete: () => "cancel", deletions: () => [] });
}
resetUi();
const dialogs = `
  const ui = globalThis.dvsTestUi;
  export const showManualConflictModal = async (_app, details) => { ui.asked.push(["conflict", details.path]); return ui.conflict(details); };
  export const showRemoteDeleteConflictModal = async (_app, path) => { ui.asked.push(["remote-delete", path]); return ui.remoteDelete(path); };
  export class LargeDeletionModal {
    constructor(_app, plan, percent, resolve) { this.open = () => { ui.asked.push(["deletions", plan.length, percent]); resolve(ui.deletions(plan)); }; }
  }
  export function showConflictNotice() {}
`;
/** The classes a device runs on; an earlier release can be loaded from another folder. */
export const loadRelease = (root) => loadSource({
  sync: ["SyncEngine"],
  provider: ["GoogleDriveProvider"],
  scanner: ["LocalVaultScanner"],
  offlineQueue: ["OfflineSyncQueue"],
  drive: ["GoogleDriveClient"],
  queue: ["RequestQueue"]
}, dialogs, root);
const current = await loadRelease();
const { DEFAULT_SETTINGS } = await loadSource({ types: ["DEFAULT_SETTINGS"] });

// Retries wait for real seconds otherwise.
globalThis.window = new Proxy(globalThis, {
  get: (target, key) => {
    if (key === "setTimeout") return (callback, ms) => (ms >= 60000 ? 0 : setTimeout(callback, 0));
    const value = target[key];
    return typeof value === "function" ? value.bind(target) : value;
  }
});

/** Google's clock is always right, also in tests that shift Date.now(). */
const googleNow = Date.now;
export const MANIFEST = ".obsidian-sync-manifest.json";
const encoder = new TextEncoder();
export const toBytes = (content) => (typeof content === "string" ? encoder.encode(content) : new Uint8Array(content).slice());
export const toText = (content) => new TextDecoder().decode(content);
export const hashOf = (content) => createHash("sha256").update(toBytes(content)).digest("hex");

/** The parts of the Drive v3 API the plugin uses, including revisions and checksums. */
export class Cloud {
  files = new Map();
  /** (request) => void | { status, reason } | throws; request = { device, kind, name, method, url } */
  hook = undefined;
  /** Same, but after Google has already done the work: throwing here means "the answer was lost". */
  after = undefined;
  requests = [];
  nextId = 1;
  clock = 0;

  now() {
    this.clock = Math.max(this.clock + 1, googleNow());
    return this.clock;
  }
  add(fields, content) {
    const id = fields.id ?? `id${this.nextId++}`;
    const time = this.now();
    const file = { id, name: "", mimeType: "application/octet-stream", parents: ["root"], owner: "me", trashed: false, createdTime: time, modifiedTime: time, revisions: [], ...fields };
    this.files.set(id, file);
    if (content !== undefined) this.write(file, content);
    return file;
  }
  write(file, content) {
    file.revisions.push({ id: `rev${this.nextId++}`, bytes: toBytes(content) });
    file.modifiedTime = this.now();
  }
  head(file) {
    return file.revisions.at(-1);
  }
  view(file) {
    const head = this.head(file);
    return {
      id: file.id, name: file.name, mimeType: file.mimeType, parents: file.parents, trashed: file.trashed,
      createdTime: new Date(file.createdTime).toISOString(), modifiedTime: new Date(file.modifiedTime).toISOString(),
      ...(head ? { headRevisionId: head.id, size: String(head.bytes.length), sha256Checksum: hashOf(head.bytes), version: head.id } : {})
    };
  }
  list(params) {
    const q = params.get("q") ?? "";
    const pick = (pattern) => pattern.exec(q)?.[1];
    const name = pick(/name = '((?:\\.|[^'])*)'/)?.replace(/\\(.)/g, "$1");
    const parent = pick(/'([^']+)' in parents/);
    const type = pick(/mimeType = '([^']+)'/);
    const notType = pick(/mimeType != '([^']+)'/);
    const since = pick(/modifiedTime > '([^']+)'/);
    const found = [...this.files.values()].filter((file) => (!q.includes("trashed = false") || !file.trashed)
      && (name === undefined || file.name === name)
      && (!parent || file.parents.includes(parent))
      && (!type || file.mimeType === type)
      && (!notType || file.mimeType !== notType)
      && (!q.includes("'me' in owners") || file.owner === "me")
      && (!since || file.modifiedTime > Date.parse(since)));
    const order = params.get("orderBy") ?? "";
    if (order.startsWith("modifiedTime")) found.sort((a, b) => b.modifiedTime - a.modifiedTime);
    if (order.startsWith("createdTime")) found.sort((a, b) => a.createdTime - b.createdTime);
    return found.slice(0, Number(params.get("pageSize") ?? 1000)).map((file) => this.view(file));
  }
  async request(options) {
    const answer = await this.serve(options);
    await this.after?.(this.requests.at(-1));
    return answer;
  }
  async serve({ url, method = "GET", headers = {}, body, throw: shouldThrow }) {
    const reply = (status, json, bytes) => {
      if (status >= 400 && shouldThrow !== false) throw Object.assign(new Error(`Request failed, status ${status}`), { status });
      return { status, headers: {}, json, text: JSON.stringify(json), arrayBuffer: bytes?.slice().buffer };
    };
    const { pathname, searchParams } = new URL(url);
    const upload = pathname.startsWith("/upload/");
    const [id, sub, revision] = (pathname.split("/files/")[1] ?? "").split("/").map(decodeURIComponent);
    const multipart = upload && method === "POST" ? readMultipart(body) : undefined;
    const file = id ? this.files.get(id) : undefined;
    const kind = multipart ? "create" : upload ? "update" : searchParams.get("alt") === "media" ? "download" : method === "PATCH" ? "patch" : method === "POST" ? "folder" : id ? "info" : "list";
    const request = { device: headers.Authorization?.replace("Bearer ", ""), kind, name: multipart?.metadata.name ?? file?.name, method, url };
    this.requests.push(request);
    const failure = await this.hook?.(request);
    if (failure?.bytes) return reply(200, undefined, failure.bytes);
    if (failure) return reply(failure.status, { error: { code: failure.status, errors: [{ reason: failure.reason }] } });

    if (multipart) return reply(200, this.view(this.add({ ...multipart.metadata, mimeType: multipart.type }, multipart.content)));
    if (!id) return method === "POST" ? reply(200, this.view(this.add(JSON.parse(body)))) : reply(200, { files: this.list(searchParams) });
    if (!file) return reply(404, { error: { code: 404, errors: [{ reason: "notFound" }] } });
    if (sub === "revisions") {
      if (!revision) return reply(200, { revisions: file.revisions.map((item) => ({ id: item.id })) });
      const wanted = file.revisions.find((item) => item.id === revision);
      return wanted ? reply(200, undefined, wanted.bytes) : reply(404, {});
    }
    if (kind === "download") return reply(200, undefined, this.head(file).bytes);
    if (upload) this.write(file, body ?? "");
    else if (method === "PATCH") {
      const change = JSON.parse(body);
      if (change.name) file.name = change.name;
      if (change.trashed !== undefined) file.trashed = change.trashed;
      const added = searchParams.get("addParents");
      if (added) file.parents = [added];
    }
    return reply(200, this.view(file));
  }

  // Shortcuts for assertions -------------------------------------------------
  manifestFile() {
    return [...this.files.values()].filter((file) => file.name === MANIFEST && !file.trashed).at(-1);
  }
  manifest() {
    return JSON.parse(toText(this.head(this.manifestFile()).bytes));
  }
  setManifest(change) {
    const manifest = this.manifest();
    change(manifest);
    this.write(this.manifestFile(), JSON.stringify(manifest));
  }
  live() {
    return Object.values(this.manifest().files).filter((file) => !file.deleted).map((file) => file.path).sort();
  }
  /** What a new device would download for this path. */
  content(path) {
    return toText(this.head(this.files.get(this.manifest().files[path].driveFileId)).bytes);
  }
  filesFolder() {
    const root = [...this.files.values()].find((file) => file.name === "ObsidianGoogleDriveSync" && file.owner === "me");
    return [...this.files.values()].find((file) => file.name === "files" && file.parents.includes(root.id));
  }
  use() {
    shim.network.request = (options) => this.request(options);
    return this;
  }
}

function readMultipart(body) {
  const raw = Buffer.from(body);
  const boundary = raw.subarray(0, raw.indexOf("\r\n")).toString();
  const parts = [];
  let at = boundary.length + 2;
  for (let i = 0; i < 2; i++) {
    const bodyStart = raw.indexOf("\r\n\r\n", at) + 4;
    const end = i === 0 ? raw.indexOf(`\r\n${boundary}`, bodyStart) : raw.lastIndexOf(`\r\n${boundary}--`);
    parts.push({ head: raw.subarray(at, bodyStart).toString(), content: new Uint8Array(raw.subarray(bodyStart, end)) });
    at = end + boundary.length + 4;
  }
  return { metadata: JSON.parse(toText(parts[0].content)), type: /Content-Type: (.*)/.exec(parts[1].head)[1].trim(), content: parts[1].content };
}

/** One device: a vault that behaves like Obsidian's, and the plugin's saved state. */
export function device(cloud, name, initial = {}, options = {}) {
  const { SyncEngine, GoogleDriveProvider, LocalVaultScanner, OfflineSyncQueue, GoogleDriveClient, RequestQueue } = options.release ?? current;
  const files = new Map();
  const folders = new Map();
  const same = (a, b) => a === b || (options.caseInsensitive === true && a.toLowerCase() === b.toLowerCase());
  const find = (map, path) => [...map.keys()].find((key) => same(key, path));
  let clock = Date.now() - 1e7;
  const store = (path, content) => {
    const entry = files.get(path) ?? { file: Object.assign(new shim.TFile(path)) };
    entry.content = toBytes(content);
    clock += 1000;
    entry.file.stat = { mtime: clock, size: entry.content.length };
    files.set(path, entry);
  };
  const addFolder = (path) => {
    const folder = Object.assign(new shim.TFolder(), { path });
    Object.defineProperty(folder, "children", { get: () => [...files.values(), ...folders.values()].map((item) => item.file ?? item).filter((item) => item.path.startsWith(`${folder.path}/`)) });
    folders.set(path, folder);
  };
  /** The user's own edits, outside the plugin. */
  const put = (path, content) => {
    const parts = path.split("/").slice(0, -1);
    parts.forEach((_, index) => { const folder = parts.slice(0, index + 1).join("/"); if (!folders.has(folder)) addFolder(folder); });
    store(path, content);
  };
  for (const [path, content] of Object.entries(initial)) {
    put(path, content);
    if (options.times?.has(path)) files.get(path).file.stat.mtime = options.times.get(path);
  }
  // Some plugins make Obsidian list hidden files and folders like normal ones.
  const hidden = (path) => !options.listHidden && path.split("/").some((part) => part.startsWith("."));
  const create = async (path, content) => {
    if (find(files, path) !== undefined) throw new Error("File already exists.");
    if (options.slowDisk) await new Promise((resolve) => setTimeout(resolve, 1)); // like Obsidian: first look, then write
    const parent = path.split("/").slice(0, -1).join("/");
    if (parent && !folders.has(parent)) throw new Error("ENOENT: no such folder");
    state.crash?.("write", path, content);
    store(path, content);
  };
  const modify = async (file, content) => { state.crash?.("write", file.path, content); store(file.path, content); };
  const vault = {
    getFiles: () => [...files.values()].map((entry) => entry.file).filter((file) => !hidden(file.path)),
    getAbstractFileByPath: (path) => (hidden(path) ? null : files.get(path)?.file ?? folders.get(path) ?? null),
    getAllLoadedFiles: () => [...folders.values(), ...[...files.values()].map((entry) => entry.file)],
    read: async (file) => toText(files.get(file.path).content),
    readBinary: async (file) => files.get(file.path).content.slice().buffer,
    create, createBinary: create, modify, modifyBinary: modify,
    createFolder: async (path) => { if (find(folders, path) !== undefined) throw new Error("Folder already exists."); addFolder(path); },
    rename: async (item, target) => {
      const taken = find(files, target) ?? find(folders, target);
      if (taken !== undefined && taken !== item.path) throw new Error("Destination file already exists!");
      const from = item.path;
      for (const [map, key] of [...[...files.keys()].map((key) => [files, key]), ...[...folders.keys()].map((key) => [folders, key])]) {
        if (key !== from && !key.startsWith(`${from}/`)) continue;
        const value = map.get(key);
        map.delete(key);
        const moved = target + key.slice(from.length);
        (value.file ?? value).path = moved;
        map.set(moved, value);
      }
    },
    adapter: {
      exists: async (path, sensitive) => (sensitive ? files.has(path) || folders.has(path) : find(files, path) !== undefined || find(folders, path) !== undefined),
      mkdir: async (path) => addFolder(path),
      write: async (path, content) => { state.hiddenWrites.push(path); store(path, content); },
      writeBinary: async (path, content) => { state.hiddenWrites.push(path); store(path, content); }
    }
  };
  const state = { index: {}, records: undefined, queue: [], commands: [], link: undefined, log: [], failures: [], hiddenWrites: [], trashed: [], ignored: "", pendingWrites: {}, backup: true, policy: "keep-both", crash: undefined, imports: "off", trashOriginals: true, adopted: {}, ...options.state };
  const app = {
    vault,
    workspace: { getLeavesOfType: () => [] },
    fileManager: { trashFile: async (file) => { state.trashed.push([file.path, toText(files.get(file.path).content)]); files.delete(file.path); } }
  };
  const vaultId = options.vaultId ?? `${name}-vault`;
  const deviceId = `${name}-device-id`;
  const drive = new GoogleDriveClient({ getValidAccessToken: async () => name, renewAccessToken: async () => name }, new RequestQueue(options.requests ?? 2));
  drive.maxDownloadBytes = options.maxBytes ?? Infinity;
  const provider = new GoogleDriveProvider(drive, () => "ObsidianGoogleDriveSync", () => vaultId, () => deviceId, () => name);
  const isIgnored = (path) => state.ignored.split("\n").filter(Boolean).some((folder) => path.startsWith(folder));
  const engine = new SyncEngine({
    app, drive, provider,
    scanner: new LocalVaultScanner(vault, () => state.ignored, undefined, options.maxBytes),
    offlineQueue: new OfflineSyncQueue(() => state.queue, async (queue) => { state.queue = queue; }, () => deviceId),
    getRemoteFolderName: () => "ObsidianGoogleDriveSync",
    getVaultId: () => vaultId,
    settings: () => ({
      ...DEFAULT_SETTINGS, conflictPolicy: state.policy, backupEnabled: state.backup,
      externalImportMode: state.imports, externalTrashOriginals: state.trashOriginals, externalDedupe: state.trashOriginals
    }),
    // The whole folder is checked for files from other apps with every sync.
    saved: () => ({ index: state.index, localManifest: state.records, cloudLink: state.link, appliedCommandIds: state.commands, pendingWrites: state.pendingWrites, externalAdopted: state.adopted }),
    remember: async (change) => {
      if (change.index) state.crash?.("index");
      const names = { localManifest: "records", cloudLink: "link", appliedCommandIds: "commands", externalAdopted: "adopted" };
      for (const [key, value] of Object.entries(change)) state[names[key] ?? key] = structuredClone(value);
    },
    device: () => ({ deviceId, deviceName: options.deviceName ?? name }),
    // Releases up to 1.4.0 ask for each value on its own.
    getCloudLink: () => state.link,
    setCloudLink: async (link) => { state.link = link; },
    getPendingWrites: () => state.pendingWrites,
    setPendingWrites: async (writes) => { state.pendingWrites = structuredClone(writes); },
    getTransferConcurrency: () => options.parallel ?? 3,
    isStopped: () => state.stopped === true,
    getIndex: () => state.index,
    setIndex: async (index) => { state.crash?.("index"); state.index = structuredClone(index); },
    getLocalManifest: () => state.records,
    setLocalManifest: async (records) => { state.records = structuredClone(records); },
    getOfflineQueueItems: () => state.queue,
    getMaxDeletionPercent: () => 20,
    getConflictPolicy: () => state.policy,
    getDeviceId: () => deviceId,
    getDeviceName: () => options.deviceName ?? name,
    getAppliedCommandIds: () => state.commands,
    setAppliedCommandIds: async (commands) => { state.commands = commands; },
    getBackupEnabled: () => state.backup,
    getBackupMode: () => "timed",
    getBackupIntervalMinutes: () => 30,
    getMaxBackups: () => 10,
    appendLog: async (event, details) => { state.log.push([event, details]); },
    persistFailures: async (failures) => { state.failures = failures; },
    isIgnoredPath: isIgnored,
    getExternalImportMode: () => state.imports,
    canSeeExternalFiles: () => true,
    shouldFullScanExternal: () => true,
    getExternalTrashOriginals: () => state.trashOriginals,
    getExternalDedupe: () => state.trashOriginals,
    getExternalAdopted: () => state.adopted,
    addExternalAdopted: async (entries) => { Object.assign(state.adopted, entries); }
  });
  return {
    name, state, engine, drive, vault, put,
    /** The same vault and the same saved state after installing another version. */
    install: (release) => device(cloud, name, Object.fromEntries([...files].map(([path, entry]) => [path, entry.content])), { ...options, release, state: { ...state }, times: new Map([...files].map(([path, entry]) => [path, entry.file.stat.mtime])) }),
    remove: (path) => files.delete(path),
    rename: (from, to) => { const { content } = files.get(from); files.delete(from); put(to, content); },
    get: (path) => (files.has(path) ? toText(files.get(path).content) : undefined),
    raw: (path) => files.get(path)?.content,
    /** Visible files, as in Obsidian's file list. */
    list: () => [...files.keys()].filter((path) => !hidden(path)).sort(),
    texts: () => [...files.values()].filter((entry) => !hidden(entry.file.path)).map((entry) => toText(entry.content)),
    failures: () => state.failures.map((failure) => failure.path),
    sync: (manual = false) => engine.syncNow(manual),
    firstUpload: () => engine.resetCloudFromLocal({ firstSync: true }),
    replaceCloud: () => engine.resetCloudFromLocal(),
    download: (keep = []) => engine.resetLocalFromCloud(keep)
  };
}

/** Two devices with the same vault, both past their first sync. */
export async function pair(initial, optionsB = {}, optionsA = {}) {
  resetUi();
  shim.notices.length = 0;
  const cloud = new Cloud().use();
  const A = device(cloud, "A", initial, optionsA);
  const B = device(cloud, "B", {}, optionsB);
  await A.firstUpload();
  await B.download();
  await A.sync();
  await B.sync();
  return { cloud, A, B };
}

export async function settle(...devices) {
  for (let round = 0; round < 4; round++) for (const item of devices) await item.sync();
}

/** Copies kept in backups: on Drive and in this device's hidden .sync folder. */
export function backupsHold(cloud, item, text) {
  const inCloud = [...cloud.files.values()].some((file) => !file.trashed && cloud.head(file) && file.name !== MANIFEST && toText(cloud.head(file).bytes) === text
    && isUnder(cloud, file, "backups"));
  return inCloud || item.state.hiddenWrites.some((path) => item.get(path) === text);
}
function isUnder(cloud, file, folderName) {
  for (let current = file; current; current = cloud.files.get(current.parents[0])) if (current.name.includes(folderName)) return true;
  return false;
}
export const notices = shim.notices;
export { shim };
