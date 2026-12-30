import { GoogleDriveClient, manifestMarker } from "./drive";
import { googleErrorKind } from "./googleRequest";
import { LocalFile, ManifestSaveResult, RemoteChange, RemoteFile, RemoteFileMeta, RemoteMetadata, RemoteState } from "./types";
import { contentFor, isLikelyText, sha256Hex } from "./utils";
import { t } from "./strings";

/** Thrown when the index turned out to be older than the file this device uploaded last. */
export class OutdatedIndexEntry extends Error {
  constructor(path: string) {
    super(t("theCloudIndexDoesNotKnow", { path }));
    this.name = "OutdatedIndexEntry";
  }
}

/** A mismatch younger than this may just be another device in the middle of its sync. */
const HEAL_AFTER_MS = 10 * 60 * 1000;

export interface SyncProvider {
  listChanges(): Promise<RemoteChange[]>;
  upload(file: LocalFile): Promise<void>;
  download(path: string): Promise<RemoteFile>;
  delete(path: string): Promise<void>;
  getMetadata(path: string): Promise<RemoteMetadata | null>;
}

export class GoogleDriveProvider implements SyncProvider {
  private state?: RemoteState;

  constructor(
    private drive: GoogleDriveClient,
    private getRemoteFolderName: () => string,
    private getVaultId: () => string,
    private getDeviceId: () => string,
    private getDeviceName: () => string
  ) {}

  async prepare(): Promise<RemoteState> {
    this.state = await this.drive.loadRemoteState(this.getRemoteFolderName(), this.getVaultId());
    return this.state;
  }

  getState(): RemoteState {
    if (!this.state) throw new Error(t("theSyncDidNotStartProperly"));
    return this.state;
  }

  async save(): Promise<ManifestSaveResult> {
    const result = (await this.drive.saveManifest(this.getState())) as ManifestSaveResult | undefined;
    return result ?? { contested: [], changedByOthers: false };
  }

  async listChanges(): Promise<RemoteChange[]> {
    const state = this.getState();
    return Object.values(state.manifest.files).map((file) => ({
      path: file.path,
      fileId: file.driveFileId,
      hash: file.deleted ? null : file.hash,
      size: file.size,
      modifiedTime: file.mtime ?? file.updatedAt ?? null,
      revision: file.revision,
      deleted: file.deleted,
      deviceId: file.deviceId
    }));
  }

  async upload(file: LocalFile): Promise<void> {
    const state = this.getState();
    const existing = state.manifest.files[file.path];
    const uploaded = await this.drive.uploadVaultFile(
      file.path,
      file.content,
      mimeType(file.path, file.isText),
      state.filesFolderId,
      existing?.deleted ? undefined : existing?.driveFileId,
      { hash: file.hash, isUsed: (id) => Object.values(state.manifest.files).some((other) => !other.deleted && other.driveFileId === id) }
    );
    state.manifest.files[file.path] = {
      path: file.path,
      driveFileId: uploaded.id,
      hash: file.hash,
      size: file.size,
      mtime: file.mtime,
      revision: uploaded.headRevisionId,
      deleted: false,
      updatedAt: Date.now(),
      deviceId: this.getDeviceId(),
      deviceName: this.getDeviceName()
    };
  }

  /**
   * The content the index describes, verified byte for byte.
   * @param lastSyncedHash What this device uploaded or downloaded last; see OutdatedIndexEntry.
   */
  async download(path: string, lastSyncedHash?: string | null): Promise<RemoteFile> {
    const entry = this.getState().manifest.files[path];
    if (!entry || !entry.driveFileId || entry.deleted) throw new Error(t("isNoLongerInTheCloud", { path }));
    const data = await this.downloadVerified(path, entry, lastSyncedHash);
    const current = this.getState().manifest.files[path] ?? entry;
    const metadata = await this.getMetadata(path);
    const content = contentFor(path, data);
    return { ...metadata, path, hash: current.hash, modifiedTime: metadata?.modifiedTime ?? null, deleted: false, content, isText: typeof content === "string" };
  }

  private async downloadVerified(path: string, entry: RemoteFileMeta, lastSyncedHash?: string | null): Promise<ArrayBuffer> {
    const data = await this.drive.downloadFile(entry.driveFileId, entry.size);
    const received = await sha256Hex(data);
    if (received === entry.hash) return data;
    // Versions up to 1.3.4 hashed text after decoding it, which differs for files that are not clean UTF-8.
    if (isLikelyText(path) && await sha256Hex(new TextDecoder().decode(data)) === entry.hash) return this.adopt(path, entry, data, received);
    if (lastSyncedHash && received === lastSyncedHash) throw new OutdatedIndexEntry(path);

    // The file on Drive is not the one in the index: another device is uploading right now, or stopped halfway.
    const indexed = await this.downloadIndexedRevision(entry);
    const info = await this.drive.getFileInfo(entry.driveFileId);
    if (indexed) {
      if (info?.modifiedTime && Date.now() - Date.parse(info.modifiedTime) > HEAL_AFTER_MS) await this.putBack(path, entry, indexed);
      return indexed;
    }
    if (info?.sha256Checksum === received) return this.adopt(path, entry, data, received);
    throw new Error(t("theDownloadWasDamagedOnThe"));
  }

  /** Changes whenever any device saves the index; compared with GoogleDriveClient.getManifestMarker. */
  marker(): string | undefined {
    return this.state?.manifestFileId && manifestMarker(this.state.manifestFileId, this.state.manifestRevision);
  }

  private async downloadIndexedRevision(entry: RemoteFileMeta): Promise<ArrayBuffer | undefined> {
    return this.downloadVersion(entry.driveFileId, entry.revision, entry.hash, entry.size);
  }

  /** An earlier version of a file, if Drive still has it and it is exactly the expected one. */
  async downloadVersion(fileId: string, revision: string | undefined, hash: string, size?: number): Promise<ArrayBuffer | undefined> {
    if (!revision) return undefined;
    try {
      const data = await this.drive.downloadRevision(fileId, revision, size);
      return await sha256Hex(data) === hash ? data : undefined;
    } catch (error) {
      if (googleErrorKind(error) === "missing" || googleErrorKind(error) === "access") return undefined;
      throw error;
    }
  }

  /** The file's real content becomes what the index says. */
  private adopt(path: string, entry: RemoteFileMeta, data: ArrayBuffer, hash: string): ArrayBuffer {
    this.getState().manifest.files[path] = { ...entry, hash, size: data.byteLength, updatedAt: Date.now() };
    return data;
  }

  /** Makes the indexed version current again, before Drive forgets old versions. */
  private async putBack(path: string, entry: RemoteFileMeta, data: ArrayBuffer): Promise<void> {
    try {
      const saved = await this.drive.updateContent(entry.driveFileId, data, mimeType(path, isLikelyText(path)), entry.hash);
      this.getState().manifest.files[path] = { ...entry, revision: saved.headRevisionId, updatedAt: Date.now() };
    } catch {
      // Not urgent: this device has the right content, and the next one to notice tries again.
    }
  }

  async delete(path: string): Promise<void> {
    const state = this.getState();
    const remote = state.manifest.files[path];
    if (!remote) return;
    state.manifest.files[path] = {
      ...remote,
      deleted: true,
      deletedAt: Date.now(),
      updatedAt: Date.now(),
      deviceId: this.getDeviceId(),
      deviceName: this.getDeviceName()
    };
  }

  async rename(oldPath: string, newPath: string): Promise<void> {
    const state = this.getState();
    const remote = state.manifest.files[oldPath];
    if (!remote || remote.deleted) throw new Error(t("isNoLongerInTheCloud2", { oldPath }));
    const renamed = await this.drive.renameVaultFile(remote.driveFileId, newPath, state.filesFolderId);
    state.manifest.files[newPath] = {
      ...remote,
      path: newPath,
      driveFileId: renamed.id,
      // Moving a file does not change its content. The newest revision may be another device's upload the index does not know yet.
      revision: remote.revision ?? renamed.headRevisionId,
      updatedAt: Date.now(),
      deviceId: this.getDeviceId(),
      deviceName: this.getDeviceName(),
      deleted: false
    };
    state.manifest.files[oldPath] = {
      ...remote,
      deleted: true,
      deletedAt: Date.now(),
      updatedAt: Date.now(),
      deviceId: this.getDeviceId(),
      deviceName: this.getDeviceName()
    };
  }

  async getMetadata(path: string): Promise<RemoteMetadata | null> {
    const file = this.getState().manifest.files[path];
    if (!file) return null;
    return {
      path: file.path,
      fileId: file.driveFileId,
      hash: file.deleted ? null : file.hash,
      size: file.size,
      modifiedTime: file.mtime ?? file.updatedAt ?? null,
      revision: file.revision,
      deleted: file.deleted,
      deviceId: file.deviceId
    };
  }
}

export function mimeType(path: string, isText: boolean): string {
  if (!isText) return "application/octet-stream";
  if (path.endsWith(".md")) return "text/markdown; charset=utf-8";
  if (path.endsWith(".json")) return "application/json; charset=utf-8";
  return "text/plain; charset=utf-8";
}
