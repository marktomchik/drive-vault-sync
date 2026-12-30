import { GoogleApi, GoogleTokens, driveUrl, uploadUrl } from "./googleApi";
import { googleErrorKind } from "./googleRequest";
import { copyManifest, mergeManifests, parseManifest } from "./manifest";
import { BackupData, BackupFileSource, BackupMeta, ManifestSaveResult, RemoteManifest, RemoteSnapshotMeta, RemoteState } from "./types";
import { RequestQueue } from "./queue";
import { parentFolder } from "./utils";
import { t } from "./strings";

export const FOLDER_MIME = "application/vnd.google-apps.folder";
const JSON_MIME = "application/json";

// Names on Google Drive. Every version of the plugin looks for exactly these.
const FILES_FOLDER = "files";
const INDEX_NAME = ".obsidian-sync-manifest.json";
const SNAPSHOTS_FOLDER = ".obsidian-sync-snapshots";
const BACKUPS_FOLDER = ".obsidian-sync-backups";
const MANUAL_BACKUPS_FOLDER = ".obsidian-sync-manual-backups";

const MAX_SNAPSHOTS = 10;
const MAX_SAVE_ATTEMPTS = 6;

const LISTED = "id,name,mimeType,modifiedTime,size,headRevisionId";
const STORED = `${LISTED},trashed,sha256Checksum`;

/** What Google Drive says about a file; only the requested fields are filled in. */
export type DriveFile = {
  id: string;
  name: string;
  mimeType?: string;
  size?: string;
  createdTime?: string;
  modifiedTime?: string;
  headRevisionId?: string;
  sha256Checksum?: string;
  parents?: string[];
  trashed?: boolean;
};

/** A file in the vault folder on Google Drive, with its path in the vault. */
export type DriveVaultFile = DriveFile & { path: string };

type Content = string | ArrayBuffer;

export type UploadChecks = {
  /** SHA-256 of the content; the upload fails when Google received something else. */
  hash?: string;
  /** True when a file found under the same name already belongs to another path. */
  isUsed?: (fileId: string) => boolean;
};

export type BackupWriter = {
  add: (path: string, source: BackupFileSource) => Promise<void>;
  has: (path: string) => boolean;
  /** Lists the backup in the index (saved with it); undefined when nothing was added. */
  finish: (deletedPaths: string[]) => Promise<BackupMeta | undefined>;
};

/** `isNew`: created during this sync, so nothing can be in it yet. */
type VaultFolder = { id: string; isNew: boolean };

type Search = {
  /** The folder to look in; without it the whole Drive. */
  parent?: string;
  folder?: boolean;
  fields?: string;
  oldestFirst?: boolean;
};

/** The vault's folder on Google Drive: its files, the cloud index and the backups. */
export class GoogleDriveClient {
  /**
   * Also accept a sync folder that belongs to someone else. Only for vaults that already sync: a new vault must
   * never attach itself to a folder that somebody merely shared with this account.
   */
  allowSharedRoot: () => boolean = () => false;
  /** Larger files are not downloaded: a phone would run out of memory and close Obsidian. */
  maxDownloadBytes = Infinity;
  private api: GoogleApi;
  /** Remembered for the frequent look at the index; a sync always looks the folders up. */
  private place?: { folderName: string; rootFolderId: string; filesFolderId?: string };
  /** The index as this device last read or saved it. */
  private knownIndex?: { fileId: string; revision: string; manifest: RemoteManifest };
  /** Folders used in the current sync, so they are not looked up (or created twice) for every single file. */
  private folders = new Map<string, Promise<VaultFolder>>();

  constructor(tokens: GoogleTokens, queue: RequestQueue) {
    this.api = new GoogleApi(tokens, queue);
  }

  /** Fails when Google Drive cannot be used with this sign-in. */
  async test(): Promise<void> {
    await this.requestJson("https://www.googleapis.com/drive/v3/about?fields=user");
  }

  // The cloud index ----------------------------------------------------------

  async loadRemoteState(folderName: string, vaultId: string): Promise<RemoteState> {
    this.folders.clear();
    const rootFolderId = await this.ensureFolder(folderName);
    const [filesFolderId, file] = await Promise.all([this.ensureFolder(FILES_FOLDER, rootFolderId), this.findIndex(rootFolderId)]);
    this.place = { folderName, rootFolderId, filesFolderId };
    if (!file) {
      const manifest: RemoteManifest = { version: 1, vaultId, updatedAt: Date.now(), files: {} };
      return { rootFolderId, filesFolderId, manifest, loaded: copyManifest(manifest) };
    }
    const revision = file.headRevisionId;
    let loaded = this.knownIndex?.manifest;
    // A revision never changes, so the index is downloaded only after somebody saved a new one.
    if (!loaded || !revision || this.knownIndex?.fileId !== file.id || this.knownIndex.revision !== revision) loaded = await this.readIndex(file.id);
    this.rememberIndex(file.id, revision, loaded);
    return {
      rootFolderId,
      filesFolderId,
      manifestFileId: file.id,
      manifest: copyManifest(loaded),
      loaded,
      // Read before the content: if the index changes in between, saving notices it and merges once more.
      manifestRevision: revision
    };
  }

  private rememberIndex(fileId: string, revision: string | undefined, manifest: RemoteManifest): void {
    this.knownIndex = revision ? { fileId, revision, manifest } : undefined;
  }

  private findIndex(rootFolderId: string, search: Search = {}): Promise<DriveFile | undefined> {
    return this.find(INDEX_NAME, { parent: rootFolderId, ...search });
  }

  private async readIndex(fileId: string, revision?: string): Promise<RemoteManifest> {
    return parseManifest(await (revision ? this.downloadRevision(fileId, revision) : this.downloadFile(fileId)));
  }

  /** Changes with every save of the index. Asking for it is one tiny request instead of downloading the whole index. */
  async getManifestMarker(folderName: string): Promise<string | undefined> {
    const { rootFolderId } = await this.findPlace(folderName);
    const file = await this.findIndex(rootFolderId, { fields: "id,headRevisionId" });
    return file && manifestMarker(file.id, file.headRevisionId);
  }

  async getVaultFolderIds(folderName: string): Promise<{ rootFolderId: string; filesFolderId: string }> {
    const place = await this.findPlace(folderName);
    place.filesFolderId ??= await this.ensureFolder(FILES_FOLDER, place.rootFolderId);
    return { rootFolderId: place.rootFolderId, filesFolderId: place.filesFolderId };
  }

  private async findPlace(folderName: string) {
    if (this.place?.folderName !== folderName) this.place = { folderName, rootFolderId: await this.ensureFolder(folderName) };
    return this.place;
  }

  /**
   * Saves the index without losing what other devices saved since it was read. Drive cannot refuse an outdated
   * write, so the index is checked right before saving and once more afterwards; anything overwritten is merged back.
   */
  async saveManifest(state: RemoteState): Promise<ManifestSaveResult> {
    const contested = new Set<string>();
    let changedByOthers = false;
    let common = state.loaded ?? { ...state.manifest, files: {} };
    const bringIn = async (fileId: string, revision: string | undefined) => {
      const theirs = await this.readIndex(fileId, revision);
      const merged = mergeManifests(common, state.manifest, theirs);
      merged.contested.forEach((path) => contested.add(path));
      state.manifest = merged.manifest;
      common = copyManifest(theirs);
      changedByOthers = true;
    };
    for (let attempt = 1; ; attempt += 1) {
      if (attempt > MAX_SAVE_ATTEMPTS) throw new Error(t("otherDevicesKeepSavingTheCloud"));
      state.manifest.updatedAt = Date.now();
      const fileId = state.manifestFileId;
      if (!fileId) {
        if (await this.createIndex(state)) break;
        continue;
      }
      const head = await this.getFileInfo(fileId);
      if (!head || head.trashed) throw new Error(t("theCloudIndexDisappearedFromGoogle"));
      if (head.headRevisionId !== state.manifestRevision) {
        await bringIn(fileId, head.headRevisionId);
        state.manifestRevision = head.headRevisionId;
      }
      const seen = state.manifestRevision;
      const saved = await this.updateContent(fileId, JSON.stringify(state.manifest), JSON_MIME);
      const replaced = await this.revisionBefore(fileId, saved.headRevisionId);
      state.manifestRevision = saved.headRevisionId;
      if (replaced === undefined || replaced === seen) break;
      await bringIn(fileId, replaced);
    }
    state.loaded = copyManifest(state.manifest);
    if (state.manifestFileId) this.rememberIndex(state.manifestFileId, state.manifestRevision, state.loaded);
    // Leftovers only cost space; the index is already saved.
    for (const id of state.trashAfterSave ?? []) await this.trashFile(id).catch(() => undefined);
    state.trashAfterSave = undefined;
    return { contested: [...contested], changedByOthers };
  }

  /** False when another device created the index at the same moment: everyone keeps the older one. */
  private async createIndex(state: RemoteState): Promise<boolean> {
    const mine = await this.createFile(INDEX_NAME, state.rootFolderId, JSON.stringify(state.manifest), JSON_MIME);
    const first = await this.findIndex(state.rootFolderId, { oldestFirst: true }) ?? mine;
    const won = first.id === mine.id;
    if (!won) await this.trashFile(mine.id);
    state.manifestFileId = first.id;
    state.manifestRevision = won ? mine.headRevisionId : undefined;
    return won;
  }

  /** The revision that was current right before `revision`; undefined when Drive no longer knows it. */
  private async revisionBefore(fileId: string, revision: string | undefined): Promise<string | undefined> {
    if (!revision) return undefined;
    const all = await this.listAll<{ id: string }>("revisions", (page) => driveUrl([fileId, "revisions"], { fields: "nextPageToken,revisions(id)", pageSize: 1000, ...page }));
    return all[all.findIndex(({ id }) => id === revision) - 1]?.id;
  }

  // Files in the vault folder --------------------------------------------------

  /** Every file in the vault folder. Folders are read side by side, as many as the request queue allows. */
  async listVaultFiles(folderId: string, prefix = ""): Promise<DriveVaultFile[]> {
    const items = await this.listFolder(folderId);
    const parts = await Promise.all(items.map(async (item) => item.mimeType === FOLDER_MIME
      ? this.listVaultFiles(item.id, `${prefix}${item.name}/`)
      : [{ ...item, path: prefix + item.name }]));
    return ([] as DriveVaultFile[]).concat(...parts);
  }

  /** Files directly inside one vault folder (`folderPath` is relative to the `files` folder). */
  async listFolderFiles(folderPath: string, filesFolderId: string): Promise<DriveFile[]> {
    return this.listFolder(await this.ensureFolderPath(folderPath.split("/"), filesFolderId));
  }

  private listFolder(folderId: string): Promise<DriveFile[]> {
    return this.query(`${quote(folderId)} in parents and trashed = false`, { fields: `nextPageToken,files(${LISTED})`, pageSize: 1000 });
  }

  /** Files changed anywhere in the user's Drive since `since` (ISO time), newest first. */
  async listFilesChangedSince(since: string, limit = 2000): Promise<DriveFile[]> {
    const condition = `modifiedTime > ${quote(since)} and trashed = false and mimeType != ${quote(FOLDER_MIME)}`;
    return this.query(condition, { fields: `nextPageToken,files(${LISTED},parents,createdTime)`, orderBy: "modifiedTime desc", pageSize: 200 }, limit);
  }

  async getParentsInfo(fileId: string): Promise<DriveFile> {
    return this.requestJson(driveUrl([fileId], { fields: "id,name,parents" }));
  }

  /** Name, trash state and checksum of a file; undefined when it no longer exists. */
  async getFileInfo(fileId: string): Promise<DriveFile | undefined> {
    return this.requestJson<DriveFile>(driveUrl([fileId], { fields: STORED })).catch(unlessMissing);
  }

  /** True when the file no longer exists or is in the Drive trash; false also when that is unclear. */
  async isGone(fileId: string): Promise<boolean> {
    try {
      const file = await this.requestJson<DriveFile | undefined>(driveUrl([fileId], { fields: "id,trashed" }));
      return !file || file.trashed === true;
    } catch (error) {
      return googleErrorKind(error) === "missing";
    }
  }

  async downloadFile(fileId: string, size = 0): Promise<ArrayBuffer> {
    return this.fetchContent("download", driveUrl([fileId], { alt: "media" }), size);
  }

  /** An earlier version of a file; Drive keeps them for about 30 days. */
  async downloadRevision(fileId: string, revision: string, size = 0): Promise<ArrayBuffer> {
    return this.fetchContent("download-version", driveUrl([fileId, "revisions", revision], { alt: "media" }), size);
  }

  private async fetchContent(action: string, url: string, size: number): Promise<ArrayBuffer> {
    if (size > this.maxDownloadBytes) throw new Error(t("theFileIsTooLargeFor"));
    return (await this.api.send(action, { url }, { bytes: size })).arrayBuffer;
  }

  /** Stores the content under a vault path: in the known file if it is still there, otherwise in a new one. */
  async uploadVaultFile(path: string, content: Content, mimeType: string, filesFolderId: string, knownId?: string, checks: UploadChecks = {}): Promise<DriveFile> {
    const store = async (): Promise<DriveFile> => {
      const folder = await this.vaultFolder(foldersOf(path), filesFolderId);
      // A file of that name may be left from an interrupted sync: it is used again instead of adding a second one.
      const leftover = folder.isNew ? undefined : await this.find(nameOf(path), { parent: folder.id });
      const usable = leftover && leftover.name === nameOf(path) && leftover.mimeType !== FOLDER_MIME && !checks.isUsed?.(leftover.id);
      return usable
        ? this.updateContent(leftover.id, content, mimeType, checks.hash)
        : this.createFile(nameOf(path), folder.id, content, mimeType, checks.hash);
    };
    // Whatever landed in the Drive trash would vanish after 30 days, so it does not count as stored.
    const attempts = [store];
    if (knownId) attempts.unshift(() => this.updateContent(knownId, content, mimeType, checks.hash));
    for (const attempt of attempts) {
      const stored = await attempt().catch(unlessMissing);
      if (stored && !stored.trashed) return stored;
    }
    // The folder was deleted on Google Drive during this sync: look it up again.
    this.folders.clear();
    return store();
  }

  /** Always creates a new Drive file, even if one with the same name is already in the folder. */
  async createVaultFile(path: string, content: Content, mimeType: string, filesFolderId: string, hash?: string): Promise<DriveFile> {
    return this.createFile(nameOf(path), await this.ensureFolderPath(foldersOf(path), filesFolderId), content, mimeType, hash);
  }

  async renameVaultFile(fileId: string, newPath: string, filesFolderId: string): Promise<DriveFile> {
    const [target, current] = await Promise.all([this.ensureFolderPath(foldersOf(newPath), filesFolderId), this.getParentsInfo(fileId)]);
    const left = (current.parents ?? []).filter((id) => id !== target).join(",");
    return this.requestJson(driveUrl([fileId], { fields: `${LISTED},parents`, addParents: target, removeParents: left || undefined }), "PATCH", { name: nameOf(newPath) });
  }

  async trashFile(fileId: string): Promise<void> {
    await this.requestJson(driveUrl([fileId], { fields: "id,trashed" }), "PATCH", { trashed: true });
  }

  // Backups --------------------------------------------------------------------

  /** Keeps the current list of files, from before the cloud copy is replaced. */
  async createManifestSnapshot(state: RemoteState, deviceId: string, deviceName: string): Promise<RemoteSnapshotMeta> {
    const { manifest } = state;
    const stamp = backupStamp(deviceId, deviceName);
    const name = `${stamp.name}.json`;
    const file = await this.createFile(name, await this.ensureFolder(SNAPSHOTS_FOLDER, state.rootFolderId), JSON.stringify(manifest), JSON_MIME);
    const snapshot: RemoteSnapshotMeta = {
      id: stamp.id, name, fileId: file.id, createdAt: stamp.createdAt, createdByDeviceId: deviceId, createdByDeviceName: deviceName
    };
    const { kept, dropped } = keepNewest(snapshot, manifest.snapshots, MAX_SNAPSHOTS);
    manifest.snapshots = kept;
    trashLater(state, dropped.map((old) => old.fileId));
    return snapshot;
  }

  /** Automatic backup, or a manual one when `label` is given. Nothing is created until the first file is added. */
  openBackup(state: RemoteState, options: { deviceId: string; deviceName: string; maxBackups: number; label?: string }): BackupWriter {
    const { deviceId, deviceName, maxBackups, label } = options;
    const manual = label !== undefined;
    const { id, createdAt, name } = backupStamp(deviceId, deviceName, manual ? safeName(label) || "manual-backup" : undefined);
    const description = { id, createdAt, deviceName, ...(manual ? { label } : {}), kind: manual ? "manual" as const : "auto" as const };
    const changedFiles: BackupData["changedFiles"] = {};
    let folder: Promise<string> | undefined;
    const openFolder = () => {
      folder ??= this.ensureFolder(manual ? MANUAL_BACKUPS_FOLDER : BACKUPS_FOLDER, state.rootFolderId).then((parent) => this.ensureFolder(name, parent));
      folder.catch(() => { folder = undefined; });
      return folder;
    };
    return {
      has: (path) => path in changedFiles,
      add: async (path, { content, mimeType, hash, size, mtime }) => {
        const file = await this.createFile(safeName(path).slice(-160) || "file", await openFolder(), content, mimeType, hash);
        changedFiles[path] = { driveFileId: file.id, hash, size, mtime };
      },
      finish: async (deletedPaths) => {
        const changedCount = Object.keys(changedFiles).length;
        if (changedCount + deletedPaths.length === 0) return undefined;
        const folderId = await openFolder();
        const data: BackupData = { v: 1, ...description, snapshotFiles: true, changedFiles, deletedPaths };
        const file = await this.createFile(`${name}.json`, folderId, JSON.stringify(data), JSON_MIME);
        const meta: BackupMeta = { ...description, fileId: file.id, folderId, name: `${name}.json`, changedCount, deletedCount: deletedPaths.length };
        const { manifest } = state;
        if (manual) {
          manifest.manualBackups = [meta, ...(manifest.manualBackups ?? [])];
          return meta;
        }
        const { kept, dropped } = keepNewest(meta, manifest.backups, maxBackups);
        manifest.backups = kept;
        trashLater(state, dropped.map((old) => old.folderId ?? old.fileId));
        return meta;
      }
    };
  }

  async loadBackupData(fileId: string): Promise<BackupData> {
    return JSON.parse(new TextDecoder().decode(await this.downloadFile(fileId))) as BackupData;
  }

  // Folders ---------------------------------------------------------------------

  private async ensureFolderPath(names: string[], rootId: string): Promise<string> {
    return (await this.vaultFolder(names, rootId)).id;
  }

  private async vaultFolder(names: string[], rootId: string): Promise<VaultFolder> {
    let folder: VaultFolder = { id: rootId, isNew: false };
    for (const name of names) {
      if (!name) continue;
      const parent = folder;
      const key = `${parent.id}/${name}`;
      let next = this.folders.get(key);
      if (!next) {
        next = this.openVaultFolder(name, parent);
        this.folders.set(key, next);
        next.catch(() => this.folders.delete(key));
      }
      folder = await next;
    }
    return folder;
  }

  private async openVaultFolder(name: string, parent: VaultFolder): Promise<VaultFolder> {
    const existing = parent.isNew ? undefined : await this.find(name, { parent: parent.id, folder: true });
    return existing ? { id: existing.id, isNew: false } : { id: await this.createFolder(name, parent.id), isNew: true };
  }

  private async ensureFolder(name: string, parent?: string): Promise<string> {
    return (await this.find(name, { parent, folder: true }))?.id ?? this.createFolder(name, parent);
  }

  private async createFolder(name: string, parent?: string): Promise<string> {
    const folder = { name, mimeType: FOLDER_MIME, ...(parent ? { parents: [parent] } : {}) };
    return (await this.requestJson<DriveFile>(driveUrl([], { fields: "id" }), "POST", folder)).id;
  }

  // Requests ----------------------------------------------------------------------

  /** One item by name. With several of the same name every device must pick the same one: the first folder, the newest file. */
  private async find(name: string, { parent, folder = false, fields = STORED, oldestFirst = folder }: Search): Promise<DriveFile | undefined> {
    const conditions = [`name = ${quote(name)}`, "trashed = false"];
    if (folder) conditions.push(`mimeType = ${quote(FOLDER_MIME)}`);
    if (parent) conditions.push(`${quote(parent)} in parents`);
    else if (!this.allowSharedRoot()) conditions.push("'me' in owners");
    const [found] = await this.query(conditions.join(" and "), { fields: `files(${fields})`, orderBy: oldestFirst ? "createdTime" : "modifiedTime desc", pageSize: 1 }, 1);
    return found;
  }

  private query(q: string, params: Record<string, string | number>, limit?: number): Promise<DriveFile[]> {
    return this.listAll("files", (page) => driveUrl([], { q, ...params, ...page }), limit);
  }

  /** All pages of a list, or as many as needed for `limit` entries. */
  private async listAll<T>(key: "files" | "revisions", url: (page: { pageToken?: string }) => string, limit = Infinity): Promise<T[]> {
    const items: T[] = [];
    let pageToken: string | undefined;
    do {
      const answer = await this.requestJson<{ nextPageToken?: string } & Partial<Record<typeof key, T[]>>>(url({ pageToken }));
      items.push(...(answer[key] ?? []));
      pageToken = answer.nextPageToken;
    } while (pageToken && items.length < limit);
    return items;
  }

  private async requestJson<T>(url: string, method = "GET", body?: unknown): Promise<T> {
    const json = body === undefined ? {} : { contentType: JSON_MIME, body: JSON.stringify(body) };
    return (await this.api.send("request", { url, method, ...json })).json as T;
  }

  private async createFile(name: string, parent: string, content: Content, mimeType: string, hash?: string): Promise<DriveFile> {
    return this.api.upload(uploadUrl([], { uploadType: "multipart", fields: STORED }), content, { mimeType, hash, create: { name, parents: [parent] } });
  }

  async updateContent(fileId: string, content: Content, mimeType: string, hash?: string): Promise<DriveFile> {
    return this.api.upload(uploadUrl([fileId], { uploadType: "media", fields: STORED }), content, { mimeType, hash });
  }
}

/** Compared by cloud watch: a different marker means that another device saved the index. */
export function manifestMarker(fileId: string, revision: string | undefined): string {
  return `${fileId}:${revision ?? ""}`;
}

function unlessMissing(error: unknown): undefined {
  if (googleErrorKind(error) !== "missing") throw error;
}

function quote(value: string): string {
  return `'${value.replace(/[\\']/g, "\\$&")}'`;
}

function nameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function foldersOf(path: string): string[] {
  return parentFolder(path).split("/");
}

function safeName(value: string): string {
  return value.replace(/[^a-z0-9._-]+/gi, "-").replace(/^-+|-+$/g, "");
}

function backupStamp(deviceId: string, deviceName: string, label?: string) {
  const createdAt = Date.now();
  const time = new Date(createdAt).toISOString().replace(/[:.]/g, "-");
  return { id: `${createdAt}-${deviceId.slice(0, 8)}`, createdAt, name: [time, label, safeName(deviceName) || "device"].filter(Boolean).join("-") };
}

function keepNewest<T>(added: T, earlier: T[] = [], limit: number): { kept: T[]; dropped: T[] } {
  const all = [added, ...earlier];
  return { kept: all.slice(0, limit), dropped: all.slice(limit) };
}

function trashLater(state: RemoteState, fileIds: string[]): void {
  state.trashAfterSave = [...(state.trashAfterSave ?? []), ...fileIds];
}
