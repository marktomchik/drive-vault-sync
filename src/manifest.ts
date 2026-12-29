import { RemoteFileMeta, RemoteManifest } from "./types";

const MANIFEST_VERSION = 1;

/** Reads the cloud index and refuses anything incomplete: treating a broken index as "no files" would delete notes. */
export function parseManifest(bytes: ArrayBuffer): RemoteManifest {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw damaged(bytes.byteLength === 0 ? "it is empty" : "it cannot be read");
  }
  if (!isObject(value)) throw damaged("it has no content");
  if (typeof value.version === "number" && value.version > MANIFEST_VERSION) {
    throw new Error("The cloud index was saved by a newer version of Drive Vault Sync. Update the plugin on this device.");
  }
  if (value.version !== MANIFEST_VERSION || !isObject(value.files)) throw damaged("the list of files is missing");
  const files: Record<string, RemoteFileMeta> = {};
  for (const [path, entry] of Object.entries(value.files)) {
    if (!isObject(entry)) throw damaged(`the entry for “${path}” is broken`);
    const complete = typeof entry.driveFileId === "string" && entry.driveFileId !== "" && typeof entry.hash === "string" && entry.hash !== "";
    if (entry.deleted !== true && !complete) throw damaged(`the entry for “${path}” is incomplete`);
    files[path] = { ...(entry as RemoteFileMeta), path, deleted: entry.deleted === true };
  }
  return { ...(value as RemoteManifest), files };
}

function damaged(detail: string): Error {
  return new Error(`The cloud index on Google Drive is damaged: ${detail}. Nothing was changed. In Google Drive, right-click “.obsidian-sync-manifest.json” in the sync folder, open its version history and restore the previous version.`);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A copy that later changes to `manifest` do not reach (entries are replaced, never edited in place). */
export function copyManifest(manifest: RemoteManifest): RemoteManifest {
  return {
    ...manifest,
    files: { ...manifest.files },
    ...(manifest.snapshots ? { snapshots: [...manifest.snapshots] } : {}),
    ...(manifest.backups ? { backups: [...manifest.backups] } : {}),
    ...(manifest.manualBackups ? { manualBackups: [...manifest.manualBackups] } : {})
  };
}

/**
 * Brings this device's changes (`mine` compared with `loaded`) into an index another device saved meanwhile.
 * Where both changed the same path, theirs stays and the path is reported: the next pass compares it as a normal
 * conflict, because this device's sync baseline for it is left as it was.
 */
export function mergeManifests(loaded: RemoteManifest, mine: RemoteManifest, theirs: RemoteManifest): { manifest: RemoteManifest; contested: string[] } {
  const files = { ...theirs.files };
  const contested = new Set<string>();
  const applied: string[] = [];
  for (const path of new Set([...Object.keys(loaded.files), ...Object.keys(mine.files)])) {
    const before = loaded.files[path];
    const now = mine.files[path];
    if (before === now || sameEntry(before, now) || sameEntry(now, theirs.files[path])) continue;
    if (!sameEntry(before, theirs.files[path]) && theirs.files[path]) {
      contested.add(path);
      continue;
    }
    if (now) files[path] = now;
    else delete files[path];
    applied.push(path);
  }
  // A Drive file belongs to one path only: a rename here loses against an edit or another rename there.
  const own = new Set(applied);
  const owners = new Map<string, string>();
  for (const [path, entry] of Object.entries(files)) {
    if (!entry.deleted && !own.has(path)) owners.set(entry.driveFileId, path);
  }
  for (const path of applied) {
    const entry = files[path];
    if (!entry || entry.deleted) continue;
    const owner = owners.get(entry.driveFileId);
    if (owner === undefined) {
      owners.set(entry.driveFileId, path);
      continue;
    }
    if (theirs.files[path]) files[path] = theirs.files[path];
    else delete files[path];
    contested.add(path);
  }
  return {
    manifest: {
      ...theirs,
      updatedAt: mine.updatedAt,
      files,
      ...(mine.vaultId !== loaded.vaultId ? { vaultId: mine.vaultId } : {}),
      ...(mine.command !== loaded.command ? { command: mine.command } : {}),
      ...listChanges("snapshots", loaded, mine, theirs),
      ...listChanges("backups", loaded, mine, theirs),
      ...listChanges("manualBackups", loaded, mine, theirs)
    },
    contested: [...contested]
  };
}

function sameEntry(a: RemoteFileMeta | undefined, b: RemoteFileMeta | undefined): boolean {
  if (!a || !b) return a === b;
  return a.driveFileId === b.driveFileId && a.hash === b.hash && a.revision === b.revision && a.deleted === b.deleted;
}

function listChanges<K extends "snapshots" | "backups" | "manualBackups">(
  key: K, loaded: RemoteManifest, mine: RemoteManifest, theirs: RemoteManifest
): Partial<RemoteManifest> {
  const list = (manifest: RemoteManifest) => (manifest[key] ?? []) as { id: string; createdAt: number }[];
  const ids = (manifest: RemoteManifest) => new Set(list(manifest).map((item) => item.id));
  const before = ids(loaded);
  const now = ids(mine);
  const kept = list(theirs).filter((item) => !before.has(item.id) || now.has(item.id));
  const known = new Set(kept.map((item) => item.id));
  const added = list(mine).filter((item) => !before.has(item.id) && !known.has(item.id));
  const merged = [...added, ...kept].sort((a, b) => b.createdAt - a.createdAt);
  return merged.length > 0 || theirs[key] ? { [key]: merged } : {};
}

/** False when saving `manifest` would write the same index again. */
export function manifestChanged(loaded: RemoteManifest, manifest: RemoteManifest): boolean {
  const paths = Object.keys(manifest.files);
  return manifest.vaultId !== loaded.vaultId
    || manifest.command !== loaded.command
    || paths.length !== Object.keys(loaded.files).length
    || paths.some((path) => manifest.files[path] !== loaded.files[path])
    || (["snapshots", "backups", "manualBackups"] as const).some((key) =>
      (manifest[key] ?? []).map((item) => item.id).join() !== (loaded[key] ?? []).map((item) => item.id).join());
}
