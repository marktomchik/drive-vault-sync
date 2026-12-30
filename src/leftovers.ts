import { DriveVaultFile } from "./drive";
import { RemoteCleanupCandidate, RemoteManifest } from "./types";

/** The Drive files that hold the current version of a note. */
export function usedFileIds({ files }: RemoteManifest): Set<string> {
  const ids = new Set<string>();
  for (const file of Object.values(files)) if (!file.deleted) ids.add(file.driveFileId);
  return ids;
}

/** Files in the vault folder on Google Drive that the cloud index does not know, by path and newest first. */
export function findLeftovers(manifest: RemoteManifest, onDrive: DriveVaultFile[]): RemoteCleanupCandidate[] {
  const inUse = usedFileIds(manifest);
  const leftovers = onDrive.filter(({ id }) => !inUse.has(id)).map(({ id, path, name, size, modifiedTime }): RemoteCleanupCandidate => {
    const current = manifest.files[path];
    const keptFileId = current && !current.deleted ? current.driveFileId : undefined;
    return {
      id, path, name, keptFileId,
      reason: keptFileId ? "duplicate" : "orphan",
      size: size === undefined ? undefined : Number(size),
      modifiedTime: modifiedTime ? Date.parse(modifiedTime) : null
    };
  });
  return leftovers.sort((a, b) => a.path.localeCompare(b.path) || Number(b.modifiedTime) - Number(a.modifiedTime));
}
