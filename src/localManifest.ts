import { LocalFileMeta, LocalSyncManifest, RemoteFileMeta, SyncIndexEntry, SyncRecord } from "./types";

/** Characters; enough for several hundred ordinary notes. */
const SNAPSHOT_BUDGET = 2_000_000;

export function createLocalManifest(deviceId: string): LocalSyncManifest {
  return {
    version: 1,
    deviceId,
    updatedAt: Date.now(),
    records: {}
  };
}

export function manifestFromIndex(index: Record<string, SyncIndexEntry>, deviceId: string): LocalSyncManifest {
  const manifest = createLocalManifest(deviceId);
  for (const entry of Object.values(index)) {
    manifest.records[entry.path] = {
      path: entry.path,
      fileId: entry.lastSyncedRemoteId,
      lastKnownRemoteHash: entry.deleted ? null : entry.lastSyncedHash,
      lastKnownLocalHash: entry.deleted ? null : entry.lastSyncedHash,
      lastSyncTime: entry.lastSyncedAt,
      lastRemoteModified: null,
      lastLocalModified: null,
      lastLocalSize: null,
      deleted: entry.deleted === true,
      deviceId
    };
  }
  return manifest;
}

/**
 * Keeps the last synced text only for the most recently edited notes. It is needed when a note was changed on two
 * devices, and for the others Google Drive still has it as an earlier version. Without this limit the plugin's data
 * file would hold a copy of the whole vault. Returns `index` itself when nothing was dropped.
 */
export function trimSnapshots(
  index: Record<string, SyncIndexEntry>, records: Record<string, SyncRecord> | undefined, budget = SNAPSHOT_BUDGET
): Record<string, SyncIndexEntry> {
  const optional: { path: string; editedAt: number; size: number }[] = [];
  const dropped: string[] = [];
  for (const [path, entry] of Object.entries(index)) {
    if (entry.baseSnapshot === undefined) continue;
    // Versions before 1.2 stored the text of every kind of file, but only Markdown is ever merged.
    if (!path.toLowerCase().endsWith(".md")) dropped.push(path);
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

export function updateRecordFromSync(
  records: Record<string, SyncRecord>,
  path: string,
  local: LocalFileMeta | undefined,
  remote: RemoteFileMeta | undefined,
  deviceId: string,
  deleted = false
): void {
  records[path] = {
    path,
    fileId: remote?.driveFileId ?? records[path]?.fileId,
    lastKnownRemoteHash: deleted ? null : remote?.hash ?? local?.hash ?? records[path]?.lastKnownRemoteHash ?? null,
    lastKnownLocalHash: deleted ? null : local?.hash ?? remote?.hash ?? records[path]?.lastKnownLocalHash ?? null,
    lastSyncTime: Date.now(),
    remoteUpdatedAt: deleted ? records[path]?.remoteUpdatedAt : remote?.updatedAt,
    lastRemoteModified: remote?.mtime ?? remote?.updatedAt ?? records[path]?.lastRemoteModified ?? null,
    lastLocalModified: local?.mtime ?? records[path]?.lastLocalModified ?? null,
    lastLocalSize: deleted ? null : local?.size ?? records[path]?.lastLocalSize ?? null,
    deleted,
    deviceId
  };
}
