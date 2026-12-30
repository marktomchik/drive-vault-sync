import { DriveFile, DriveVaultFile, FOLDER_MIME, GoogleDriveClient } from "./drive";
import { mimeType } from "./provider";
import { DEFAULT_SETTINGS, DriveVaultSyncSettings, ExternalAdoptedEntry, LocalFileMeta, RemoteManifest, RemoteState } from "./types";
import { contentFor, sha256Hex } from "./utils";

/**
 * Import of files that other apps put into the vault folder in Google Drive.
 *
 * Steps: find candidates (changed recently, or a full listing) → plan from metadata only →
 * copy each file into one this plugin owns and record it in the cloud index. Notes in the vault
 * are never written here: the sync engine applies the new cloud version afterwards with its usual
 * safety (backup, merge, or "keep both").
 */

/** More files than this at once always wait for the user's review. */
export const EXTERNAL_IMPORT_LIMIT = 50;
/** Larger files from other apps are left alone. */
export function externalMaxBytes({ externalMaxFileSizeMB }: Pick<DriveVaultSyncSettings, "externalMaxFileSizeMB">): number {
  return Math.max(1, Number(externalMaxFileSizeMB) || DEFAULT_SETTINGS.externalMaxFileSizeMB) * 1024 * 1024;
}

const FIRST_SCAN_LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000;
/** Drive's change times can lag a little, so every check overlaps the previous one. */
const SCAN_OVERLAP_MS = 2 * 60 * 1000;
const MAX_FOLDER_DEPTH = 64;
/** Google Docs, Sheets, folders, shortcuts...: they have no downloadable content. */
const GOOGLE_APPS_MIME_PREFIX = "application/vnd.google-apps.";
export const EXTERNAL_DEVICE_NAME = "Google Drive (added by another app)";
/** Very fresh copies are left alone: another device may be about to point the index at them. */
const DEDUPE_GRACE_MS = 2 * 60 * 1000;

export type ExternalAdopted = Record<string, ExternalAdoptedEntry>;
export type ExternalFile = Pick<DriveFile, "id" | "name" | "mimeType" | "createdTime" | "modifiedTime" | "size" | "headRevisionId">;
export type ExternalCandidate = { file: ExternalFile; path: string };

export type ExternalSkipReason =
  | "too-large"
  | "older-than-deletion"
  | "older-than-vault-copy"
  | "older-duplicate"
  | "download-failed"
  | "upload-failed"
  | "same-content"
  | "same-as-local";
export type ExternalSkipped = { path: string; reason: ExternalSkipReason; size?: number };

export type ExternalPlanItem = ExternalCandidate & {
  action: "new" | "update";
  size: number;
  modifiedTime: number;
  adoptedBefore: boolean;
};
export type ExternalPlan = { plan: ExternalPlanItem[]; skipped: ExternalSkipped[] };

export type ExternalImportResult = {
  added: string[];
  updated: string[];
  skipped: ExternalSkipped[];
  adopted: ExternalAdopted;
  /** Drive ids of originals whose content is now in the vault folder under a file this plugin owns. */
  trash: string[];
};

/** Turns a Drive file into its vault path by walking up its parent folders (cached). */
export class ExternalPathResolver {
  private folders = new Map<string, { name: string; parents?: string[] } | null>();

  constructor(private drive: GoogleDriveClient, private filesFolderId: string, private rootFolderId: string) {}

  matches(filesFolderId: string, rootFolderId: string): boolean {
    return this.filesFolderId === filesFolderId && this.rootFolderId === rootFolderId;
  }

  /** The vault path, or null when the file is not inside the vault's `files` folder. */
  async resolve(file: Pick<DriveFile, "name" | "parents">): Promise<string | null> {
    const parts = [file.name];
    let parentId = file.parents?.[0];
    for (let depth = 0; parentId && depth < MAX_FOLDER_DEPTH; depth++) {
      if (parentId === this.filesFolderId) return parts.reverse().join("/");
      if (parentId === this.rootFolderId) return null;
      const folder = await this.folder(parentId);
      if (!folder) return null;
      parts.push(folder.name);
      parentId = folder.parents?.[0];
    }
    return null;
  }

  private async folder(id: string): Promise<{ name: string; parents?: string[] } | null> {
    if (this.folders.has(id)) return this.folders.get(id) ?? null;
    let folder: { name: string; parents?: string[] } | null;
    try {
      const info = await this.drive.getParentsInfo(id);
      folder = { name: info.name, parents: info.parents };
    } catch {
      folder = null;
    }
    this.folders.set(id, folder);
    return folder;
  }
}

/** Start time of the next "changed since" check. */
export function externalScanSince(lastScanAt: number | undefined, now = Date.now()): number {
  return lastScanAt === undefined ? now - FIRST_SCAN_LOOKBACK_MS : lastScanAt - SCAN_OVERLAP_MS;
}

export function countSkipReasons(skipped: ExternalSkipped[]): Partial<Record<ExternalSkipReason, number>> {
  const counts: Partial<Record<ExternalSkipReason, number>> = {};
  for (const item of skipped) counts[item.reason] = (counts[item.reason] ?? 0) + 1;
  return counts;
}

/** Files the import created itself, or already imported in this exact revision. */
export function alreadyAdopted(adopted: ExternalAdopted): (file: ExternalFile) => boolean {
  return (file) => {
    const entry = adopted[file.id];
    return !!entry && (entry.own === true || (!!entry.revision && entry.revision === file.headRevisionId));
  };
}

/** Quick check: files changed since `since` that are inside the vault folder and not in the index. */
export async function findChangedExternalFiles(
  drive: GoogleDriveClient,
  resolver: ExternalPathResolver,
  since: number,
  knownIds: Set<string>,
  isIgnored: (path: string) => boolean,
  skip: (file: ExternalFile) => boolean,
  driveTimes?: Map<string, number>
): Promise<ExternalCandidate[]> {
  const candidates: ExternalCandidate[] = [];
  for (const file of await drive.listFilesChangedSince(new Date(since).toISOString())) {
    if (knownIds.has(file.id)) driveTimes?.set(file.id, parseTime(file.modifiedTime));
    if (knownIds.has(file.id) || isGoogleAppsFile(file) || skip(file)) continue;
    const path = await resolver.resolve(file);
    if (!path || isIgnored(path) || isDotPath(path)) continue;
    candidates.push({ file, path });
  }
  return candidates;
}

/** Complete check: every file under the vault folder that the index does not know about. */
export async function findAllExternalFiles(
  drive: GoogleDriveClient,
  filesFolderId: string,
  knownIds: Set<string>,
  seenIds: Set<string>,
  isIgnored: (path: string) => boolean,
  skip: (file: ExternalFile) => boolean,
  driveTimes?: Map<string, number>
): Promise<ExternalCandidate[]> {
  const candidates: ExternalCandidate[] = [];
  for (const file of await drive.listVaultFiles(filesFolderId)) {
    if (knownIds.has(file.id)) driveTimes?.set(file.id, parseTime(file.modifiedTime));
    if (knownIds.has(file.id) || seenIds.has(file.id) || isGoogleAppsFile(file) || skip(file)) continue;
    if (isDotPath(file.path) || isIgnored(file.path)) continue;
    candidates.push({ file, path: file.path });
  }
  return candidates;
}

/**
 * Decides what would be imported from metadata only; nothing is downloaded.
 * @param driveTimes When Google Drive last changed the vault copies, by file id. Preferred over the times in the index,
 *   because those come from the clock of the device that uploaded the copy.
 */
export function planExternalImport(
  manifest: Pick<RemoteManifest, "files">,
  candidates: ExternalCandidate[],
  adopted: ExternalAdopted,
  maxBytes: number,
  driveTimes?: Map<string, number>
): ExternalPlan {
  const byPath = new Map<string, ExternalPlanItem>();
  const skipped: ExternalSkipped[] = [];
  for (const { file, path } of candidates) {
    const size = Number(file.size || 0);
    const modifiedTime = parseTime(file.modifiedTime);
    if (size > maxBytes) {
      skipped.push({ path, reason: "too-large", size });
      continue;
    }
    const known = manifest.files[path];
    if (known?.deleted) {
      const deletedAt = known.deletedAt ?? known.updatedAt ?? 0;
      if (parseTime(file.createdTime || file.modifiedTime) <= deletedAt) {
        skipped.push({ path, reason: "older-than-deletion" });
        continue;
      }
    } else if (known && modifiedTime <= (driveTimes?.get(known.driveFileId) || known.updatedAt || 0)) {
      // The vault copy changed after this Drive file: never overwrite newer vault content.
      skipped.push({ path, reason: "older-than-vault-copy" });
      continue;
    }
    const other = byPath.get(path);
    if (other) skipped.push({ path, reason: "older-duplicate" });
    if (other && other.modifiedTime >= modifiedTime) continue;
    byPath.set(path, {
      file,
      path,
      action: known && !known.deleted ? "update" : "new",
      size,
      modifiedTime,
      adoptedBefore: !!adopted[file.id]
    });
  }
  return { plan: [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path)), skipped };
}

/**
 * Imports the planned files one by one. Content is copied into a file this plugin owns, so phones
 * signed in with the limited scope can read it too. `state.manifest` is updated in place.
 */
export async function importExternalFiles(
  drive: GoogleDriveClient,
  state: RemoteState,
  plan: ExternalPlan,
  now: number,
  options: {
    local?: Record<string, LocalFileMeta>;
    maxBytes?: number;
    /** Persists ids of files created here at once, so an interrupted run does not import its own copies. */
    saveOwn?: (entries: ExternalAdopted) => Promise<void> | undefined;
  } = {}
): Promise<ExternalImportResult> {
  const result: ExternalImportResult = { added: [], updated: [], skipped: [...plan.skipped], adopted: {}, trash: [] };
  const maxBytes = options.maxBytes ?? Infinity;
  for (const { file, path } of plan.plan) {
    const known = state.manifest.files[path];
    const live = known && !known.deleted ? known : undefined;
    const adoptedEntry: ExternalAdoptedEntry = { path, revision: file.headRevisionId, at: now };
    let data: ArrayBuffer;
    try {
      data = await drive.downloadFile(file.id);
    } catch {
      result.skipped.push({ path, reason: "download-failed" });
      continue;
    }
    if (data.byteLength > maxBytes) {
      result.skipped.push({ path, reason: "too-large" });
      continue;
    }
    const hash = await sha256Hex(data);
    if (live?.hash === hash) {
      result.adopted[file.id] = adoptedEntry;
      result.trash.push(file.id);
      result.skipped.push({ path, reason: "same-content" });
      continue;
    }
    if (options.local?.[path]?.hash === hash) {
      result.adopted[file.id] = adoptedEntry;
      result.skipped.push({ path, reason: "same-as-local" });
      continue;
    }
    let uploaded: DriveFile;
    try {
      if (live?.driveFileId && !(await drive.isGone(live.driveFileId))) {
        uploaded = await drive.updateContent(live.driveFileId, data, mimeType(path, contentFor(path, data)));
      } else {
        uploaded = await drive.createVaultFile(path, data, mimeType(path, contentFor(path, data)), state.filesFolderId);
        await options.saveOwn?.({ [uploaded.id]: { path, own: true, at: now } });
      }
    } catch {
      result.skipped.push({ path, reason: "upload-failed" });
      continue;
    }
    state.manifest.files[path] = {
      path,
      driveFileId: uploaded.id,
      hash,
      size: data.byteLength,
      mtime: parseTime(file.modifiedTime) || now,
      revision: uploaded.headRevisionId,
      deleted: false,
      updatedAt: now,
      deviceId: "external",
      deviceName: EXTERNAL_DEVICE_NAME
    };
    (live ? result.updated : result.added).push(path);
    result.adopted[file.id] = adoptedEntry;
    result.trash.push(file.id);
  }
  if (result.added.length > 0 || result.updated.length > 0) state.manifest.updatedAt = now;
  return result;
}

export type OlderCopy = { id: string; path: string; modifiedTime: number; keptFileId: string };

/**
 * Picks same-named copies that can go to the Drive trash: same path as a live index entry, not the
 * file the index uses, and not newer than the index copy (a newer one has not been imported yet).
 */
export function pickOlderCopies(
  manifest: Pick<RemoteManifest, "files">,
  files: Pick<DriveVaultFile, "id" | "path" | "mimeType" | "modifiedTime">[],
  now = Date.now(),
  skipIds: Set<string> = new Set()
): OlderCopy[] {
  const byPath = new Map<string, typeof files>();
  for (const file of files) {
    if (!file.id || file.mimeType === FOLDER_MIME || isGoogleAppsFile(file)) continue;
    const list = byPath.get(file.path);
    if (list) list.push(file);
    else byPath.set(file.path, [file]);
  }
  const older: OlderCopy[] = [];
  for (const [path, list] of byPath) {
    if (list.length < 2) continue;
    const known = manifest.files[path];
    if (!known || known.deleted || !known.driveFileId || !list.some((file) => file.id === known.driveFileId)) continue;
    // Both times come from Google Drive; the index times depend on the clock of the device that wrote them.
    const keepAt = parseTime(list.find((file) => file.id === known.driveFileId)?.modifiedTime);
    if (!keepAt) continue;
    for (const file of list) {
      if (file.id === known.driveFileId || skipIds.has(file.id)) continue;
      const modifiedTime = parseTime(file.modifiedTime);
      if (!modifiedTime || modifiedTime > keepAt || modifiedTime > now - DEDUPE_GRACE_MS) continue;
      older.push({ id: file.id, path, modifiedTime, keptFileId: known.driveFileId });
    }
  }
  return older;
}

export type OlderCopiesResult = { checked: number; trashed: number; failed: number; paths: string[] };

/** @param paths Only these notes (one listing per folder); null checks the whole vault folder. */
export async function trashOlderCopies(
  drive: GoogleDriveClient,
  state: RemoteState,
  paths: string[] | null,
  skipIds: Set<string> = new Set(),
  now = Date.now()
): Promise<OlderCopiesResult> {
  const files = paths === null
    ? await drive.listVaultFiles(state.filesFolderId)
    : await listCopiesOf(drive, state, paths);
  const older = pickOlderCopies(state.manifest, files, now, skipIds);
  let trashed = 0;
  let failed = 0;
  for (const copy of older) {
    try {
      await drive.trashFile(copy.id);
      trashed++;
    } catch {
      failed++;
    }
  }
  return { checked: files.length, trashed, failed, paths: [...new Set(older.map((copy) => copy.path))] };
}

async function listCopiesOf(
  drive: GoogleDriveClient,
  state: RemoteState,
  paths: string[]
): Promise<(DriveFile & { path: string })[]> {
  const namesByFolder = new Map<string, Set<string>>();
  for (const path of paths) {
    const known = state.manifest.files[path];
    if (!known || known.deleted) continue;
    const parts = path.split("/");
    const name = parts.pop()!;
    const folder = parts.join("/");
    const names = namesByFolder.get(folder);
    if (names) names.add(name);
    else namesByFolder.set(folder, new Set([name]));
  }
  const files: (DriveFile & { path: string })[] = [];
  for (const [folder, names] of namesByFolder) {
    for (const file of await drive.listFolderFiles(folder, state.filesFolderId)) {
      if (names.has(file.name)) files.push({ ...file, path: folder ? `${folder}/${file.name}` : file.name });
    }
  }
  return files;
}

/** Dot-folders (.obsidian, .trash...) are never imported. */
export function isDotPath(path: string): boolean {
  return path.split("/").some((part) => part.startsWith("."));
}

function isGoogleAppsFile(file: { mimeType?: string }): boolean {
  return (file.mimeType ?? "").startsWith(GOOGLE_APPS_MIME_PREFIX);
}

function parseTime(value: string | undefined): number {
  return Date.parse(value ?? "") || 0;
}
