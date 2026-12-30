import { baseHashOf } from "./plan";
import { LocalFileMeta, LocalSyncManifest, RemoteFileMeta, SyncIndexEntry, SyncRecord } from "./types";
import { byteSize, sha256Hex, unique } from "./utils";

type Index = Record<string, SyncIndexEntry>;
type Records = Record<string, SyncRecord>;

/** Longer notes are not combined automatically, so their text is not kept either. */
export const MAX_SNAPSHOT_BYTES = 1024 * 1024;

/** Characters; enough for several hundred ordinary notes. */
const SNAPSHOT_BUDGET = 2_000_000;

export const isMergeablePath = (path: string): boolean => /\.md$/i.test(path);

/**
 * What this device knows about the last sync of every file. An operation works on its own copy, which is saved only
 * after the cloud index: if that fails, the old one still describes the last completed sync. Entries are replaced and
 * never edited, so comparing references is enough to see what changed.
 */
export class SyncMemory {
  private constructor(readonly index: Index, readonly records: Records, private deviceId: string) {}

  static empty(deviceId: string): SyncMemory {
    return new SyncMemory({}, {}, deviceId);
  }

  static open(index: Index, manifest: LocalSyncManifest | undefined, deviceId: string): SyncMemory {
    const memory = new SyncMemory({ ...index }, { ...manifest?.records }, deviceId);
    // The first versions of the plugin kept only the index.
    if (!manifest) for (const entry of Object.values(index)) memory.record(entry.path, { fileId: entry.lastSyncedRemoteId, hash: entry.lastSyncedHash, at: entry.lastSyncedAt, deleted: entry.deleted });
    return memory;
  }

  /** The content both sides had after the last sync; null when there was none. */
  baseHash(path: string): string | null {
    return baseHashOf({ entry: this.index[path], record: this.records[path] });
  }

  paths(): string[] {
    return unique([...Object.keys(this.index), ...Object.keys(this.records)]);
  }

  /** Files this device has synced and not deleted since. */
  livePaths(): string[] {
    return this.paths().filter((path) => this.baseHash(path) !== null);
  }

  /** Both sides hold the same version now. `content` is needed to combine later edits; without it Drive is asked for the text. */
  async synced(path: string, local: Omit<LocalFileMeta, "path">, remote: RemoteFileMeta | undefined, content?: string | ArrayBuffer): Promise<void> {
    const entry: SyncIndexEntry = {
      path, lastSyncedHash: local.hash, lastSyncedRemoteId: remote?.driveFileId, lastSyncedRemoteRevision: remote?.revision, lastSyncedAt: Date.now(), deleted: false
    };
    if (typeof content === "string" && isMergeablePath(path) && byteSize(content) <= MAX_SNAPSHOT_BYTES) {
      entry.baseSnapshot = content;
      entry.baseSnapshotHash = await sha256Hex(content);
    }
    this.index[path] = entry;
    this.seen(path, local, remote);
  }

  /** The content is the known one; only the Drive revision may be new. False when this is a different file. */
  confirm(path: string, local: LocalFileMeta, remote: RemoteFileMeta): boolean {
    const entry = this.index[path];
    if (entry?.lastSyncedHash !== local.hash || entry.lastSyncedRemoteId !== remote.driveFileId) return false;
    this.index[path] = { ...entry, path, lastSyncedRemoteRevision: remote.revision, deleted: false, excluded: undefined };
    this.seen(path, local, remote);
    return true;
  }

  /** Remembers time and size of the local file, so the next scan does not read it again. */
  seen(path: string, local: Omit<LocalFileMeta, "path">, remote: RemoteFileMeta | undefined): void {
    const known = this.records[path];
    if (known && !known.deleted && known.lastLocalModified === local.mtime && known.lastLocalSize === local.size
      && known.lastKnownLocalHash === local.hash && known.remoteUpdatedAt === remote?.updatedAt && known.fileId === remote?.driveFileId) return;
    this.record(path, {
      fileId: remote?.driveFileId, hash: local.hash, remoteHash: remote?.hash, updatedAt: remote?.updatedAt,
      remoteModified: remote?.mtime ?? remote?.updatedAt, modified: local.mtime, size: local.size
    });
  }

  deleted(path: string, remote?: RemoteFileMeta): void {
    const known = this.records[path];
    this.index[path] = { ...(this.index[path] ?? { path, lastSyncedHash: "" }), deleted: true, lastSyncedAt: Date.now() };
    this.record(path, {
      deleted: true, fileId: remote?.driveFileId, updatedAt: known?.remoteUpdatedAt, remoteModified: remote?.mtime ?? remote?.updatedAt
    });
  }

  private record(path: string, now: {
    hash?: string; remoteHash?: string; fileId?: string; updatedAt?: number; remoteModified?: number; modified?: number; size?: number; at?: number; deleted?: boolean;
  }): void {
    const before = this.records[path];
    const hash = now.deleted ? null : now.hash ?? null;
    this.records[path] = {
      path,
      deviceId: this.deviceId,
      fileId: now.fileId ?? before?.fileId,
      deleted: now.deleted === true,
      lastSyncTime: now.at ?? Date.now(),
      lastKnownRemoteHash: now.deleted ? null : now.remoteHash ?? hash,
      lastKnownLocalHash: hash,
      remoteUpdatedAt: now.updatedAt,
      lastRemoteModified: now.remoteModified ?? before?.lastRemoteModified ?? null,
      lastLocalModified: now.modified ?? before?.lastLocalModified ?? null,
      lastLocalSize: now.deleted ? null : now.size ?? before?.lastLocalSize ?? null
    };
  }

  /** Nothing is left of this file on either side. */
  forget(path: string): void {
    delete this.index[path];
    delete this.records[path];
  }

  /** The file continues under a new name, with its history. */
  move(from: string, to: string, remote?: RemoteFileMeta): void {
    if (this.index[from]) this.index[to] = { ...this.index[from], path: to };
    if (this.records[from]) this.records[to] = { ...this.records[from], path: to };
    this.deleted(from, remote);
  }

  /** Remembers which synced files are left out now: once included again, they are not mistaken for deleted ones. */
  exclude(isIgnored: (path: string) => boolean): void {
    for (const [path, entry] of Object.entries(this.index)) {
      if (!entry.excluded && !entry.deleted && isIgnored(path)) this.index[path] = { ...entry, excluded: true };
    }
  }

  /** Goes back to what was known about a file before this operation. */
  undo(path: string, index: Index, records: Records): void {
    this.forget(path);
    if (index[path]) this.index[path] = index[path];
    if (records[path]) this.records[path] = records[path];
  }

  /** What has to be saved; undefined for a part that is the same as before. */
  changes(index: Index, manifest: LocalSyncManifest | undefined): { index?: Index; manifest?: LocalSyncManifest } {
    const trimmed = trimSnapshots(this.index, this.records);
    return {
      index: sameEntries(trimmed, index) ? undefined : trimmed,
      manifest: manifest && sameEntries(this.records, manifest.records)
        ? undefined
        : { version: 1, deviceId: this.deviceId, updatedAt: Date.now(), records: this.records }
    };
  }
}

function sameEntries<T>(a: Record<string, T>, b: Record<string, T>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

/**
 * Keeps the last synced text only for the most recently edited notes. It is needed when a note was changed on two
 * devices, and for the others Google Drive still has it as an earlier version. Without this limit the plugin's data
 * file would hold a copy of the whole vault. Returns `index` itself when nothing was dropped.
 */
export function trimSnapshots(
  index: Index, records: Records | undefined, budget = SNAPSHOT_BUDGET
): Index {
  const optional: { path: string; editedAt: number; size: number }[] = [];
  const dropped: string[] = [];
  for (const [path, entry] of Object.entries(index)) {
    if (entry.baseSnapshot === undefined) continue;
    // Versions before 1.2 stored the text of every kind of file, but only Markdown is ever merged.
    if (!isMergeablePath(path)) dropped.push(path);
    else if (entry.lastSyncedRemoteId && entry.lastSyncedRemoteRevision) {
      optional.push({ path, editedAt: records?.[path]?.lastLocalModified ?? entry.lastSyncedAt, size: entry.baseSnapshot.length });
    }
  }
  optional.sort((a, b) => b.editedAt - a.editedAt);
  let total = 0;
  for (const { path, size } of optional) {
    total += size;
    if (total > budget) dropped.push(path);
  }
  if (dropped.length === 0) return index;
  const trimmed = { ...index };
  for (const path of dropped) {
    const { baseSnapshot: _snapshot, baseSnapshotHash: _hash, ...rest } = trimmed[path];
    trimmed[path] = rest;
  }
  return trimmed;
}
