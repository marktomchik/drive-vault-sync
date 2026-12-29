import { LocalFileMeta, PendingWrite, RemoteFileMeta, SyncIndexEntry, SyncRecord } from "./types";

/** What a sync does with one path. The same decision is used for the estimate, the deletion review and the transfer. */
export type SyncAction =
  | "none"
  /** The difference must not be carried over in either direction; nothing is recorded. */
  | "leave"
  /** Both sides already hold the same content: only the sync state is updated. */
  | "settled"
  /** Gone on both sides and unknown to the cloud: the leftover sync state is dropped. */
  | "forget"
  /** Deleted on both sides. */
  | "gone"
  | "upload"
  | "download"
  | "conflict"
  | "delete-local"
  | "delete-remote"
  /** Deleted on another device, but edited here since the last sync. */
  | "delete-conflict";

export type PathState = {
  local?: LocalFileMeta;
  remote?: RemoteFileMeta;
  entry?: SyncIndexEntry;
  record?: SyncRecord;
  pending?: PendingWrite;
  /** The whole cloud copy was replaced: a file this device knew and the index no longer mentions was deleted there. */
  missingMeansDeleted?: boolean;
};

/** The content both sides had after the last sync, or null when this device never synced the path (or saw it deleted). */
export function baseHashOf({ local, entry, record, pending }: PathState): string | null {
  // A download that was completed just before Obsidian closed.
  if (local && pending && pending.to === pending.remote && local.hash === pending.to) return pending.to;
  if (entry?.deleted || record?.deleted) return null;
  // Left out of the sync until now: being absent here does not mean it was deleted.
  if (entry?.excluded && !local) return null;
  return record?.lastKnownLocalHash || record?.lastKnownRemoteHash || entry?.lastSyncedHash || null;
}

/** True when the local file is neither the old nor the new version of a write that was cut off. */
export function isInterruptedWrite({ local, pending }: PathState): boolean {
  return !!local && !!pending && local.hash !== pending.from && local.hash !== pending.to;
}

export function classify(state: PathState): SyncAction {
  const { local, remote, entry, record, pending } = state;
  const live = remote && !remote.deleted ? remote : undefined;
  const knownDeleted = entry?.deleted === true || record?.deleted === true;
  const base = baseHashOf(state);

  if (!local && !live) {
    if (!remote) return entry || record ? "forget" : "none";
    return knownDeleted ? "none" : "gone";
  }
  if (local && live) {
    if (local.hash === live.hash) return base === local.hash && entry && !entry.excluded ? "none" : "settled";
    // A combined version that already contains this cloud version, written just before Obsidian closed.
    if (pending && local.hash === pending.to && live.hash === pending.remote) return "upload";
    if (isInterruptedWrite(state)) return "conflict";
    if (local.hash === base) return "download";
    if (live.hash === base) return "upload";
    return "conflict";
  }
  if (local) {
    if (base === null) return "upload";
    if (!remote) return state.missingMeansDeleted && local.hash === base ? "delete-local" : "upload";
    return local.hash === base ? "delete-local" : "delete-conflict";
  }
  if (!live) return "none";
  if (base === null) {
    // An outdated index written by an older plugin version brings back exactly the entry that was deleted here. A note
    // restored or moved back on purpose has the same content too, but a newer entry.
    const revived = knownDeleted && record?.remoteUpdatedAt !== undefined && record.remoteUpdatedAt === live.updatedAt && entry?.lastSyncedRemoteRevision !== undefined
      && entry.lastSyncedRemoteRevision === live.revision && entry.lastSyncedHash === live.hash;
    return revived ? "delete-remote" : "download";
  }
  return live.hash === base ? "delete-remote" : "download";
}
