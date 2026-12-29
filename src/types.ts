export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
/** Needed to see files that other apps put into the vault folder; only the browser sign-in can request it. */
export const FULL_DRIVE_SCOPE = "https://www.googleapis.com/auth/drive";

export type DriveVaultSyncSettings = {
  clientId: string;
  clientSecret: string;
  desktopClientId: string;
  desktopClientSecret: string;
  /** Ask Google for the whole Drive when signing in through the browser, not only for the files of this plugin. */
  fullDriveAccess: boolean;
  deviceName: string;
  conflictPolicy: ConflictPolicy;
  remoteFolderName: string;
  autoSyncEnabled: boolean;
  fullSyncFallbackEnabled: boolean;
  syncOnStartup: boolean;
  syncIntervalMinutes: number;
  cloudWatchEnabled: boolean;
  cloudWatchIntervalSeconds: number;
  syncDebounceSeconds: number;
  requestConcurrency: number;
  maxDeletionPercent: number;
  ignoredPaths: string;
  debugMode: boolean;
  backupEnabled: boolean;
  backupMode: BackupMode;
  backupIntervalMinutes: number;
  maxBackups: number;
  externalImportMode: ExternalImportMode;
  externalMaxFileSizeMB: number;
  externalTrashOriginals: boolean;
  externalFullScanHours: number;
  recentFirstDays: number;
  externalDedupe: boolean;
  /** Set once 1.3.0 has turned the import on for existing installs, so a later "Off" is respected. */
  externalImportMigrated130?: boolean;
  /** The phone hint about limited access is shown only once per device. */
  externalBlindHintShown?: boolean;
};

export type ExternalImportMode = "on" | "off";

export type StoredAuth = {
  access_token: string;
  refresh_token?: string;
  expires_at: number;
  scope?: string;
  token_type?: string;
  /** OAuth client that issued the tokens: a refresh only works with the same client. */
  client_id?: string;
  client_secret?: string;
};

export type ConflictPolicy = "keep-both" | "prefer-local" | "prefer-remote";
export type InitialSyncDirection = "cloud-to-local" | "local-to-cloud";
export type BackupMode = "safety-only" | "timed" | "every-sync";

export type SyncStatusState = "disconnected" | "idle" | "syncing" | "error";

export type SyncSummary = {
  startedAt: number;
  finishedAt?: number;
  durationMs?: number;
  uploads: number;
  downloads: number;
  localDeletes: number;
  remoteDeletes: number;
  conflicts: number;
  errors: number;
  /** Notes left for a later sync because the user was typing in them. */
  deferred?: number;
  command?: string;
};

export type SyncStatus = {
  state: SyncStatusState;
  lastStartedAt?: number;
  lastFinishedAt?: number;
  lastDurationMs?: number;
  lastError?: string;
  /** The last sync stopped because there was no connection, not because something is wrong. */
  offline?: boolean;
  lastSummary?: SyncSummary;
};

export type SyncIndexEntry = {
  path: string;
  lastSyncedHash: string;
  lastSyncedRemoteId?: string;
  lastSyncedRemoteRevision?: string;
  lastSyncedAt: number;
  baseSnapshot?: string;
  baseSnapshotHash?: string;
  deleted?: boolean;
  /** Left out of the sync on this device: its absence here says nothing about the cloud copy. */
  excluded?: boolean;
};

export type SyncRecord = {
  path: string;
  fileId?: string;
  lastKnownRemoteHash: string | null;
  lastKnownLocalHash: string | null;
  lastSyncTime: number;
  /** `updatedAt` of the index entry last synced; after a deletion, of the version that was deleted. */
  remoteUpdatedAt?: number;
  lastRemoteModified: number | null;
  lastLocalModified: number | null;
  /** Byte size of the file as of lastLocalModified — paired with it to validate the scan cache. */
  lastLocalSize: number | null;
  deleted: boolean;
  deviceId: string;
};

export type LocalSyncManifest = {
  version: 1;
  deviceId: string;
  updatedAt: number;
  records: Record<string, SyncRecord>;
};

export type SyncQueueItem = {
  id: string;
  type: "upload" | "delete" | "rename";
  path: string;
  createdAt: number;
  deviceId: string;
  targetPath?: string;
};

export type LocalFile = LocalFileMeta & {
  content: string | ArrayBuffer;
};

export type RemoteMetadata = {
  path: string;
  fileId?: string;
  hash: string | null;
  size?: number;
  modifiedTime: number | null;
  revision?: string;
  deleted: boolean;
  deviceId?: string;
};

export type RemoteChange = RemoteMetadata;

export type RemoteFile = RemoteMetadata & {
  content: string | ArrayBuffer;
  isText: boolean;
};

export type RemoteManifest = {
  version: 1;
  vaultId: string;
  updatedAt: number;
  files: Record<string, RemoteFileMeta>;
  command?: RemoteSyncCommand;
  snapshots?: RemoteSnapshotMeta[];
  backups?: BackupMeta[];
  manualBackups?: BackupMeta[];
};

export type RemoteSyncCommand = {
  id: string;
  type: "replace-local-from-cloud";
  createdAt: number;
  createdByDeviceId: string;
  createdByDeviceName: string;
};

export type RemoteSnapshotMeta = {
  id: string;
  name: string;
  fileId: string;
  createdAt: number;
  createdByDeviceId: string;
  createdByDeviceName: string;
};

export type BackupFileEntry = {
  driveFileId: string;
  hash: string;
  size: number;
  mtime?: number;
};

export type BackupFileSource = BackupFileEntry & {
  content: string | ArrayBuffer;
  mimeType: string;
};

export type BackupMeta = {
  id: string;
  fileId: string;
  folderId?: string;
  name: string;
  label?: string;
  kind?: "auto" | "manual";
  createdAt: number;
  deviceName: string;
  changedCount: number;
  deletedCount: number;
};

export type BackupData = {
  v: 1;
  id: string;
  createdAt: number;
  deviceName: string;
  label?: string;
  kind?: "auto" | "manual";
  /** True for backups that store independent copies of file contents instead of live synced file IDs */
  snapshotFiles?: boolean;
  /** Only files whose hash changed compared to the previous backup / last known state */
  changedFiles: Record<string, BackupFileEntry>;
  /** Paths that were deleted in this sync */
  deletedPaths: string[];
};

export type RemoteFileMeta = {
  path: string;
  driveFileId: string;
  hash: string;
  size: number;
  mtime?: number;
  revision?: string;
  deleted: boolean;
  updatedAt: number;
  deletedAt?: number;
  deviceId?: string;
  deviceName?: string;
};

export type SyncFailureEntry = {
  path: string;
  error: string;
  operation: string;
  firstFailedAt: number;
  lastFailedAt: number;
  count: number;
};

/** Which cloud copy this vault belongs to; without it a sync could mix two different vaults. */
export type CloudLink = {
  vaultId: string;
  linkedAt: number;
};

/**
 * A change to a local note that was about to be written. If Obsidian is closed in the middle, the half-written
 * file must not be mistaken for the user's own edit.
 */
export type PendingWrite = {
  /** Hash before the write; null when the file did not exist. */
  from: string | null;
  /** Hash of the complete new content. */
  to: string;
  /** Hash of the cloud version the new content already includes. */
  remote: string;
  /** The complete text, for combined versions that exist nowhere else. */
  content?: string;
};

export type PluginData = {
  auth?: StoredAuth;
  index?: Record<string, SyncIndexEntry>;
  localManifest?: LocalSyncManifest;
  offlineQueue?: SyncQueueItem[];
  vaultId?: string;
  deviceId?: string;
  appliedCommandIds?: string[];
  initialSyncCompleted?: boolean;
  syncStatus?: SyncStatus;
  lastRemoteUpdatedAt?: number;
  lastRemoteCommandId?: string;
  /** Cheap change marker of the remote index file (Drive `version`), used by cloud watch. */
  lastRemoteManifestVersion?: string;
  /** Start of the last successful "changed since" check for files added by other apps. */
  lastExternalScanAt?: number;
  /** Start of the last complete listing of the vault folder. */
  lastExternalFullScanAt?: number;
  externalAdopted?: Record<string, ExternalAdoptedEntry>;
  syncFailures?: SyncFailureEntry[];
  cloudLink?: CloudLink;
  pendingWrites?: Record<string, PendingWrite>;
};

/** Remembers a Drive file the import has already dealt with, keyed by its Drive id. */
export type ExternalAdoptedEntry = {
  path: string;
  at: number;
  /** Revision that was imported; a newer revision is imported again. */
  revision?: string;
  /** Created by this plugin while importing, so never an import candidate itself. */
  own?: boolean;
};

export type StoredPluginData = PluginData & {
  settings?: Partial<DriveVaultSyncSettings>;
};

export type LocalFileMeta = {
  path: string;
  hash: string;
  size: number;
  extension: string;
  mtime?: number;
  isText: boolean;
};

export type RemoteState = {
  rootFolderId: string;
  filesFolderId: string;
  manifestFileId?: string;
  manifest: RemoteManifest;
  /** The index as it was read, to tell this device's changes from those of others when saving. */
  loaded?: RemoteManifest;
  /** Drive revision of the index that `loaded` came from. */
  manifestRevision?: string;
  /** Superseded backups; moved to the trash once the index no longer mentions them. */
  trashAfterSave?: string[];
};

export type ManifestSaveResult = {
  /** Paths another device changed at the same time; its version is in the index and ours still has to be compared with it. */
  contested: string[];
  /** Another device saved the index while this one was working. */
  changedByOthers: boolean;
};

export type RemoteCleanupCandidate = {
  id: string;
  path: string;
  name: string;
  modifiedTime: number | null;
  size?: number;
  reason: "duplicate" | "orphan";
  keptFileId?: string;
};

export type PlannedDeletion = {
  path: string;
  direction: "local" | "remote";
};

/** What a single progress row represents. */
export type SyncActivityKind =
  | "upload"
  | "download"
  | "delete-local"
  | "delete-remote"
  | "rename"
  | "merge"
  | "conflict"
  | "backup";
/** @deprecated kept as an alias for older call sites. */
export type SyncProgressDirection = SyncActivityKind;
export type SyncProgressItemStatus = "active" | "done" | "error" | "skipped";

export type SyncProgressItem = {
  path: string;
  kind: SyncActivityKind;
  status: SyncProgressItemStatus;
  startedAt: number;
  finishedAt?: number;
  /** Extra context, e.g. the new path of a rename or an error message. */
  detail?: string;
};

/** Ordered high-level steps of a sync run, shown as a checklist in the progress window. */
export type SyncStage = "remote" | "scanning" | "planning" | "transferring" | "backup" | "saving";

export type SyncActivityCounts = Record<SyncActivityKind | "error", number>;

export type SyncProgressState = {
  active: boolean;
  /** Human title of the running operation, e.g. "Sync" or "Restore from backup". */
  operation: string;
  stage: SyncStage;
  /** Stages this operation goes through, in order. */
  stages: SyncStage[];
  /** Short description of what is happening right now. */
  stageDetail: string;
  /** Item counter for the current stage (files scanned, files transferred...). */
  stageCompleted: number;
  stageTotal: number;
  /** Files transferred so far and the expected total for the whole run. */
  total: number;
  completed: number;
  counts: SyncActivityCounts;
  items: SyncProgressItem[];
  startedAt?: number;
  /** When the first file operation of this run started (used for the time estimate). */
  transferStartedAt?: number;
  finishedAt?: number;
  /** Set when the last run ended with an error. */
  error?: string;
};

export type ManualConflictDetails = {
  path: string;
  localText: string;
  remoteText: string;
  deviceName: string;
  modifiedAt: number | null;
  changeCount: number;
  /** Whether the version that is not chosen goes to a backup. */
  backups: boolean;
};

export type ManualConflictChoice = "keep-local" | "keep-remote" | "keep-both" | "cancel";
export type RemoteDeleteConflictChoice = "keep-local" | "delete-local" | "cancel";

export function defaultIgnoredPaths(configDir: string, pluginDir?: string): string {
  const normalizedConfigDir = configDir.replace(/\/+$/, "");
  return [
    `${(pluginDir ?? `${normalizedConfigDir}/plugins/drive-vault-sync`).replace(/\/+$/, "")}/`,
    `${normalizedConfigDir}/workspace.json`,
    `${normalizedConfigDir}/workspace-mobile.json`,
    `${normalizedConfigDir}/cache/`,
    ".sync/",
    ".trash/"
  ].join("\n");
}

export const DEFAULT_SETTINGS: DriveVaultSyncSettings = {
  clientId: "",
  clientSecret: "",
  desktopClientId: "",
  desktopClientSecret: "",
  fullDriveAccess: false,
  deviceName: "",
  conflictPolicy: "keep-both",
  remoteFolderName: "ObsidianGoogleDriveSync",
  autoSyncEnabled: true,
  fullSyncFallbackEnabled: true,
  syncOnStartup: true,
  syncIntervalMinutes: 30,
  cloudWatchEnabled: true,
  cloudWatchIntervalSeconds: 30,
  syncDebounceSeconds: 2,
  requestConcurrency: 2,
  maxDeletionPercent: 20,
  ignoredPaths: "",
  debugMode: false,
  backupEnabled: true,
  backupMode: "timed",
  backupIntervalMinutes: 30,
  maxBackups: 10,
  externalImportMode: "off",
  externalMaxFileSizeMB: 20,
  externalTrashOriginals: false,
  externalFullScanHours: 6,
  recentFirstDays: 14,
  externalDedupe: false
};
