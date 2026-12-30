// Everything saved in data.json or on Google Drive keeps its field names: older versions of the plugin on other
// devices read the same files.

export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
/** Needed to see files that other apps put into the vault folder; only the browser sign-in can request it. */
export const FULL_DRIVE_SCOPE = "https://www.googleapis.com/auth/drive";

// Settings ----------------------------------------------------------------------

export type ConflictPolicy = "keep-both" | "prefer-local" | "prefer-remote";
export type BackupMode = "safety-only" | "timed" | "every-sync";
export type ExternalImportMode = "on" | "off";

type SignInSettings = {
  /** OAuth client for the sign-in with a code, and the one for the sign-in through the browser. */
  clientId: string; clientSecret: string;
  desktopClientId: string; desktopClientSecret: string;
  /** Ask Google for the whole Drive when signing in through the browser, not only for the files of this plugin. */
  fullDriveAccess: boolean;
};

type ScheduleSettings = {
  /** Sync shortly after a note was changed. */
  autoSyncEnabled: boolean; syncDebounceSeconds: number;
  syncOnStartup: boolean;
  /** A full comparison from time to time, whatever the other triggers noticed. */
  fullSyncFallbackEnabled: boolean; syncIntervalMinutes: number;
  /** A frequent small question to Google Drive: did another device save something? */
  cloudWatchEnabled: boolean; cloudWatchIntervalSeconds: number;
  requestConcurrency: number;
  recentFirstDays: number;
};

type SafetySettings = {
  conflictPolicy: ConflictPolicy;
  /** More deletions than this share of the vault are shown first. */
  maxDeletionPercent: number;
  backupEnabled: boolean; backupMode: BackupMode; backupIntervalMinutes: number; maxBackups: number;
};

type ExternalSettings = {
  externalImportMode: ExternalImportMode;
  externalMaxFileSizeMB: number;
  externalTrashOriginals: boolean; externalDedupe: boolean;
  externalFullScanHours: number;
  /** Set once 1.3.0 has turned the import on for existing installs, so a later "Off" is respected. */
  externalImportMigrated130?: boolean;
  /** The phone hint about limited access is shown only once per device. */
  externalBlindHintShown?: boolean;
};

export type DriveVaultSyncSettings = SignInSettings & ScheduleSettings & SafetySettings & ExternalSettings & {
  deviceName: string;
  remoteFolderName: string;
  ignoredPaths: string;
  debugMode: boolean;
};

// Files -------------------------------------------------------------------------

type Content = string | ArrayBuffer;

export type LocalFileMeta = { path: string; hash: string; size: number; mtime?: number };
export type LocalFile = LocalFileMeta & { content: Content };

/** What the cloud index says about a file. Deleted files stay listed, so other devices learn about the deletion. */
export type RemoteFileMeta = LocalFileMeta & {
  driveFileId: string;
  /** Drive revision that holds exactly this content. */
  revision?: string;
  deleted: boolean; deletedAt?: number;
  updatedAt: number;
  /** The device that changed the entry last. */
  deviceId?: string; deviceName?: string;
};
export type RemoteFile = { path: string; content: Content };

// The cloud index and backups ------------------------------------------------------

export type RemoteManifest = {
  version: 1;
  vaultId: string;
  updatedAt: number;
  files: Record<string, RemoteFileMeta>;
  command?: RemoteSyncCommand;
  snapshots?: RemoteSnapshotMeta[];
  backups?: BackupMeta[]; manualBackups?: BackupMeta[];
};

type CreatedBy = { id: string; createdAt: number; createdByDeviceId: string; createdByDeviceName: string };
/** Left in the index by versions up to 1.3.4 after the cloud copy was replaced. */
export type RemoteSyncCommand = CreatedBy & { type: "replace-local-from-cloud" };
export type RemoteSnapshotMeta = CreatedBy & { name: string; fileId: string };

type BackupDescription = { id: string; createdAt: number; deviceName: string; label?: string; kind?: "auto" | "manual" };
/** A backup as listed in the index; the content is described by the file `fileId`. */
export type BackupMeta = BackupDescription & { name: string; fileId: string; folderId?: string; changedCount: number; deletedCount: number };
export type BackupFileEntry = { driveFileId: string; hash: string; size: number; mtime?: number };
export type BackupFileSource = Omit<BackupFileEntry, "driveFileId"> & { content: Content; mimeType: string };
export type BackupData = BackupDescription & {
  v: 1;
  /** The backup holds its own copies and does not point to the synced files. */
  snapshotFiles?: boolean;
  changedFiles: Record<string, BackupFileEntry>;
  deletedPaths: string[];
};

/** The cloud index while one operation works with it. */
export type RemoteState = {
  rootFolderId: string; filesFolderId: string; manifestFileId?: string;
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

// What this device remembers ----------------------------------------------------------

/** The version of a file both sides had after the last sync. */
export type SyncIndexEntry = {
  path: string;
  lastSyncedAt: number;
  lastSyncedHash: string;
  lastSyncedRemoteId?: string; lastSyncedRemoteRevision?: string;
  /** Its text, for combining edits from two devices. */
  baseSnapshot?: string; baseSnapshotHash?: string;
  deleted?: boolean;
  /** Left out of the sync on this device: its absence here says nothing about the cloud copy. */
  excluded?: boolean;
};

/** Times and sizes that let the next scan skip files nobody touched. */
export type SyncRecord = {
  path: string;
  deviceId: string;
  fileId?: string;
  deleted: boolean;
  lastSyncTime: number;
  lastKnownRemoteHash: string | null; lastKnownLocalHash: string | null;
  /** `updatedAt` of the index entry last synced; after a deletion, of the version that was deleted. */
  remoteUpdatedAt?: number;
  lastRemoteModified: number | null;
  /** The local file had this size at this time; together they tell whether it changed since. */
  lastLocalModified: number | null; lastLocalSize: number | null;
};

export type LocalSyncManifest = { version: 1; deviceId: string; updatedAt: number; records: Record<string, SyncRecord> };

/** A file that still has to be sent; see OfflineSyncQueue. */
export type SyncQueueItem = { id: string; type: "upload" | "delete" | "rename"; path: string; createdAt: number; deviceId: string; targetPath?: string };

export type SyncFailureEntry = { path: string; error: string; operation: string; firstFailedAt: number; lastFailedAt: number; count: number };

/** Remembers a Drive file the import has already dealt with, keyed by its Drive id. */
export type ExternalAdoptedEntry = {
  path: string;
  at: number;
  /** Revision that was imported; a newer revision is imported again. */
  revision?: string;
  /** Created by this plugin while importing, so never an import candidate itself. */
  own?: boolean;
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

export type StoredAuth = {
  access_token: string; token_type?: string; expires_at: number;
  refresh_token?: string;
  scope?: string;
  /** OAuth client that issued the tokens: a refresh only works with the same client. */
  client_id?: string; client_secret?: string;
};

export type PluginData = {
  auth?: StoredAuth;
  deviceId?: string;
  vaultId?: string;
  cloudLink?: CloudLink;
  initialSyncCompleted?: boolean;

  index?: Record<string, SyncIndexEntry>;
  localManifest?: LocalSyncManifest;
  pendingWrites?: Record<string, PendingWrite>;
  offlineQueue?: SyncQueueItem[];
  appliedCommandIds?: string[];

  syncStatus?: SyncStatus;
  syncFailures?: SyncFailureEntry[];

  /** What cloud watch saw last: the marker of the index, and what versions up to 1.3.4 compared instead. */
  lastRemoteManifestVersion?: string;
  lastRemoteUpdatedAt?: number; lastRemoteCommandId?: string;

  /** Start of the last successful "changed since" check for files added by other apps, and of the last complete listing. */
  lastExternalScanAt?: number; lastExternalFullScanAt?: number;
  externalAdopted?: Record<string, ExternalAdoptedEntry>;
};

export type StoredPluginData = PluginData & { settings?: Partial<DriveVaultSyncSettings> };

// Running and finished syncs ------------------------------------------------------------

export type InitialSyncDirection = "cloud-to-local" | "local-to-cloud";

export type SyncCounters = {
  uploads: number; downloads: number; localDeletes: number; remoteDeletes: number; conflicts: number; errors: number;
  /** Notes left for a later sync because the user was typing in them. */
  deferred: number;
};

export type SyncSummary = Omit<SyncCounters, "deferred"> & { startedAt: number; finishedAt?: number; durationMs?: number; deferred?: number; command?: string };

export type SyncStatus = {
  state: "disconnected" | "idle" | "syncing" | "error";
  lastStartedAt?: number; lastFinishedAt?: number; lastDurationMs?: number;
  lastError?: string;
  /** The last sync stopped because there was no connection, not because something is wrong. */
  offline?: boolean;
  lastSummary?: SyncSummary;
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

// Questions to the user -------------------------------------------------------------------

export type PlannedDeletion = { path: string; direction: "local" | "remote" };

/** A file in the vault folder on Drive that the index does not know. */
export type RemoteCleanupCandidate = {
  id: string; name: string; path: string; size?: number; modifiedTime: number | null;
  /** duplicate: the index uses another file (`keptFileId`) for this path. */
  reason: "duplicate" | "orphan";
  keptFileId?: string;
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

/** What a new install leaves out: device-specific state, the trash and this plugin's own folder with the sign-in. */
export function defaultIgnoredPaths(configDir: string, pluginDir?: string): string {
  const withoutSlash = (path: string) => path.replace(/\/+$/, "");
  const config = withoutSlash(configDir);
  const plugin = withoutSlash(pluginDir ?? `${config}/plugins/drive-vault-sync`);
  return [`${plugin}/`, ...["workspace.json", "workspace-mobile.json", "cache/"].map((name) => `${config}/${name}`), ".sync/", ".trash/"].join("\n");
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
