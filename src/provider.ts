import { GoogleDriveClient, manifestMarker } from "./drive";
import { googleErrorKind } from "./googleRequest";
import { LocalFile, ManifestSaveResult, RemoteFile, RemoteFileMeta, RemoteState } from "./types";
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

/** The files of this vault on Google Drive together with the cloud index that describes them. */
export class GoogleDriveProvider {
  private state?: RemoteState;

  constructor(
    private drive: GoogleDriveClient,
    private folderName: () => string,
    private vaultId: () => string,
    private deviceId: () => string,
    private deviceName: () => string
  ) {}

  /** Reads the index. Everything else works on this copy until `save`. */
  async prepare(): Promise<RemoteState> {
    this.state = await this.drive.loadRemoteState(this.folderName(), this.vaultId());
    return this.state;
  }

  async save(): Promise<ManifestSaveResult> {
    const result = (await this.drive.saveManifest(this.current())) as ManifestSaveResult | undefined;
    return result ?? { contested: [], changedByOthers: false };
  }

  /** Changes whenever any device saves the index; compared with GoogleDriveClient.getManifestMarker. */
  marker(): string | undefined {
    return this.state?.manifestFileId && manifestMarker(this.state.manifestFileId, this.state.manifestRevision);
  }

  private current(): RemoteState {
    if (!this.state) throw new Error(t("theSyncDidNotStartProperly"));
    return this.state;
  }

  private get files(): Record<string, RemoteFileMeta> {
    return this.current().manifest.files;
  }

  /** Entries are replaced, never edited: other code compares them by reference to see what changed. */
  private setEntry(entry: Omit<RemoteFileMeta, "updatedAt" | "deviceId" | "deviceName">): void {
    this.files[entry.path] = { ...entry, updatedAt: Date.now(), deviceId: this.deviceId(), deviceName: this.deviceName() };
  }

  async upload({ path, content, hash, size, mtime }: LocalFile): Promise<void> {
    const { files } = this;
    const known = files[path]?.deleted ? undefined : files[path]?.driveFileId;
    const isUsed = (id: string) => Object.values(files).some((other) => !other.deleted && other.driveFileId === id);
    const stored = await this.drive.uploadVaultFile(path, content, mimeType(path, content), this.current().filesFolderId, known, { hash, isUsed });
    this.setEntry({ path, driveFileId: stored.id, hash, size, mtime, revision: stored.headRevisionId, deleted: false });
  }

  async delete(path: string): Promise<void> {
    const entry = this.files[path];
    if (entry) this.setEntry({ ...entry, deleted: true, deletedAt: Date.now() });
  }

  async rename(oldPath: string, newPath: string): Promise<void> {
    const entry = this.files[oldPath];
    if (!entry || entry.deleted) throw new Error(t("isNoLongerInTheCloud2", { oldPath }));
    const moved = await this.drive.renameVaultFile(entry.driveFileId, newPath, this.current().filesFolderId);
    // Moving a file does not change its content. The newest revision may be another device's upload the index does not know yet.
    this.setEntry({ ...entry, path: newPath, driveFileId: moved.id, revision: entry.revision ?? moved.headRevisionId });
    await this.delete(oldPath);
  }

  /**
   * The content the index describes, verified byte for byte.
   * @param lastSyncedHash What this device uploaded or downloaded last; see OutdatedIndexEntry.
   */
  async download(path: string, lastSyncedHash?: string | null): Promise<RemoteFile> {
    const entry = this.files[path];
    if (!entry?.driveFileId || entry.deleted) throw new Error(t("isNoLongerInTheCloud", { path }));
    const data = await this.drive.downloadFile(entry.driveFileId, entry.size);
    const received = await sha256Hex(data);
    const asIndexed = received === entry.hash ? data : await this.settleMismatch(entry, data, received, lastSyncedHash);
    return { path, content: contentFor(path, asIndexed) };
  }

  /** The file on Drive is not the one in the index. */
  private async settleMismatch(entry: RemoteFileMeta, data: ArrayBuffer, received: string, lastSyncedHash?: string | null): Promise<ArrayBuffer> {
    const { path } = entry;
    const adopt = () => {
      this.files[path] = { ...entry, hash: received, size: data.byteLength, updatedAt: Date.now() };
      return data;
    };
    // Versions up to 1.3.4 hashed text after decoding it, which differs for files that are not clean UTF-8.
    if (isLikelyText(path) && await sha256Hex(new TextDecoder().decode(data)) === entry.hash) return adopt();
    if (lastSyncedHash && received === lastSyncedHash) throw new OutdatedIndexEntry(path);

    // Another device is uploading right now, or stopped halfway.
    const indexed = await this.downloadVersion(entry.driveFileId, entry.revision, entry.hash, entry.size);
    const info = await this.drive.getFileInfo(entry.driveFileId);
    if (indexed) {
      if (info?.modifiedTime && Date.now() - Date.parse(info.modifiedTime) > HEAL_AFTER_MS) await this.putBack(entry, indexed);
      return indexed;
    }
    if (info?.sha256Checksum === received) return adopt();
    throw new Error(t("theDownloadWasDamagedOnThe"));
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

  /** Makes the indexed version current again, before Drive forgets old versions. */
  private async putBack(entry: RemoteFileMeta, data: ArrayBuffer): Promise<void> {
    try {
      const saved = await this.drive.updateContent(entry.driveFileId, data, mimeType(entry.path, contentFor(entry.path, data)), entry.hash);
      this.files[entry.path] = { ...entry, revision: saved.headRevisionId, updatedAt: Date.now() };
    } catch {
      // Not urgent: this device has the right content, and the next one to notice tries again.
    }
  }
}

/** Google Drive shows files of a text type in its preview. */
export function mimeType(path: string, content: string | ArrayBuffer): string {
  if (typeof content !== "string") return "application/octet-stream";
  const type = path.endsWith(".md") ? "text/markdown" : path.endsWith(".json") ? "application/json" : "text/plain";
  return `${type}; charset=utf-8`;
}
