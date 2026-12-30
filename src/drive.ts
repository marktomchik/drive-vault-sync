import { RequestUrlParam, RequestUrlResponse } from "obsidian";
import { GoogleAuth } from "./auth";
import { googleApiError, googleErrorKind, GoogleRequestLimits, requestGoogleUrl } from "./googleRequest";
import { copyManifest, mergeManifests, parseManifest } from "./manifest";
import { BackupData, BackupFileSource, BackupMeta, ManifestSaveResult, RemoteManifest, RemoteSnapshotMeta, RemoteState } from "./types";
import { RequestQueue } from "./queue";
import { byteSize, encodeQuery } from "./utils";
import { t } from "./strings";

const DRIVE_API = "https://www.googleapis.com/drive/v3";
const UPLOAD_API = "https://www.googleapis.com/upload/drive/v3";
export const FOLDER_MIME = "application/vnd.google-apps.folder";
const MANIFEST_NAME = ".obsidian-sync-manifest.json";
const SNAPSHOTS_FOLDER_NAME = ".obsidian-sync-snapshots";
const BACKUPS_FOLDER_NAME = ".obsidian-sync-backups";
const MANUAL_BACKUPS_FOLDER_NAME = ".obsidian-sync-manual-backups";
const MAX_SNAPSHOTS = 10;
const MAX_SAVE_ATTEMPTS = 6;
const CONTENT_FIELDS = "id,name,mimeType,trashed,modifiedTime,size,headRevisionId,sha256Checksum";

export type DriveFile = {
  id: string;
  name: string;
  mimeType?: string;
  parents?: string[];
  createdTime?: string;
  modifiedTime?: string;
  size?: string;
  headRevisionId?: string;
  sha256Checksum?: string;
  trashed?: boolean;
  version?: string;
};

export type DriveList = {
  files?: DriveFile[];
  nextPageToken?: string;
};

export type DriveVaultFile = {
  id: string;
  path: string;
  name: string;
  mimeType?: string;
  modifiedTime?: string;
  size?: string;
  headRevisionId?: string;
};

export type UploadChecks = {
  /** SHA-256 of the content; the upload fails when Google received something else. */
  hash?: string;
  /** True when a file found under the same name already belongs to another path. */
  isUsed?: (fileId: string) => boolean;
};

/** Collects safety copies one by one: each is on Drive before the original is touched. */
export type BackupWriter = {
  add: (path: string, source: BackupFileSource) => Promise<void>;
  has: (path: string) => boolean;
  /** Lists the backup in the index (saved with it); undefined when nothing was added. */
  finish: (deletedPaths: string[]) => Promise<BackupMeta | undefined>;
};

/** `isNew`: created during this sync, so nothing can be in it yet. */
type VaultFolder = { id: string; isNew: boolean };

export class GoogleDriveClient {
  /**
   * Also accept a sync folder that belongs to someone else. Only for vaults that already sync: a new vault must
   * never attach itself to a folder that somebody merely shared with this account.
   */
  allowSharedRoot: () => boolean = () => false;
  /** Larger files are not downloaded: a phone would run out of memory and close Obsidian. */
  maxDownloadBytes = Infinity;
  private rootFolderCache?: { name: string; id: string };
  private filesFolderCache?: { rootId: string; id: string };
  /** The index as this device last read or saved it. */
  private knownManifest?: { fileId: string; revision: string; manifest: RemoteManifest };
  /** Folders used in the current sync, so they are not looked up (or created twice) for every single file. */
  private folders = new Map<string, Promise<VaultFolder>>();

  constructor(private auth: GoogleAuth, private queue: RequestQueue) {}

  async test(): Promise<void> {
    await this.requestJson(`${DRIVE_API}/about?fields=user`, "GET");
  }

  async loadRemoteState(folderName: string, vaultId: string): Promise<RemoteState> {
    this.folders.clear();
    const rootFolderId = await this.ensureFolder(folderName);
    const [filesFolderId, manifestFile] = await Promise.all([
      this.ensureFolder("files", rootFolderId),
      this.findChild(rootFolderId, MANIFEST_NAME)
    ]);
    if (!manifestFile) {
      const manifest: RemoteManifest = { version: 1, vaultId, updatedAt: Date.now(), files: {} };
      return { rootFolderId, filesFolderId, manifest, loaded: copyManifest(manifest) };
    }
    const { id, headRevisionId } = manifestFile;
    // A revision never changes, so the index is downloaded only after somebody saved a new one.
    const known = headRevisionId && this.knownManifest?.fileId === id && this.knownManifest.revision === headRevisionId ? this.knownManifest.manifest : undefined;
    const loaded = known ?? await this.downloadManifest(id);
    this.knownManifest = headRevisionId ? { fileId: id, revision: headRevisionId, manifest: loaded } : undefined;
    const manifest = copyManifest(loaded);
    return {
      rootFolderId,
      filesFolderId,
      manifestFileId: id,
      manifest,
      loaded,
      // Read before the content: if the index changes in between, saving notices it and merges once more.
      manifestRevision: headRevisionId
    };
  }

  /**
   * Cheap change marker for the remote index: every save creates a new revision.
   * Lets cloud watch poll with a tiny metadata request instead of downloading the whole index.
   */
  async getManifestMarker(folderName: string): Promise<string | undefined> {
    const rootFolderId = await this.cachedRootFolderId(folderName);
    const manifestFile = await this.findChild(rootFolderId, MANIFEST_NAME, undefined, "files(id,headRevisionId)");
    if (!manifestFile) return undefined;
    return manifestMarker(manifestFile.id, manifestFile.headRevisionId);
  }

  private async cachedRootFolderId(folderName: string): Promise<string> {
    if (this.rootFolderCache?.name === folderName) return this.rootFolderCache.id;
    const id = await this.ensureFolder(folderName);
    this.rootFolderCache = { name: folderName, id };
    return id;
  }

  /** Ids of the plugin's folder and its `files` subfolder, cached for the frequent cloud watch poll. */
  async getVaultFolderIds(folderName: string): Promise<{ rootFolderId: string; filesFolderId: string }> {
    const rootFolderId = await this.cachedRootFolderId(folderName);
    if (this.filesFolderCache?.rootId !== rootFolderId) {
      this.filesFolderCache = { rootId: rootFolderId, id: await this.ensureFolder("files", rootFolderId) };
    }
    return { rootFolderId, filesFolderId: this.filesFolderCache.id };
  }

  /** Files changed anywhere in the user's Drive since `since` (ISO time), newest first. */
  async listFilesChangedSince(since: string, limit = 2000): Promise<DriveFile[]> {
    const files: DriveFile[] = [];
    let pageToken: string | undefined;
    do {
      const query = encodeQuery({
        q: `modifiedTime > '${escapeDriveQuery(since)}' and trashed = false and mimeType != '${FOLDER_MIME}'`,
        fields: "nextPageToken,files(id,name,mimeType,parents,createdTime,modifiedTime,size,headRevisionId)",
        orderBy: "modifiedTime desc",
        pageSize: 200,
        pageToken
      });
      const result = await this.requestJson<DriveList>(`${DRIVE_API}/files?${query}`, "GET");
      files.push(...(result.files ?? []));
      pageToken = result.nextPageToken;
    } while (pageToken && files.length < limit);
    return files;
  }

  async getParentsInfo(fileId: string): Promise<DriveFile> {
    const query = encodeQuery({ fields: "id,name,parents" });
    return this.requestJson<DriveFile>(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?${query}`, "GET");
  }

  /** True when the file no longer exists or is in the Drive trash. */
  async isGone(fileId: string): Promise<boolean> {
    try {
      const file = await this.requestJson<{ trashed?: boolean } | undefined>(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?fields=id,trashed`, "GET");
      return !file || file.trashed === true;
    } catch (error) {
      return (error as { status?: number } | undefined)?.status === 404;
    }
  }

  /** Files directly inside one vault folder (`folderPath` is relative to the `files` folder). */
  async listFolderFiles(folderPath: string, filesFolderId: string): Promise<DriveFile[]> {
    const folderId = await this.ensureFolderPath(folderPath ? folderPath.split("/") : [], filesFolderId);
    const files: DriveFile[] = [];
    let pageToken: string | undefined;
    do {
      const query = encodeQuery({
        q: `'${escapeDriveQuery(folderId)}' in parents and trashed = false`,
        fields: "nextPageToken,files(id,name,mimeType,modifiedTime)",
        pageSize: 1000,
        pageToken
      });
      const result = await this.requestJson<DriveList>(`${DRIVE_API}/files?${query}`, "GET");
      files.push(...(result.files ?? []));
      pageToken = result.nextPageToken;
    } while (pageToken);
    return files;
  }

  /** Always creates a new Drive file, even if one with the same name is already in the folder. */
  async createVaultFile(path: string, content: string | ArrayBuffer, mimeType: string, filesFolderId: string, hash?: string): Promise<DriveFile> {
    const folderId = await this.ensureFolderPath(path.split("/").slice(0, -1), filesFolderId);
    return this.createFile(path.split("/").pop() || path, folderId, content, mimeType, hash);
  }

  async loadRemoteManifest(folderName: string): Promise<RemoteManifest | undefined> {
    const rootFolderId = await this.ensureFolder(folderName);
    const manifestFile = await this.findChild(rootFolderId, MANIFEST_NAME);
    if (!manifestFile) return undefined;
    return this.downloadManifest(manifestFile.id);
  }

  private async downloadManifest(fileId: string, revisionId?: string): Promise<RemoteManifest> {
    return parseManifest(revisionId ? await this.downloadRevision(fileId, revisionId) : await this.downloadFile(fileId));
  }

  /**
   * Saves the index without losing what other devices saved since it was read. Drive cannot refuse an outdated
   * write, so the index is checked right before saving and once more afterwards; anything overwritten is merged back.
   */
  async saveManifest(state: RemoteState): Promise<ManifestSaveResult> {
    const contested = new Set<string>();
    let changedByOthers = false;
    let loaded = state.loaded ?? { ...state.manifest, files: {} };
    const mergeInto = (theirs: RemoteManifest) => {
      const merged = mergeManifests(loaded, state.manifest, theirs);
      for (const path of merged.contested) contested.add(path);
      state.manifest = merged.manifest;
      loaded = copyManifest(theirs);
      changedByOthers = true;
    };
    for (let attempt = 0; ; attempt += 1) {
      if (attempt === MAX_SAVE_ATTEMPTS) throw new Error(t("otherDevicesKeepSavingTheCloud"));
      state.manifest.updatedAt = Date.now();
      if (!state.manifestFileId) {
        const created = await this.createFile(MANIFEST_NAME, state.rootFolderId, manifestJson(state.manifest), "application/json");
        const winner = await this.findChild(state.rootFolderId, MANIFEST_NAME, undefined, `files(${CONTENT_FIELDS})`, "createdTime");
        if (!winner || winner.id === created.id) {
          state.manifestFileId = created.id;
          state.manifestRevision = created.headRevisionId;
          break;
        }
        // Another device created the index at the same moment: everyone keeps the older one.
        await this.trashFile(created.id);
        state.manifestFileId = winner.id;
        state.manifestRevision = undefined;
        continue;
      }
      const fileId = state.manifestFileId;
      const head = await this.getFileInfo(fileId);
      if (!head || head.trashed) throw new Error(t("theCloudIndexDisappearedFromGoogle"));
      if (head.headRevisionId !== state.manifestRevision) {
        mergeInto(await this.downloadManifest(fileId, head.headRevisionId));
        state.manifestRevision = head.headRevisionId;
      }
      const saved = await this.updateContent(fileId, manifestJson(state.manifest), "application/json");
      const overwritten = await this.revisionBefore(fileId, saved.headRevisionId);
      const expected = state.manifestRevision;
      state.manifestRevision = saved.headRevisionId;
      if (overwritten === undefined || overwritten === expected) break;
      mergeInto(await this.downloadManifest(fileId, overwritten));
    }
    state.loaded = copyManifest(state.manifest);
    this.knownManifest = state.manifestRevision ? { fileId: state.manifestFileId, revision: state.manifestRevision, manifest: state.loaded } : undefined;
    for (const fileId of state.trashAfterSave ?? []) {
      // Leftovers only cost space; the index is already saved.
      await this.trashFile(fileId).catch(() => undefined);
    }
    state.trashAfterSave = undefined;
    return { contested: [...contested], changedByOthers };
  }

  /** The revision that was current right before `revisionId`; undefined when Drive no longer knows it. */
  private async revisionBefore(fileId: string, revisionId: string | undefined): Promise<string | undefined> {
    if (!revisionId) return undefined;
    const ids: string[] = [];
    let pageToken: string | undefined;
    do {
      const query = encodeQuery({ fields: "nextPageToken,revisions(id)", pageSize: 1000, pageToken });
      const page = await this.requestJson<{ revisions?: { id: string }[]; nextPageToken?: string }>(
        `${DRIVE_API}/files/${encodeURIComponent(fileId)}/revisions?${query}`, "GET"
      );
      ids.push(...(page.revisions ?? []).map((revision) => revision.id));
      pageToken = page.nextPageToken;
    } while (pageToken);
    const position = ids.indexOf(revisionId);
    return position > 0 ? ids[position - 1] : undefined;
  }

  /** Name, trash state and checksum of a file; undefined when it no longer exists. */
  async getFileInfo(fileId: string): Promise<DriveFile | undefined> {
    try {
      return await this.requestJson<DriveFile>(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?fields=${CONTENT_FIELDS}`, "GET");
    } catch (error) {
      if (googleErrorKind(error) === "missing") return undefined;
      throw error;
    }
  }

  async createManifestSnapshot(state: RemoteState, deviceId: string, deviceName: string): Promise<RemoteSnapshotMeta> {
    const snapshotsFolderId = await this.ensureFolder(SNAPSHOTS_FOLDER_NAME, state.rootFolderId);
    const createdAt = Date.now();
    const id = `${createdAt}-${deviceId.slice(0, 8)}`;
    const safeName = deviceName.replace(/[^a-z0-9_-]+/gi, "-").replace(/^-+|-+$/g, "") || "device";
    const name = `${new Date(createdAt).toISOString().replace(/[:.]/g, "-")}-${safeName}.json`;
    const snapshotManifest: RemoteManifest = {
      ...state.manifest,
      snapshots: state.manifest.snapshots ?? []
    };
    const created = await this.createFile(name, snapshotsFolderId, JSON.stringify(snapshotManifest, null, 2), "application/json");
    const snapshot: RemoteSnapshotMeta = {
      id,
      name,
      fileId: created.id,
      createdAt,
      createdByDeviceId: deviceId,
      createdByDeviceName: deviceName
    };
    const allSnapshots = [snapshot, ...(state.manifest.snapshots ?? [])];
    state.manifest.snapshots = allSnapshots.slice(0, MAX_SNAPSHOTS);
    state.trashAfterSave = [...(state.trashAfterSave ?? []), ...allSnapshots.slice(MAX_SNAPSHOTS).map((old) => old.fileId)];
    return snapshot;
  }

  async createBackup(
    state: RemoteState,
    filesToBackUp: Record<string, BackupFileSource>,
    deletedPaths: string[],
    deviceId: string,
    deviceName: string,
    maxBackups: number,
    onFileDone?: (path: string) => void
  ): Promise<BackupMeta | undefined> {
    const writer = this.openBackup(state, { deviceId, deviceName, maxBackups });
    for (const [path, source] of Object.entries(filesToBackUp)) {
      await writer.add(path, source);
      onFileDone?.(path);
    }
    return writer.finish(deletedPaths);
  }

  /** Automatic backup, or a manual one when `label` is given. Nothing is created until the first file is added. */
  openBackup(state: RemoteState, options: { deviceId: string; deviceName: string; maxBackups: number; label?: string }): BackupWriter {
    const { deviceId, deviceName, maxBackups, label } = options;
    const kind = label === undefined ? "auto" : "manual";
    const createdAt = Date.now();
    const id = `${createdAt}-${deviceId.slice(0, 8)}`;
    const name = [
      new Date(createdAt).toISOString().replace(/[:.]/g, "-"),
      ...(label === undefined ? [] : [this.safeName(label) || "manual-backup"]),
      this.safeName(deviceName) || "device"
    ].join("-");
    const changedFiles: BackupData["changedFiles"] = {};
    let folder: Promise<string> | undefined;
    const openFolder = () => {
      folder ??= this.ensureFolder(label === undefined ? BACKUPS_FOLDER_NAME : MANUAL_BACKUPS_FOLDER_NAME, state.rootFolderId)
        .then((parent) => this.ensureFolder(name, parent))
        .catch((error) => {
          folder = undefined;
          throw error;
        });
      return folder;
    };
    return {
      has: (path) => path in changedFiles,
      add: async (path, source) => {
        const created = await this.createFile(this.backupContentName(path), await openFolder(), source.content, source.mimeType, source.hash);
        changedFiles[path] = { driveFileId: created.id, hash: source.hash, size: source.size, mtime: source.mtime };
      },
      finish: async (deletedPaths) => {
        const changedCount = Object.keys(changedFiles).length;
        if (changedCount === 0 && deletedPaths.length === 0) return undefined;
        const folderId = await openFolder();
        const data: BackupData = {
          v: 1, id, createdAt, deviceName, ...(label === undefined ? {} : { label }), kind, snapshotFiles: true, changedFiles, deletedPaths
        };
        const created = await this.createFile(`${name}.json`, folderId, JSON.stringify(data, null, 2), "application/json");
        const meta: BackupMeta = {
          id, fileId: created.id, folderId, name: `${name}.json`, ...(label === undefined ? {} : { label }), kind, createdAt, deviceName,
          changedCount, deletedCount: deletedPaths.length
        };
        if (kind === "manual") {
          state.manifest.manualBackups = [meta, ...(state.manifest.manualBackups ?? [])];
          return meta;
        }
        const allBackups = [meta, ...(state.manifest.backups ?? [])];
        state.manifest.backups = allBackups.slice(0, maxBackups);
        state.trashAfterSave = [...(state.trashAfterSave ?? []), ...allBackups.slice(maxBackups).map((old) => old.folderId ?? old.fileId)];
        return meta;
      }
    };
  }

  private backupContentName(path: string): string {
    const safe = this.safeName(path).replace(/^-+|-+$/g, "") || "file";
    return safe.length > 160 ? safe.slice(-160) : safe;
  }

  private safeName(value: string): string {
    return value.replace(/[^a-z0-9._-]+/gi, "-").replace(/^-+|-+$/g, "");
  }

  async loadBackupData(fileId: string): Promise<BackupData> {
    return this.downloadJson<BackupData>(fileId);
  }

  async downloadFile(fileId: string, size = 0): Promise<ArrayBuffer> {
    if (size > this.maxDownloadBytes) throw new Error(t("theFileIsTooLargeFor"));
    const response = await this.call("download", { url: `${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`, method: "GET" }, { bytes: size });
    return response.arrayBuffer;
  }

  /** An earlier version of a file; Drive keeps them for about 30 days. */
  async downloadRevision(fileId: string, revisionId: string, size = 0): Promise<ArrayBuffer> {
    if (size > this.maxDownloadBytes) throw new Error(t("theFileIsTooLargeFor"));
    const url = `${DRIVE_API}/files/${encodeURIComponent(fileId)}/revisions/${encodeURIComponent(revisionId)}?alt=media`;
    const response = await this.call("download-version", { url, method: "GET" }, { bytes: size });
    return response.arrayBuffer;
  }

  async uploadVaultFile(
    path: string, content: string | ArrayBuffer, mimeType: string, filesFolderId: string, existingId?: string, checks: UploadChecks = {}
  ): Promise<DriveFile> {
    if (existingId) {
      try {
        const updated = await this.updateContent(existingId, content, mimeType, checks.hash);
        // Someone put the file into the Drive trash, where it would vanish after 30 days: store it anew instead.
        if (!updated.trashed) return updated;
      } catch (error) {
        if (googleErrorKind(error) !== "missing") throw error;
      }
    }
    try {
      const created = await this.storeInFolder(path, content, mimeType, filesFolderId, checks);
      if (!created.trashed) return created;
    } catch (error) {
      if (googleErrorKind(error) !== "missing") throw error;
    }
    // The folder was deleted on Google Drive during this sync: look it up again.
    this.folders.clear();
    return this.storeInFolder(path, content, mimeType, filesFolderId, checks);
  }

  private async storeInFolder(path: string, content: string | ArrayBuffer, mimeType: string, filesFolderId: string, checks: UploadChecks): Promise<DriveFile> {
    const { id: parentId, isNew } = await this.vaultFolder(path.split("/").slice(0, -1), filesFolderId);
    const name = path.split("/").pop() || path;
    if (isNew) return this.createFile(name, parentId, content, mimeType, checks.hash);
    // Reuse a same-named file already in the folder (e.g. left by an interrupted sync) instead of creating a duplicate.
    const existing = await this.findChild(parentId, name);
    if (existing && existing.name === name && existing.mimeType !== FOLDER_MIME && !checks.isUsed?.(existing.id)) {
      return this.updateContent(existing.id, content, mimeType, checks.hash);
    }
    return this.createFile(name, parentId, content, mimeType, checks.hash);
  }

  async listVaultFiles(filesFolderId: string): Promise<DriveVaultFile[]> {
    const files: DriveVaultFile[] = [];
    await this.collectVaultFiles(filesFolderId, "", files);
    return files;
  }

  async renameVaultFile(fileId: string, newPath: string, filesFolderId: string): Promise<DriveFile> {
    const parentId = await this.ensureFolderPath(newPath.split("/").slice(0, -1), filesFolderId);
    const name = newPath.split("/").pop() || newPath;
    const current = await this.requestJson<DriveFile>(
      `${DRIVE_API}/files/${encodeURIComponent(fileId)}?fields=id,name,parents`,
      "GET"
    );
    const removeParents = (current.parents ?? []).filter((id) => id !== parentId).join(",");
    const query = encodeQuery({
      fields: "id,name,modifiedTime,size,headRevisionId,parents",
      addParents: parentId,
      removeParents: removeParents || undefined
    });
    return this.requestJson<DriveFile>(
      `${DRIVE_API}/files/${encodeURIComponent(fileId)}?${query}`,
      "PATCH",
      { name }
    );
  }

  async trashFile(fileId: string): Promise<void> {
    await this.requestJson(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?fields=id,trashed`, "PATCH", { trashed: true });
  }

  private async ensureFolderPath(parts: string[], rootId: string): Promise<string> {
    return (await this.vaultFolder(parts, rootId)).id;
  }

  private async vaultFolder(parts: string[], rootId: string): Promise<VaultFolder> {
    let folder: VaultFolder = { id: rootId, isNew: false };
    for (const part of parts.filter(Boolean)) {
      const parent = folder;
      const key = `${parent.id}/${part}`;
      let found = this.folders.get(key);
      if (!found) {
        found = this.findOrCreateFolder(part, parent);
        this.folders.set(key, found);
        found.catch(() => this.folders.delete(key));
      }
      folder = await found;
    }
    return folder;
  }

  private async findOrCreateFolder(name: string, parent: VaultFolder): Promise<VaultFolder> {
    const existing = parent.isNew ? undefined : await this.findChild(parent.id, name, FOLDER_MIME);
    return existing ? { id: existing.id, isNew: false } : { id: await this.createFolder(name, parent.id), isNew: true };
  }

  private async ensureFolder(name: string, parentId?: string): Promise<string> {
    const existing = await this.findChild(parentId, name, FOLDER_MIME);
    return existing ? existing.id : this.createFolder(name, parentId);
  }

  private async createFolder(name: string, parentId?: string): Promise<string> {
    const metadata: Record<string, unknown> = { name, mimeType: FOLDER_MIME };
    if (parentId) metadata.parents = [parentId];
    const created = await this.requestJson<DriveFile>(`${DRIVE_API}/files?fields=id,name,mimeType`, "POST", metadata);
    return created.id;
  }

  private async findChild(
    parentId: string | undefined,
    name: string,
    mimeType?: string,
    fields = "files(id,name,mimeType,modifiedTime,size,headRevisionId)",
    // With several same-named items every device must pick the same one: the first folder, the newest file.
    orderBy = mimeType === FOLDER_MIME ? "createdTime" : "modifiedTime desc"
  ): Promise<DriveFile | undefined> {
    const clauses = [`name = '${escapeDriveQuery(name)}'`, "trashed = false"];
    if (parentId) clauses.push(`'${parentId}' in parents`);
    else if (!this.allowSharedRoot()) clauses.push("'me' in owners");
    if (mimeType) clauses.push(`mimeType = '${mimeType}'`);
    const query = encodeQuery({
      q: clauses.join(" and "),
      fields,
      orderBy,
      pageSize: 1
    });
    const result = await this.requestJson<DriveList>(`${DRIVE_API}/files?${query}`, "GET");
    return result.files?.[0];
  }

  private async collectVaultFiles(parentId: string, parentPath: string, output: DriveVaultFile[]): Promise<void> {
    for (const child of await this.listChildren(parentId)) {
      const path = parentPath ? `${parentPath}/${child.name}` : child.name;
      if (child.mimeType === FOLDER_MIME) {
        await this.collectVaultFiles(child.id, path, output);
      } else {
        output.push({
          id: child.id,
          path,
          name: child.name,
          mimeType: child.mimeType,
          modifiedTime: child.modifiedTime,
          size: child.size,
          headRevisionId: child.headRevisionId
        });
      }
    }
  }

  private async listChildren(parentId: string): Promise<DriveFile[]> {
    const files: DriveFile[] = [];
    let pageToken: string | undefined;
    do {
      const query = encodeQuery({
        q: `'${escapeDriveQuery(parentId)}' in parents and trashed = false`,
        fields: "nextPageToken,files(id,name,mimeType,modifiedTime,size,headRevisionId)",
        pageSize: 1000,
        pageToken
      });
      const result = await this.requestJson<DriveList>(`${DRIVE_API}/files?${query}`, "GET");
      files.push(...(result.files ?? []));
      pageToken = result.nextPageToken;
    } while (pageToken);
    return files;
  }

  private async downloadJson<T>(fileId: string): Promise<T> {
    const data = await this.downloadFile(fileId);
    return JSON.parse(new TextDecoder().decode(data)) as T;
  }

  private async requestJson<T>(url: string, method: string, body?: unknown): Promise<T> {
    const response = await this.call("request", {
      url,
      method,
      ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {})
    });
    return response.json as T;
  }

  private async createFile(name: string, parentId: string, content: string | ArrayBuffer, mimeType: string, hash?: string): Promise<DriveFile> {
    const response = await this.call("upload", {
      url: `${UPLOAD_API}/files?uploadType=multipart&fields=${CONTENT_FIELDS}`,
      method: "POST",
      headers: { "Content-Type": `multipart/related; boundary=${BOUNDARY}` },
      body: multipartBody({ name, parents: [parentId] }, content, mimeType)
    }, { bytes: byteSize(content), retryTimeout: false });
    return this.checkReceived(response.json as DriveFile, hash);
  }

  async updateContent(fileId: string, content: string | ArrayBuffer, mimeType: string, hash?: string): Promise<DriveFile> {
    const response = await this.call("upload", {
      url: `${UPLOAD_API}/files/${encodeURIComponent(fileId)}?uploadType=media&fields=${CONTENT_FIELDS}`,
      method: "PATCH",
      headers: { "Content-Type": mimeType },
      body: content
    }, { bytes: byteSize(content) });
    return this.checkReceived(response.json as DriveFile, hash);
  }

  private checkReceived(file: DriveFile, hash: string | undefined): DriveFile {
    if (hash && file.sha256Checksum && file.sha256Checksum !== hash) {
      throw new Error(t("theFileArrivedOnGoogleDrive"));
    }
    return file;
  }

  /** Every request to Google goes through here: one place for the sign-in, retries and understandable errors. */
  private call(action: string, options: RequestUrlParam, limits?: GoogleRequestLimits): Promise<RequestUrlResponse> {
    return this.queue.run(async () => {
      const send = (token: string) => requestGoogleUrl({
        ...options,
        headers: { ...options.headers, Authorization: `Bearer ${token}` },
        throw: false
      }, limits);
      let response = await send(await this.auth.getValidAccessToken());
      // The access may have been withdrawn early (or this device's clock is wrong): one fresh token settles it.
      if (response.status === 401) response = await send(await this.auth.renewAccessToken());
      if (response.status < 200 || response.status >= 300) throw googleApiError(response, action);
      return response;
    });
  }
}

const BOUNDARY = "drive_vault_sync_boundary";

function multipartBody(metadata: Record<string, unknown>, content: string | ArrayBuffer, mimeType: string): ArrayBuffer {
  const encoder = new TextEncoder();
  const head = encoder.encode(`--${BOUNDARY}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${BOUNDARY}\r\nContent-Type: ${mimeType}\r\n\r\n`);
  const media = typeof content === "string" ? encoder.encode(content) : new Uint8Array(content);
  const tail = encoder.encode(`\r\n--${BOUNDARY}--`);
  const bytes = new Uint8Array(head.byteLength + media.byteLength + tail.byteLength);
  bytes.set(head, 0);
  bytes.set(media, head.byteLength);
  bytes.set(tail, head.byteLength + media.byteLength);
  return bytes.buffer;
}

function escapeDriveQuery(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

function manifestJson(manifest: RemoteManifest): string {
  return JSON.stringify(manifest);
}

export function manifestMarker(fileId: string, revision: string | undefined): string {
  return `${fileId}:${revision ?? ""}`;
}
