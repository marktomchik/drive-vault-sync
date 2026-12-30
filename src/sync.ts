import { App, MarkdownView, Notice, TFile } from "obsidian";
import { BackupWriter, GoogleDriveClient } from "./drive";
import {
  DEFAULT_EXTERNAL_MAX_BYTES,
  EXTERNAL_IMPORT_LIMIT,
  ExternalAdopted,
  ExternalPathResolver,
  alreadyAdopted,
  countSkipReasons,
  externalScanSince,
  findAllExternalFiles,
  findChangedExternalFiles,
  importExternalFiles,
  planExternalImport,
  trashOlderCopies
} from "./externalImport";
import { explainError } from "./errors";
import { googleErrorKind, isNetworkError } from "./googleRequest";
import { createLocalManifest, manifestFromIndex, trimSnapshots, updateRecordFromSync } from "./localManifest";
import { manifestChanged } from "./manifest";
import { MergeEngine } from "./merge";
import { OfflineSyncQueue } from "./offlineQueue";
import { baseHashOf, classify, isInterruptedWrite, PathState, SyncAction } from "./plan";
import { GoogleDriveProvider, mimeType, OutdatedIndexEntry } from "./provider";
import { SyncProgressTracker } from "./progress";
import { LocalVaultScanner, ScanCacheEntry } from "./scanner";
import { DEFAULT_RECENT_FIRST_DAYS, recentFirst, recentFirstMetas } from "./syncOrder";
import {
  BackupFileEntry, BackupFileSource, BackupMode, CloudLink, ConflictPolicy, ExternalImportMode, InitialSyncDirection, LocalFile, LocalFileMeta, LocalSyncManifest,
  ManifestSaveResult, PendingWrite, PlannedDeletion, RemoteFile, RemoteFileMeta, RemoteManifest, RemoteState, RemoteSyncCommand,
  SyncIndexEntry, SyncProgressState, SyncQueueItem, SyncRecord, SyncSummary
} from "./types";
import {
  byteSize, conflictPath, contentFor, getExtension, isLikelyText, isSafeVaultPath, Pace, sha256Hex, TaskPool, toBytes, unique, unstorableReason, writeVaultFileStrict
} from "./utils";
import { LargeDeletionModal, showConflictNotice, showManualConflictModal, showRemoteDeleteConflictModal } from "./modals";
import { t } from "./strings";

const MAX_SNAPSHOT_BYTES = 1024 * 1024;
/**
 * A note that is open in an editor and was saved this recently is treated as "being typed in":
 * the sync uploads it as usual but does not write cloud changes into it until the user pauses.
 * Obsidian saves the editor about 2 seconds after the last keystroke, so this is several pauses long.
 */
export const EDIT_QUIET_MS = 15000;

/** Thrown instead of overwriting a note the user is editing right now; the path is retried by a later sync. */
export class LocalEditInProgress extends Error {
  reported = false;
  constructor(public path: string, public reason: "typing" | "unsaved" | "changed" | "created" | "missing") {
    super(t("youAreEditingThisNoteCloud"));
    this.name = "LocalEditInProgress";
  }
}

/** The plugin was turned off or updated during a sync. Everything stays as after a sudden stop; the next sync continues. */
class SyncStopped extends Error {}

export type SyncEngineOptions = {
  app: App;
  scanner: LocalVaultScanner;
  drive: GoogleDriveClient;
  provider: GoogleDriveProvider;
  offlineQueue: OfflineSyncQueue;
  getRemoteFolderName: () => string;
  getVaultId: () => string;
  /** Which cloud copy this vault was last synced with. */
  getCloudLink?: () => CloudLink | undefined;
  setCloudLink?: (link: CloudLink) => Promise<void>;
  /** Written to disk before local notes are changed; see PendingWrite. */
  getPendingWrites?: () => Record<string, PendingWrite>;
  /** `later`: it is enough when this reaches the disk together with the rest of the sync state. */
  setPendingWrites?: (writes: Record<string, PendingWrite>, later?: boolean) => Promise<void>;
  /** True once this plugin instance must not touch anything any more. */
  isStopped?: () => boolean;
  /** Files transferred side by side. */
  getTransferConcurrency?: () => number;
  getIndex: () => Record<string, SyncIndexEntry>;
  setIndex: (index: Record<string, SyncIndexEntry>) => Promise<void>;
  getLocalManifest: () => LocalSyncManifest | undefined;
  setLocalManifest: (manifest: LocalSyncManifest) => Promise<void>;
  getOfflineQueueItems: () => SyncQueueItem[];
  getMaxDeletionPercent: () => number;
  getConflictPolicy: () => ConflictPolicy;
  getDeviceId: () => string;
  getDeviceName: () => string;
  getAppliedCommandIds: () => string[];
  setAppliedCommandIds: (ids: string[]) => Promise<void>;
  getBackupEnabled: () => boolean;
  getBackupMode: () => BackupMode;
  getBackupIntervalMinutes: () => number;
  getMaxBackups: () => number;
  appendLog: (message: string, details?: unknown) => Promise<void>;
  onProgress?: (state: SyncProgressState) => void;
  /** Records per-file failures (and clears entries for paths that synced cleanly). */
  persistFailures?: (failures: TransferFailure[], attemptedPaths: string[], operation: string) => Promise<void>;
  /** Files changed within this many days are transferred first; 0 turns the ordering off. */
  getRecentFirstDays?: () => number;

  // Import of files that other apps put into the vault folder (off unless the mode is "on").
  getExternalImportMode?: () => ExternalImportMode;
  /** False when the sign-in only sees files created by this plugin. */
  canSeeExternalFiles?: () => boolean;
  onExternalBlind?: () => void;
  isIgnoredPath?: (path: string) => boolean;
  getExternalMaxBytes?: () => number;
  getExternalTrashOriginals?: () => boolean;
  getExternalDedupe?: () => boolean;
  getExternalScanAt?: () => number | undefined;
  setExternalScanAt?: (time: number) => Promise<void>;
  shouldFullScanExternal?: (manual: boolean) => boolean;
  setExternalFullScanAt?: (time: number) => Promise<void>;
  getExternalAdopted?: () => ExternalAdopted;
  addExternalAdopted?: (entries: ExternalAdopted) => Promise<void>;
  /** True once after the user approved an import above the limit. */
  consumeExternalLargeImportApproval?: () => boolean;
  onExternalHeld?: (count: number) => void;
};

export type TransferFailure = { path: string; error: string };

/** What the first sync would do, counted without changing anything. */
export type FirstSyncPreview = {
  /** Files in the cloud copy; 0 when this account holds none yet. */
  cloudFiles: number;
  localFiles: number;
  /** Paths that exist on both sides. */
  common: number;
  looksLikeAnotherVault: boolean;
  /** Files to send when this vault is uploaded. */
  upload: number;
  /** When the cloud copy is downloaded: files missing here, files with other content here, files that already match. */
  download: number;
  replace: number;
  same: number;
  /** Cloud files whose names this device cannot store. */
  unstorable: number;
  /** Files that exist only on this device. */
  localOnly: string[];
};

type SyncCounters = {
  uploads: number;
  downloads: number;
  localDeletes: number;
  remoteDeletes: number;
  conflicts: number;
  errors: number;
  deferred: number;
};

/** Everything one operation works with. The sync state in `index` and `records` is saved only after the cloud index. */
type Run = {
  state: RemoteState;
  index: Record<string, SyncIndexEntry>;
  records: Record<string, SyncRecord>;
  counters: SyncCounters;
  failures: Map<string, string>;
  /** Paths that need no second look when the sync repeats because another device was working at the same time. */
  handled: Set<string>;
  deletedPaths: string[];
  /** Safety copies on Google Drive; opened with the first one. */
  backup?: BackupWriter;
  /** Google Drive has no space left: nothing more is uploaded in this run. */
  driveFull?: Error;
  /** Connection failures in a row. */
  offline: number;
  /** The index was behind the files; what that means is decided in another pass. */
  again: boolean;
};

const MAX_PASSES = 3;
const MAX_OFFLINE_FAILURES = 3;
/** Vaults with fewer files say too little to tell them apart. */
const MIN_FILES_TO_COMPARE = 5;

export class SyncEngine {
  private running = false;
  private localWrites = new Set<string>();
  private mergeEngine = new MergeEngine();
  private progress = new SyncProgressTracker((state) => this.options.onProgress?.(state));
  private externalResolver?: ExternalPathResolver;
  /** Follow-ups of an external import; they run only after the cloud index was saved. */
  private pendingAdopted?: ExternalAdopted;
  private pendingTrash?: string[];
  private pendingFullScanAt?: number;
  private pendingDedupe?: { state: RemoteState; paths: string[] | null };
  /** Messages already shown, so a problem that stays does not pop up with every automatic sync. */
  private shownNotices = new Map<string, string>();
  /** Hashes from the preview of the first sync, so the files are not read twice. */
  private previewedFiles?: Record<string, LocalFileMeta>;
  /** New or changed files the last scan found too large for this device. They are left alone, never taken for deleted. */
  private tooLarge = new Set<string>();
  private vaultWrites: Promise<void> = Promise.resolve();

  constructor(private options: SyncEngineOptions) {}

  isRunning(): boolean {
    return this.running;
  }

  getProgress(): SyncProgressState {
    return this.progress.getState();
  }

  /** Paths this engine wrote or deleted locally since the last call, so vault events for them can be ignored. */
  consumeLocalWrites(): Set<string> {
    const written = this.localWrites;
    this.localWrites = new Set();
    return written;
  }

  private assertRunning(): void {
    if (this.options.isStopped?.()) throw new SyncStopped(t("thePluginWasTurnedOff"));
  }

  private scan(withProgress = true): Promise<Record<string, LocalFileMeta>> {
    this.tooLarge.clear();
    return this.options.scanner.scan({
      cache: this.buildScanCache(),
      onProgress: withProgress ? (scanned, total) => this.progress.setScanProgress(scanned, total) : undefined,
      onTooLarge: (path) => this.tooLarge.add(path)
    });
  }

  private reportTooLarge(failures: Map<string, string>): void {
    for (const path of this.tooLarge) {
      if (failures.has(path)) continue;
      failures.set(path, t("theFileIsTooLargeFor"));
      this.progress.fail(path, t("theFileIsTooLargeFor"), "upload");
    }
  }

  private newPool(): TaskPool {
    return new TaskPool(Math.max(1, this.options.getTransferConcurrency?.() ?? 1));
  }

  /**
   * Files are downloaded side by side but written one after another. Obsidian looks for an existing file first and
   * writes then, so two names that differ only in letter case could otherwise overwrite each other.
   */
  private oneAtATime(write: () => Promise<void>): Promise<void> {
    const run = this.vaultWrites.then(write);
    this.vaultWrites = run.catch(() => undefined);
    return run;
  }

  private async writeLocal(path: string, content: string | ArrayBuffer): Promise<void> {
    this.assertRunning();
    this.localWrites.add(path);
    await writeVaultFileStrict(this.options.app.vault, path, content);
  }

  async syncNow(manual = false): Promise<SyncSummary | undefined> {
    if (this.running) {
      if (manual) new Notice(t("googleDriveSyncIsAlreadyRunning"));
      return;
    }
    this.running = true;
    const startedAt = Date.now();
    const counters = newCounters();
    const failures = new Map<string, string>();
    const handled = new Set<string>();
    this.progress.begin(t("sync"));
    let runError: string | undefined;
    try {
      await this.log("sync-engine-start", { manual });
      let attempted: string[] = [];
      for (let pass = 1; pass <= MAX_PASSES; pass += 1) {
        const result = await this.syncPass(manual, pass, counters, failures, handled);
        if (!result) return undefined;
        attempted = result.paths;
        if (!result.again) break;
        await this.log("sync-engine-repeat", { pass });
      }
      await this.options.offlineQueue.clear();
      counters.errors = failures.size;
      await this.log("sync-engine-finished", { ...counters });
      showConflictNotice(counters.conflicts);
      if (manual) new Notice(t("googleDriveSyncComplete"));
      const failed = [...failures].map(([path, error]) => ({ path, error }));
      await this.reportFailedTransfers(failed, "sync-engine-summary-failures", manual);
      await this.options.persistFailures?.(failed, attempted, "sync");
      return this.summary(startedAt, counters);
    } catch (error) {
      runError = explainError(error);
      throw error;
    } finally {
      this.running = false;
      this.progress.end(runError);
    }
  }

  /** One full comparison of this vault with the cloud. Returns undefined when the user cancelled it. */
  private async syncPass(
    manual: boolean, pass: number, counters: SyncCounters, failures: Map<string, string>, handled: Set<string>
  ): Promise<{ again: boolean; paths: string[] } | undefined> {
    this.progress.setStage("remote", t("readingTheCloudIndexFromGoogle"));
    const state = await this.options.provider.prepare();
    const pace = new Pace();
    await pace.rest();
    const run: Run = {
      state,
      index: { ...this.options.getIndex() },
      records: {},
      counters, failures, handled, deletedPaths: [], offline: 0, again: false
    };
    const localManifest = this.currentLocalManifest(run.index);
    run.records = localManifest.records;
    await pace.pause();
    this.assertSameVault(run);
    await pace.pause();

    let local = await this.scan();
    await pace.pause();
    this.reportTooLarge(failures);
    this.progress.setStage("planning", t("comparingThisVaultWithTheCloud"));
    const pending = { ...this.options.getPendingWrites?.() };
    if (await this.recoverInterruptedWrites(run, local, pending)) local = await this.scan(false);
    const externalScanAt = pass === 1 ? await this.importExternalFiles(state, local, manual) : undefined;
    const remoteChanges = await this.options.provider.listChanges();
    await this.log("sync-engine-state-loaded", {
      localCount: Object.keys(local).length,
      remoteCount: Object.keys(state.manifest.files).length,
      remoteChangeCount: remoteChanges.length
    });

    const command = this.pendingCommand(state.manifest);
    if (await this.applyRemoteCaseRenames(run, local)) local = await this.scan(false);
    await pace.pause();
    await this.applyLocalRenames(local, run);
    await pace.pause();
    this.markExcluded(run);
    await pace.pause();
    const statusOf = (path: string): PathState => ({
      local: local[path],
      remote: state.manifest.files[path],
      entry: run.index[path],
      record: run.records[path],
      pending: pending[path],
      missingMeansDeleted: command !== undefined
    });
    const known: string[] = [];
    for (const path of new Set([...Object.keys(local), ...remoteChanges.map((change) => change.path), ...Object.keys(run.index), ...Object.keys(run.records)])) {
      if (!handled.has(path) && isSafeVaultPath(path) && !this.isExcluded(path)) known.push(path);
      if (pace.due()) await pace.rest();
    }
    const paths = recentFirst(
      known,
      local,
      state.manifest.files,
      Date.now(),
      this.recentFirstDays()
    );
    await pace.pause();
    const actions = new Map<string, SyncAction>();
    for (const path of paths) {
      if (pace.due()) await pace.rest();
      let action = classify(statusOf(path));
      // Obsidian's file list can lag behind the disk (a syncing cloud folder, a locked file): then it is not a deletion.
      if (action === "delete-remote" && await this.existsOnDisk(path)) {
        await this.log("sync-engine-unlisted-file-kept", { path });
        action = "none";
      }
      if ((action === "download" || action === "conflict") && local[path] && await this.isMisreadCopy(path, state.manifest.files[path])) {
        await this.log("sync-engine-misread-copy-ignored", { path });
        action = "leave";
      }
      actions.set(path, action);
    }
    await this.log("sync-engine-paths-planned", { pathCount: paths.length });
    if (!await this.reviewDeletions(paths, actions, local, run)) {
      new Notice(t("googleDriveSyncCancelled"));
      return undefined;
    }

    this.progress.growTotalBy([...actions.values()].filter((action) => ["upload", "download", "conflict", "delete-conflict"].includes(action)).length);
    const plannedTotal = this.progress.getState().total;
    this.progress.setStage("transferring", plannedTotal > 0 ? t("transferringFiles") : t("everythingIsAlreadyInSync"), plannedTotal);
    await this.journalDownloads(paths, actions, local, state.manifest);
    const routineBackups = this.shouldCaptureRoutineBackups(state.manifest);
    const pool = this.newPool();
    for (const path of paths) {
      const action = actions.get(path) ?? "none";
      if (pace.due()) await pace.rest();
      const work = async () => {
        try {
          this.assertRunning();
          await this.syncPath(path, action, statusOf(path), run, routineBackups, manual);
          if (action !== "none") run.offline = 0;
        } catch (error) {
          await this.handlePathError(path, error, run, local[path] ? "upload" : "download");
        }
      };
      if (action === "upload" || action === "download") {
        await pool.add(work);
      } else if (action === "none") {
        await work();
      } else {
        // Deletions and conflicts touch more than one file or ask the user: nothing else runs meanwhile.
        await pool.idle();
        await work();
      }
    }
    await pool.idle();

    await this.finishBackup(run);
    this.progress.setStage("saving", t("savingTheSyncIndex"));
    const saved = await this.saveRun(run, localManifest);
    if (this.pendingAdopted) {
      await this.options.addExternalAdopted?.(this.pendingAdopted);
      this.pendingAdopted = undefined;
    }
    await this.finishExternalImport();
    if (externalScanAt !== undefined) await this.options.setExternalScanAt?.(externalScanAt);
    if (command) {
      await this.markCommandApplied(command.id);
      new Notice(t("driveVaultSyncReplacedTheCloud", { createdByDeviceName: command.createdByDeviceName }));
    }
    if (run.driveFull) throw run.driveFull;
    return { again: saved.changedByOthers || saved.contested.length > 0 || run.again, paths };
  }

  /** Carries out the decision for one path. */
  private async syncPath(path: string, action: SyncAction, status: PathState, run: Run, routineBackups: boolean, manual: boolean): Promise<void> {
    const { local, remote } = status;
    switch (action) {
      case "leave":
        return;
      case "none":
        if (local && remote) this.refreshRecord(run, path, local, remote);
        return;
      case "forget":
        // Nothing exists on either side (the cloud no longer even has a tombstone): forget the stale entry.
        await this.log("sync-engine-stale-entry-pruned", { path });
        delete run.index[path];
        delete run.records[path];
        return;
      case "gone":
        run.index[path] = { ...(run.index[path] ?? this.emptyEntry(path)), deleted: true };
        updateRecordFromSync(run.records, path, undefined, remote, this.options.getDeviceId(), true);
        return;
      case "settled":
        if (local && remote) await this.settle(path, local, remote, run);
        return;
      case "upload":
        if (!local) return;
        this.assertSpace(run);
        if (remote && !remote.deleted && routineBackups) await this.keepRemoteCopy(run, path, remote, true);
        await this.uploadLocal(path, local, run);
        return;
      case "download": {
        if (!remote) return;
        const reason = unstorableReason(path);
        if (reason) throw new Error(reason);
        if (local) await this.keepLocalCopy(run, path, local);
        await this.downloadRemote(path, remote, run, local?.hash ?? null);
        return;
      }
      case "delete-local":
        if (!local) return;
        await this.keepLocalCopy(run, path, local);
        await this.safeLocalDelete(path, run, local.hash);
        run.deletedPaths.push(path);
        return;
      case "delete-remote":
        if (!remote) return;
        await this.keepRemoteCopy(run, path, remote);
        await this.tombstoneRemote(path, run);
        run.deletedPaths.push(path);
        return;
      case "delete-conflict":
        if (local && remote) await this.resolveDeleteConflict(path, local, remote, run);
        return;
      case "conflict": {
        if (!local || !remote) return;
        await this.log("sync-engine-conflict-detected", { path, localHash: local.hash, remoteHash: remote.hash, baseHash: baseHashOf(status), manual });
        const resolved = await this.resolveConflict(path, status, run, manual);
        await this.log("sync-engine-conflict-resolved", { path, resolved });
        if (!resolved) {
          run.counters.conflicts += 1;
          run.handled.add(path);
          this.progress.note(path, "conflict", "skipped", t("changedOnBothSidesSkippedFor"));
        }
      }
    }
  }

  /** One broken file must not abort the whole sync, but without a sign-in or a connection going on is pointless. */
  private async handlePathError(path: string, error: unknown, run: Run, direction: "upload" | "download"): Promise<void> {
    if (error instanceof SyncStopped) throw error;
    if (error instanceof LocalEditInProgress) {
      // Not an error: the user is typing in this note. Its index entry is left untouched,
      // so the next sync compares it again and merges the cloud changes with what was typed.
      run.counters.deferred += 1;
      run.handled.add(path);
      if (!error.reported) this.progress.note(path, "download", "skipped", error.message);
      await this.log("sync-engine-path-deferred-while-editing", { path, reason: error.reason });
      return;
    }
    if (error instanceof OutdatedIndexEntry) {
      this.repairIndexEntry(path, run);
      await this.log("sync-engine-outdated-index-entry", { path });
      return;
    }
    const message = explainError(error);
    await this.log("sync-engine-path-failed", { path, error: rawError(error) });
    const kind = googleErrorKind(error);
    if (kind === "auth") throw error;
    if (kind === "full") run.driveFull ??= error as Error;
    if (isNetworkError(error)) {
      run.offline += 1;
      if (run.offline >= MAX_OFFLINE_FAILURES) throw error;
    } else {
      run.offline = 0;
    }
    run.failures.set(path, message);
    run.handled.add(path);
    this.progress.fail(path, message, direction);
  }

  private assertSpace(run: Run): void {
    if (run.driveFull) throw run.driveFull;
  }

  /** The file on Drive is this device's last upload, but the index describes an earlier one: an older index was saved over ours. */
  private repairIndexEntry(path: string, run: Run): void {
    const remote = run.state.manifest.files[path];
    const entry = run.index[path];
    if (!remote || !entry) return;
    run.state.manifest.files[path] = {
      ...remote,
      hash: baseHashOf({ entry, record: run.records[path] }) ?? remote.hash,
      size: run.records[path]?.lastLocalSize ?? remote.size,
      revision: entry.lastSyncedRemoteRevision,
      updatedAt: Date.now(),
      deviceId: this.options.getDeviceId(),
      deviceName: this.options.getDeviceName()
    };
    run.again = true;
  }

  /**
   * Saves the cloud index first and this device's sync state only afterwards. If the first step fails, the old state
   * still describes the last completed sync and the next one compares everything again.
   */
  private async saveRun(run: Run, localManifest: LocalSyncManifest): Promise<ManifestSaveResult> {
    await new Pace().rest();
    this.assertRunning();
    const { state } = run;
    let saved: ManifestSaveResult = { contested: [], changedByOthers: false };
    if (!state.loaded || !state.manifestFileId || manifestChanged(state.loaded, state.manifest)) {
      try {
        saved = await this.options.provider.save();
      } catch (error) {
        const message = explainError(error);
        await this.log("sync-engine-manifest-save-failed", { error: rawError(error) });
        this.showOnce("index", t("googleDriveSyncTheCloudIndex", { message }));
        throw error;
      }
      this.shownNotices.delete("index");
    }
    // Another device changed these at the same moment: with the old state they are compared again as a normal conflict.
    const previousIndex = this.options.getIndex();
    const previousRecords = this.options.getLocalManifest()?.records ?? {};
    for (const path of saved.contested) {
      restoreKey(run.index, previousIndex, path);
      restoreKey(run.records, previousRecords, path);
      run.handled.delete(path);
    }
    if (saved.contested.length > 0) await this.log("sync-engine-contested", { count: saved.contested.length });
    await this.saveLocalState(run, localManifest);
    return saved;
  }

  private async saveLocalState(run: Run, localManifest: LocalSyncManifest): Promise<void> {
    await new Pace().rest();
    // A sync without changes leaves the state alone, so the data file is not rewritten for nothing.
    const index = trimSnapshots(run.index, run.records);
    if (!sameEntries(index, this.options.getIndex())) await this.options.setIndex(index);
    const saved = this.options.getLocalManifest();
    if (!saved || !sameEntries(run.records, saved.records)) {
      await this.options.setLocalManifest({ ...localManifest, records: run.records, updatedAt: Date.now() });
    }
    // A file that failed may be half written: the next sync still needs to know that.
    const pending = Object.entries(this.options.getPendingWrites?.() ?? {});
    const unfinished = pending.filter(([path]) => run.failures.has(path));
    if (unfinished.length < pending.length) await this.options.setPendingWrites?.(Object.fromEntries(unfinished), true);
    await this.link(run.state);
  }

  private async link(state: RemoteState): Promise<void> {
    const { vaultId } = state.manifest;
    if (!state.manifestFileId || this.options.getCloudLink?.()?.vaultId === vaultId) return;
    await this.options.setCloudLink?.({ vaultId, linkedAt: Date.now() });
  }

  /** Stops before anything is touched when the cloud copy is missing or belongs to a different vault. */
  private assertSameVault(run: Run): void {
    const { state, index, records } = run;
    // Only the real Drive client reports what it loaded.
    if (!state.loaded) return;
    const known = knownLivePaths(index, records);
    if (!state.manifestFileId) {
      if (known.length === 0) return;
      throw new Error(t("theCloudIndexWasNotFound"));
    }
    const link = this.options.getCloudLink?.();
    if (link?.vaultId === state.manifest.vaultId || known.length === 0) return;
    const common = known.filter((path) => state.manifest.files[path]).length;
    const cloudFiles = Object.values(state.manifest.files).filter((file) => !file.deleted).length;
    const foreign = link
      ? common < known.length / 2
      : known.length >= MIN_FILES_TO_COMPARE && cloudFiles >= MIN_FILES_TO_COMPARE && common < known.length / 10;
    if (foreign) {
      throw new Error(t("theGoogleDriveFolderNowHolds", { remoteFolderName: this.options.getRemoteFolderName() }));
    }
  }

  /** Counts what the first sync would do, so it can be confirmed first. Changes no file here or in the cloud copy. */
  async previewFirstSync(direction: InitialSyncDirection): Promise<FirstSyncPreview> {
    this.progress.begin(t("countTheFiles"), ["remote", "scanning"]);
    let runError: string | undefined;
    try {
      this.progress.setStage("remote", t("readingTheCloudIndexFromGoogle"));
      const { manifest } = await this.options.drive.loadRemoteState(this.options.getRemoteFolderName(), this.options.getVaultId());
      const cloud = Object.values(manifest.files).filter((file) => !file.deleted && isSafeVaultPath(file.path) && !this.isExcluded(file.path));
      const preview: FirstSyncPreview = {
        cloudFiles: cloud.length, localFiles: 0, common: 0, looksLikeAnotherVault: false,
        upload: 0, download: 0, replace: 0, same: 0, unstorable: 0, localOnly: []
      };
      if (direction === "cloud-to-local" ? cloud.length === 0 : cloud.length > 0) return preview;
      const local = await this.scan();
      this.previewedFiles = local;
      preview.localFiles = Object.keys(local).length;
      preview.upload = Object.keys(local).filter((path) => isSafeVaultPath(path)).length;
      for (const remote of cloud) {
        const mine = local[remote.path];
        if (mine) preview.common += 1;
        if (mine && remote.hash && mine.hash === remote.hash) preview.same += 1;
        else if (unstorableReason(remote.path)) preview.unstorable += 1;
        else if (mine) preview.replace += 1;
        else preview.download += 1;
      }
      const inCloud = new Set(cloud.map((remote) => remote.path));
      preview.localOnly = Object.keys(local).filter((path) => !inCloud.has(path)).sort();
      const smaller = Math.min(preview.cloudFiles, preview.localFiles);
      preview.looksLikeAnotherVault = smaller >= MIN_FILES_TO_COMPARE && preview.common < smaller / 10;
      return preview;
    } catch (error) {
      runError = explainError(error);
      throw error;
    } finally {
      this.progress.end(runError);
    }
  }

  private isIgnored(path: string): boolean {
    return this.options.isIgnoredPath?.(path) ?? false;
  }

  /** Left alone in this sync: excluded in the settings, or too large for this device. */
  private isExcluded(path: string): boolean {
    return this.tooLarge.has(path) || this.isIgnored(path);
  }

  /** Remembers which synced files are left out now: once included again, they are not mistaken for deleted ones. */
  private markExcluded(run: Run): void {
    for (const [path, entry] of Object.entries(run.index)) {
      if (!entry.excluded && !entry.deleted && this.isIgnored(path)) run.index[path] = { ...entry, excluded: true };
    }
  }

  private async existsOnDisk(path: string): Promise<boolean> {
    const { adapter } = this.options.app.vault;
    const slash = path.lastIndexOf("/") + 1;
    // iCloud replaces files it moved off the device with a hidden placeholder.
    return await adapter.exists(path, true) || await adapter.exists(`${path.slice(0, slash)}.${path.slice(slash)}.icloud`, true);
  }

  /** Versions up to 1.3.4 damage text in other encodings than UTF-8. Such a copy of a local file must never replace it. */
  private async isMisreadCopy(path: string, remote: RemoteFileMeta | undefined): Promise<boolean> {
    if (!remote || remote.deleted || !isLikelyText(path)) return false;
    const content = await this.options.scanner.read(path);
    // Text that can be read without a loss arrives as a string.
    return typeof content !== "string" && await sha256Hex(new TextDecoder().decode(content)) === remote.hash;
  }

  /** Asks about unusually many deletions. What the user does not allow is brought back. False: the sync was cancelled. */
  private async reviewDeletions(paths: string[], actions: Map<string, SyncAction>, local: Record<string, LocalFileMeta>, run: Run): Promise<boolean> {
    const plan: PlannedDeletion[] = [];
    // Files moved on another device arrive under a new name with the same content: that is not a deletion.
    const arriving = new Map<string, number>();
    for (const path of paths) {
      const hash = run.state.manifest.files[path]?.hash;
      if (actions.get(path) === "download" && !local[path] && hash) arriving.set(hash, (arriving.get(hash) ?? 0) + 1);
    }
    const movedElsewhere = (path: string): boolean => {
      const left = arriving.get(local[path]?.hash ?? "") ?? 0;
      if (left > 0) arriving.set(local[path].hash, left - 1);
      return left > 0;
    };
    for (const path of paths) {
      const action = actions.get(path);
      if (action === "delete-local" && !movedElsewhere(path)) plan.push({ path, direction: "local" });
      if (action === "delete-remote") plan.push({ path, direction: "remote" });
    }
    if (plan.length === 0) return true;
    await this.log("sync-engine-deletion-plan", { count: plan.length });
    const known = knownLivePaths(run.index, run.records).filter((path) => !this.isExcluded(path));
    const percent = known.length === 0 ? 100 : (plan.length / known.length) * 100;
    // No synced file left in this vault: more likely an empty or unavailable folder than a decision to delete everything.
    // (A limit of 100 % is the user's way of saying “never ask”.)
    const emptied = this.options.getMaxDeletionPercent() < 100 && plan.some((item) => item.direction === "remote") && known.every((path) => !local[path]);
    if (!emptied && (plan.length <= 5 || percent <= this.options.getMaxDeletionPercent())) return true;
    this.progress.setDetail(t("waitingForYouToReviewThe"));
    const allowed = await new Promise<PlannedDeletion[] | null>((resolve) => {
      new LargeDeletionModal(this.options.app, plan, percent, resolve).open();
    });
    if (allowed === null) return false;
    const allowedKeys = new Set(allowed.map((item) => `${item.direction}:${item.path}`));
    for (const item of plan) {
      if (!allowedKeys.has(`${item.direction}:${item.path}`)) actions.set(item.path, item.direction === "local" ? "upload" : "download");
    }
    return true;
  }

  /** Notes which files are about to be overwritten; see PendingWrite. */
  private async journalDownloads(paths: string[], actions: Map<string, SyncAction>, local: Record<string, LocalFileMeta>, manifest: RemoteManifest): Promise<void> {
    if (!this.options.setPendingWrites) return;
    const writes = { ...this.options.getPendingWrites?.() };
    let changed = false;
    for (const path of paths) {
      const remote = manifest.files[path];
      if (actions.get(path) !== "download" || !remote) continue;
      writes[path] = { from: local[path]?.hash ?? null, to: remote.hash, remote: remote.hash };
      changed = true;
    }
    if (changed) await this.options.setPendingWrites(writes);
  }

  private async journalWrite(path: string, write: PendingWrite): Promise<void> {
    const pending = this.options.getPendingWrites?.() ?? {};
    const earlier = pending[path];
    // What is there now may be a cut-off write itself. It must not become the “old version”, or the missing part
    // would look like text the user deleted.
    const from = earlier && write.from !== earlier.to ? earlier.from : write.from;
    await this.options.setPendingWrites?.({ ...pending, [path]: { ...write, from } });
  }

  /** Keeps the scan cache valid, so an unchanged file is not read again with every sync. */
  private refreshRecord(run: Run, path: string, local: LocalFileMeta, remote: RemoteFileMeta): void {
    const record = run.records[path];
    if (record && record.lastLocalModified === local.mtime && record.lastLocalSize === local.size) return;
    updateRecordFromSync(run.records, path, local, remote, this.options.getDeviceId(), false);
  }

  /** Both sides hold the same content already (another tool synced it, or the state was reset): nothing is transferred. */
  private async settle(path: string, local: LocalFileMeta, remote: RemoteFileMeta, run: Run): Promise<void> {
    const entry = run.index[path];
    if (entry?.lastSyncedHash === local.hash && entry.lastSyncedRemoteId === remote.driveFileId) {
      run.index[path] = { ...entry, path, lastSyncedRemoteRevision: remote.revision, deleted: false, excluded: undefined };
    } else {
      const content = isMergeablePath(path) ? await this.options.scanner.read(path) : undefined;
      run.index[path] = await this.indexEntry(path, local.hash, remote.driveFileId, remote.revision, content);
    }
    updateRecordFromSync(run.records, path, local, remote, this.options.getDeviceId(), false);
  }

  /** The cloud reset an older plugin version announced and this device has not followed yet. */
  private pendingCommand(manifest: RemoteManifest): RemoteSyncCommand | undefined {
    const { command } = manifest;
    if (!command || command.type !== "replace-local-from-cloud") return undefined;
    if (command.createdByDeviceId === this.options.getDeviceId()) return undefined;
    return this.options.getAppliedCommandIds().includes(command.id) ? undefined : command;
  }

  /** Shows a lasting message, but not again and again while the same problem repeats. */
  private showOnce(key: string, message: string): void {
    if (this.shownNotices.get(key) === message) return;
    this.shownNotices.set(key, message);
    new Notice(message, 0);
  }

  // Safety copies --------------------------------------------------------------

  /**
   * Stores a version that is about to be replaced. Google Drive is the usual place; when it cannot take the copy,
   * the copy stays in this vault's hidden `.sync/backups` folder. Throws when neither works, so nothing is overwritten.
   * @param routine A copy that is only nice to have (the cloud version before an ordinary upload).
   * @param strict Accept Google Drive only.
   */
  private async keepCopy(run: Run, path: string, load: () => Promise<BackupFileSource | undefined>, { routine = false, strict = false } = {}): Promise<void> {
    if (!this.options.getBackupEnabled() || run.backup?.has(path)) return;
    if (run.driveFull && routine) return;
    let source: BackupFileSource | undefined;
    let problem = run.driveFull ? explainError(run.driveFull) : "";
    try {
      source = await load();
      if (!source) return;
      if (!run.driveFull) {
        run.backup ??= this.openBackup(run.state);
        await run.backup.add(path, source);
        return;
      }
    } catch (error) {
      if (strict || !source || googleErrorKind(error) === "auth" || isNetworkError(error)) throw error;
      if (googleErrorKind(error) === "full") run.driveFull = error as Error;
      problem = explainError(error);
    }
    await this.log("sync-engine-backup-failed", { path, error: problem });
    if (routine) return;
    await this.writeLocal(`${conflictBackupRoot(timestampPath(new Date()), path)}/before${isLikelyText(path) ? ".md" : ".bin"}`, source.content);
    this.showOnce("backup", t("googleDriveSyncTheBackupCopy", { problem }));
  }

  private openBackup(state: RemoteState, label?: string): BackupWriter {
    return this.options.drive.openBackup(state, {
      deviceId: this.options.getDeviceId(), deviceName: this.options.getDeviceName(), maxBackups: this.options.getMaxBackups(), label
    });
  }

  private keepLocalCopy(run: Run, path: string, meta: LocalFileMeta, options?: { strict?: boolean }): Promise<void> {
    return this.keepCopy(run, path, () => this.localBackupSource(path, meta), options);
  }

  private async keepRemoteCopy(run: Run, path: string, remote: RemoteFileMeta, routine = false, strict = false): Promise<void> {
    if (!this.options.getBackupEnabled() || run.backup?.has(path)) return;
    this.progress.start(path, "backup", t("keepingTheCloudVersionBeforeChanging"));
    try {
      await this.keepCopy(run, path, async () => {
        try {
          const { content } = await this.options.provider.download(path, baseHashOf({ entry: run.index[path], record: run.records[path] }));
          return this.remoteBackupSource(path, remote, content);
        } catch (error) {
          // Already gone from Google Drive: there is nothing left to keep.
          if (googleErrorKind(error) === "missing") return undefined;
          throw error;
        }
      }, { routine, strict });
    } catch (error) {
      if (error instanceof OutdatedIndexEntry) {
        this.progress.finish(path, "skipped");
        throw error;
      }
      this.progress.finish(path, "error", explainError(error));
      if (!routine || googleErrorKind(error) === "auth" || isNetworkError(error)) throw error;
      await this.log("sync-engine-backup-failed", { path, error: rawError(error) });
      return;
    }
    this.progress.finish(path);
  }

  private async localBackupSource(path: string, meta: LocalFileMeta): Promise<BackupFileSource | undefined> {
    const file = this.options.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return undefined;
    const content = await this.options.scanner.read(path);
    return {
      driveFileId: "", hash: await sha256Hex(content), size: byteSize(content), mtime: meta.mtime, content,
      mimeType: mimeType(path, typeof content === "string")
    };
  }

  private remoteBackupSource(path: string, meta: RemoteFileMeta, content: string | ArrayBuffer): BackupFileSource {
    return { driveFileId: "", hash: meta.hash, size: byteSize(content), mtime: meta.mtime, content, mimeType: mimeType(path, typeof content === "string") };
  }

  /** Lists this run's safety copies as one backup. */
  private async finishBackup(run: Run): Promise<void> {
    if (!this.options.getBackupEnabled() || (!run.backup && run.deletedPaths.length === 0)) return;
    this.progress.setStage("backup", t("savingABackupCopyToGoogle"));
    try {
      await (run.backup ?? this.openBackup(run.state)).finish(run.deletedPaths);
      this.shownNotices.delete("backup-list");
    } catch (error) {
      if (googleErrorKind(error) === "auth" || isNetworkError(error)) throw error;
      // The copies themselves are on Drive; only their list is missing.
      await this.log("sync-engine-backup-failed", { error: rawError(error) });
      this.showOnce("backup-list", t("googleDriveSyncTheBackupList", { error: explainError(error) }));
    }
  }

  private recentFirstDays(): number {
    return this.options.getRecentFirstDays?.() ?? DEFAULT_RECENT_FIRST_DAYS;
  }

  /**
   * Takes over files that other apps put into the vault folder. Only the cloud index changes here;
   * the normal sync that follows brings the content into the vault.
   * @returns The time to remember as the last check, or undefined when it has to be repeated.
   */
  private async importExternalFiles(state: RemoteState, local: Record<string, LocalFileMeta>, manual: boolean): Promise<number | undefined> {
    this.pendingTrash = undefined;
    this.pendingFullScanAt = undefined;
    this.pendingDedupe = undefined;
    if (this.options.getExternalImportMode?.() !== "on") return undefined;
    if (!this.options.canSeeExternalFiles?.()) {
      this.options.onExternalBlind?.();
      return undefined;
    }
    const startedAt = Date.now();
    this.pendingAdopted = undefined;
    try {
      if (!this.externalResolver?.matches(state.filesFolderId, state.rootFolderId)) {
        this.externalResolver = new ExternalPathResolver(this.options.drive, state.filesFolderId, state.rootFolderId);
      }
      const knownIds = new Set(Object.values(state.manifest.files).map((file) => file.driveFileId));
      if (state.manifestFileId) knownIds.add(state.manifestFileId);
      const adopted = this.options.getExternalAdopted?.() ?? {};
      const maxBytes = this.options.getExternalMaxBytes?.() ?? DEFAULT_EXTERNAL_MAX_BYTES;
      const isIgnored = (path: string) => this.isExcluded(path);
      const skip = alreadyAdopted(adopted);
      const since = externalScanSince(this.options.getExternalScanAt?.(), startedAt);
      const driveTimes = new Map<string, number>();
      const candidates = await findChangedExternalFiles(this.options.drive, this.externalResolver, since, knownIds, isIgnored, skip, driveTimes);
      if (this.options.shouldFullScanExternal?.(manual)) {
        const seenIds = new Set(candidates.map((candidate) => candidate.file.id));
        const missed = await findAllExternalFiles(this.options.drive, state.filesFolderId, knownIds, seenIds, isIgnored, skip, driveTimes);
        candidates.push(...missed);
        this.pendingFullScanAt = startedAt;
        await this.log("sync-engine-external-full-scan", { found: missed.length });
      }
      this.pendingDedupe = {
        state,
        paths: this.pendingFullScanAt !== undefined ? null : unique(candidates.map((candidate) => candidate.path))
      };
      if (candidates.length === 0) return startedAt;

      for (const { path } of candidates) {
        const known = state.manifest.files[path];
        if (!known || known.deleted || driveTimes.has(known.driveFileId)) continue;
        driveTimes.set(known.driveFileId, Date.parse((await this.options.drive.getFileInfo(known.driveFileId))?.modifiedTime ?? "") || 0);
      }
      const plan = planExternalImport(state.manifest, candidates, adopted, maxBytes, driveTimes);
      if (plan.plan.length > EXTERNAL_IMPORT_LIMIT && !this.options.consumeExternalLargeImportApproval?.()) {
        await this.log("sync-engine-external-import-held", { count: plan.plan.length });
        this.options.onExternalHeld?.(plan.plan.length);
        this.pendingFullScanAt = undefined;
        this.pendingDedupe = undefined;
        return undefined;
      }
      const result = await importExternalFiles(this.options.drive, state, plan, startedAt, {
        local,
        maxBytes,
        saveOwn: (entries) => this.options.addExternalAdopted?.(entries)
      });
      const incomplete = result.skipped.some((item) => item.reason === "download-failed" || item.reason === "upload-failed");
      this.pendingAdopted = result.adopted;
      this.pendingTrash = this.options.getExternalTrashOriginals?.() === false ? [] : result.trash;
      if (incomplete) this.pendingFullScanAt = undefined;
      await this.log("sync-engine-external-files", {
        added: result.added.length,
        updated: result.updated.length,
        skipped: countSkipReasons(result.skipped)
      });
      const imported = result.added.length + result.updated.length;
      if (imported > 0) new Notice(t("driveVaultSyncImportedAddedOutside", { imported }));
      return incomplete ? undefined : startedAt;
    } catch (error) {
      await this.log("sync-engine-external-scan-failed", { error: error instanceof Error ? error.message : String(error) });
      return undefined;
    }
  }

  /** Runs once the cloud index is safely saved: tidies up originals and older same-named copies. */
  private async finishExternalImport(): Promise<void> {
    const originals = this.pendingTrash ?? [];
    const fullScanAt = this.pendingFullScanAt;
    const dedupe = this.pendingDedupe;
    this.pendingTrash = undefined;
    this.pendingFullScanAt = undefined;
    this.pendingDedupe = undefined;
    let trashed = 0;
    let failed = 0;
    for (const id of originals) {
      try {
        await this.options.drive.trashFile(id);
        trashed++;
      } catch {
        failed++;
      }
    }
    if (trashed || failed) await this.log("sync-engine-external-originals-trashed", { trashed, failed });
    if (dedupe && (!dedupe.paths || dedupe.paths.length > 0) && this.options.getExternalDedupe?.() !== false) {
      try {
        const result = await trashOlderCopies(this.options.drive, dedupe.state, dedupe.paths, new Set(originals), Date.now());
        if (result.trashed || result.failed) {
          await this.log("sync-engine-older-copies-trashed", {
            full: !dedupe.paths,
            checked: result.checked,
            trashed: result.trashed,
            failed: result.failed,
            notes: result.paths.length
          });
        }
        if (result.trashed) {
          new Notice(t("driveVaultSyncMovedOlderOf", { trashed: result.trashed, count: result.paths.length }));
        }
      } catch (error) {
        await this.log("sync-engine-older-copies-failed", { error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (fullScanAt !== undefined) await this.options.setExternalFullScanAt?.(fullScanAt);
  }

  private async log(message: string, details?: unknown): Promise<void> {
    await this.options.appendLog(message, details);
  }

  /** Shows failed files, but does not repeat the same list after every automatic sync. */
  private async reportFailedTransfers(failures: TransferFailure[], logEvent: string, always = true): Promise<void> {
    if (failures.length === 0) {
      this.shownNotices.delete("failures");
      return;
    }
    await this.log(logEvent, { count: failures.length, files: failures });
    const shown = failures.slice(0, 8).map((item) => `• ${item.path}: ${item.error}`).join("\n");
    const more = failures.length > 8 ? t("andMoreSeeTheFailedFiles", { value: failures.length - 8 }) : "";
    if (always) this.shownNotices.delete("failures");
    this.showOnce("failures", t("googleDriveSyncFailedToTransfer", { count: failures.length, shown, more }));
  }

  private newRun(state: RemoteState, counters: SyncCounters): Run {
    return { state, index: {}, records: {}, counters, failures: new Map(), handled: new Set(), deletedPaths: [], offline: 0, again: false };
  }

  /**
   * Makes the cloud copy equal to this vault. The old files stay untouched until the new index is saved; any problem
   * before that leaves the cloud as it was.
   * @param firstSync True for the first upload of a vault: then an existing cloud copy is never replaced.
   */
  async resetCloudFromLocal({ firstSync = false } = {}): Promise<SyncSummary> {
    if (this.running) throw new Error(t("googleDriveSyncIsAlreadyRunning"));
    this.running = true;
    const startedAt = Date.now();
    const counters = newCounters();
    const title = firstSync ? t("uploadThisVaultToGoogleDrive") : t("replaceTheCloudCopyWithThis2");
    this.progress.begin(title, ["scanning", "remote", "backup", "transferring", "saving"]);
    let runError: string | undefined;
    try {
      const local = await this.scan();
      this.progress.setStage("remote", t("readingTheCloudIndexFromGoogle"));
      const state = await this.options.provider.prepare();
      const run = this.newRun(state, counters);
      this.reportTooLarge(run.failures);
      const live = Object.values(state.manifest.files).filter((remote) => !remote.deleted);
      if (firstSync && live.length > 0) {
        throw new Error(t("googleDriveAlreadyHoldsOfA", { count: live.length, remoteFolderName: this.options.getRemoteFolderName() }));
      }
      if (live.length > 0) await this.replaceCloud(local, live, run);
      else await this.fillCloud(local, run);
      new Notice(live.length > 0 ? t("googleDriveWasResetFromThis") : t("thisVaultWasUploadedToGoogle"));
      const failures = [...run.failures].map(([path, error]) => ({ path, error }));
      counters.errors = failures.length;
      await this.reportFailedTransfers(failures, "reset-cloud-from-local-summary");
      await this.options.persistFailures?.(failures, Object.keys(local), "reset-cloud-from-local");
      return this.summary(startedAt, counters, "reset-cloud-from-local");
    } catch (error) {
      runError = explainError(error);
      throw error;
    } finally {
      this.previewedFiles = undefined;
      this.running = false;
      this.progress.end(runError);
    }
  }

  /** First upload into an empty folder. Repeating it after a failure continues with what already arrived. */
  private async fillCloud(local: Record<string, LocalFileMeta>, run: Run): Promise<void> {
    const paths = Object.keys(local).filter((path) => isSafeVaultPath(path));
    this.progress.setStage("transferring", t("uploadingThisVault"), paths.length);
    this.progress.growTotalBy(paths.length);
    const pool = this.newPool();
    for (const path of paths) {
      await pool.add(async () => {
        try {
          this.assertRunning();
          await this.uploadLocal(path, local[path], run);
          run.offline = 0;
        } catch (error) {
          await this.handlePathError(path, error, run, "upload");
          this.assertSpace(run);
        }
      });
    }
    await pool.idle();
    this.progress.setStage("saving", t("savingTheNewCloudIndex"));
    await this.saveRun(run, createLocalManifest(this.options.getDeviceId()));
  }

  private async replaceCloud(local: Record<string, LocalFileMeta>, live: RemoteFileMeta[], run: Run): Promise<void> {
    const { state } = run;
    const { drive } = this.options;
    const paths = Object.keys(local).filter((path) => isSafeVaultPath(path));
    const created: string[] = [];
    let saving = false;
    try {
      if (paths.length === 0) throw new Error(t("thisVaultHasNoFiles"));
      this.progress.setDetail(t("savingASnapshotOfTheCurrent"));
      await drive.createManifestSnapshot(state, this.options.getDeviceId(), this.options.getDeviceName());
      this.progress.setStage("backup", t("backingUpTheCloudFilesThat"));
      const outdated = live.filter((remote) => local[remote.path]?.hash !== remote.hash && !this.isExcluded(remote.path));
      this.progress.growTotalBy(outdated.length + paths.length);
      for (const remote of outdated) await this.keepRemoteCopy(run, remote.path, remote, false, true);
      await run.backup?.finish(outdated.filter((remote) => !local[remote.path]).map((remote) => remote.path));

      this.progress.setStage("transferring", t("uploadingThisVault"));
      const files = { ...state.manifest.files };
      for (const path of paths) {
        this.assertRunning();
        const current = files[path];
        if (current && !current.deleted && current.hash === local[path].hash) {
          await this.settle(path, local[path], current, run);
          this.progress.markDone(path, "upload");
          continue;
        }
        const content = await this.options.scanner.read(path);
        const sent = await this.describeSentContent(local[path], content);
        this.progress.start(path, "upload");
        const uploaded = await drive.createVaultFile(path, content, mimeType(path, typeof content === "string"), state.filesFolderId, sent.forCloud.hash);
        created.push(uploaded.id);
        this.progress.finish(path);
        files[path] = {
          path, driveFileId: uploaded.id, hash: sent.forCloud.hash, size: sent.forCloud.size, mtime: sent.forCloud.mtime,
          revision: uploaded.headRevisionId, deleted: false, updatedAt: Date.now(),
          deviceId: this.options.getDeviceId(), deviceName: this.options.getDeviceName()
        };
        run.index[path] = await this.indexEntry(path, sent.forRecord.hash, uploaded.id, uploaded.headRevisionId, content);
        updateRecordFromSync(run.records, path, sent.forRecord, files[path], this.options.getDeviceId(), false);
        run.counters.uploads += 1;
      }
      for (const remote of live) {
        if (local[remote.path] || this.isExcluded(remote.path) || !isSafeVaultPath(remote.path)) continue;
        files[remote.path] = {
          ...remote, deleted: true, deletedAt: Date.now(), updatedAt: Date.now(),
          deviceId: this.options.getDeviceId(), deviceName: this.options.getDeviceName()
        };
        run.index[remote.path] = { ...this.emptyEntry(remote.path), deleted: true };
        run.counters.remoteDeletes += 1;
      }
      // Other devices recognise the change by this id and stop instead of mixing two vaults.
      const related = live.filter((remote) => local[remote.path]).length >= live.length / 2;
      state.manifest = { ...state.manifest, files, command: undefined, ...(related ? {} : { vaultId: `${this.options.getVaultId()}-${Date.now()}` }) };
      this.progress.setStage("saving", t("savingTheNewCloudIndex"));
      saving = true;
      await this.saveRun(run, createLocalManifest(this.options.getDeviceId()));
    } catch (error) {
      await this.log("reset-cloud-from-local-failed", { error: rawError(error) });
      if (!saving || !await this.cloudUses(created)) {
        for (const id of created) await drive.trashFile(id).catch(() => undefined);
      }
      throw new Error(t("nothingWasReplacedOnGoogleDrive", { error: explainError(error) }));
    }
    // The old versions are no longer needed; the Google Drive trash keeps them for 30 days.
    const used = new Set(Object.values(state.manifest.files).filter((file) => !file.deleted).map((file) => file.driveFileId));
    for (const remote of live) {
      if (!used.has(remote.driveFileId) && !this.isExcluded(remote.path)) await drive.trashFile(remote.driveFileId).catch(() => undefined);
    }
  }

  /** After an unclear save: true when the index may already point to these files, so they must stay. */
  private async cloudUses(fileIds: string[]): Promise<boolean> {
    try {
      const { manifest } = await this.options.provider.prepare();
      const ids = new Set(fileIds);
      return Object.values(manifest.files).some((file) => ids.has(file.driveFileId));
    } catch {
      return true;
    }
  }

  /**
   * @param keepLocalPaths Local-only files to keep and upload.
   * @param trashLocalPaths Local-only files the user agreed to lose. With this list, any other local-only file is kept:
   * it appeared after the question was asked. Without it, everything that is not in `keepLocalPaths` goes to the trash.
   */
  async resetLocalFromCloud(keepLocalPaths: string[], trashLocalPaths?: string[]): Promise<SyncSummary> {
    if (this.running) throw new Error(t("googleDriveSyncIsAlreadyRunning"));
    this.running = true;
    const startedAt = Date.now();
    const counters = newCounters();
    this.progress.begin(t("replaceThisVaultWithTheCloud2"), ["scanning", "remote", "backup", "transferring", "saving"]);
    let runError: string | undefined;
    try {
      const local = await this.scan();
      this.progress.setStage("remote", t("readingTheCloudIndexFromGoogle"));
      const state = await this.options.provider.prepare();
      const run = this.newRun(state, counters);
      this.reportTooLarge(run.failures);
      const listActive = () => Object.values(state.manifest.files).filter((remote) => !remote.deleted && isSafeVaultPath(remote.path) && !this.isExcluded(remote.path));
      if (listActive().length === 0) {
        throw new Error(t("thereIsNoSyncedVaultIn"));
      }
      const keep = new Set(keepLocalPaths);
      if (trashLocalPaths) {
        const agreed = new Set(trashLocalPaths);
        for (const path of Object.keys(local)) {
          const remote = state.manifest.files[path];
          if ((!remote || remote.deleted) && !agreed.has(path)) keep.add(path);
        }
      }
      // Only back up local files that the reset would actually overwrite or delete.
      const atRisk = Object.keys(local).filter((path) => {
        const remote = state.manifest.files[path];
        return !remote || remote.deleted ? !keep.has(path) : remote.hash !== local[path].hash;
      });
      if (this.options.getBackupEnabled() && atRisk.length > 0) {
        this.progress.setStage("backup", t("backingUpLocalFilesThatWill"));
        this.progress.growTotalBy(atRisk.length);
        try {
          for (const path of atRisk) {
            this.progress.start(path, "backup", t("readingTheLocalVersion"));
            await this.keepLocalCopy(run, path, local[path], { strict: true });
            this.progress.finish(path);
          }
          await run.backup?.finish([]);
          await this.options.provider.save(); // the backup must be listed before anything here changes
        } catch (error) {
          await this.log("reset-local-from-cloud-backup-failed", { error: rawError(error) });
          throw new Error(t("nothingWasChangedInThisVault", { error: explainError(error) }));
        }
        run.backup = undefined;
      }
      // Read again: saving may have brought in changes other devices made meanwhile.
      const active = listActive();
      // Files whose content already matches the cloud are kept as they are instead of being downloaded again.
      const upToDate = new Set(active.filter((remote) => remote.hash && local[remote.path]?.hash === remote.hash).map((remote) => remote.path));
      let keptCount = 0;
      await this.log("reset-local-from-cloud-plan", { cloudFiles: active.length, alreadyUpToDate: upToDate.size, toDownload: active.length - upToDate.size });
      const localOnly = atRisk.filter((path) => !state.manifest.files[path] || state.manifest.files[path].deleted);
      this.progress.growTotalBy(active.length - upToDate.size + keep.size + localOnly.length);
      this.progress.setStage("transferring", t("downloadingTheCloudCopy"));
      for (const path of localOnly) {
        this.assertRunning();
        await this.safeLocalDelete(path, run);
      }
      const pool = this.newPool();
      for (const remote of recentFirstMetas(active, Date.now(), this.recentFirstDays())) {
        await pool.add(async () => {
          const { path } = remote;
          try {
            this.assertRunning();
            if (upToDate.has(path)) {
              if (await this.indexUnchangedFile(remote, local[path], run)) {
                keptCount += 1;
                return;
              }
              this.progress.growTotalBy(1);
            }
            const reason = unstorableReason(path);
            if (reason) throw new Error(reason);
            await this.downloadRemote(path, remote, run);
            run.offline = 0;
          } catch (error) {
            await this.handlePathError(path, error, run, "download");
          }
        });
      }
      await pool.idle();
      if (keep.size > 0) {
        this.progress.setDetail(t("uploadingTheLocalOnlyFilesYou"));
        const afterDownload = await this.scan(false);
        for (const path of keep) {
          const meta = afterDownload[path];
          const remote = state.manifest.files[path];
          if (!meta || !isSafeVaultPath(path) || (remote && !remote.deleted)) continue;
          try {
            this.assertSpace(run);
            await this.uploadLocal(path, meta, run);
          } catch (error) {
            await this.handlePathError(path, error, run, "upload");
          }
        }
      }
      this.progress.setStage("saving", t("savingTheSyncIndex"));
      await this.saveRun(run, createLocalManifest(this.options.getDeviceId()));
      const { command } = state.manifest;
      if (command) await this.markCommandApplied(command.id);
      await this.log("reset-local-from-cloud-kept", { alreadyUpToDate: keptCount, downloaded: counters.downloads });
      new Notice(keptCount > 0
        ? t("googleDriveDownloadedWereAlreadyUp", { downloads: counters.downloads, keptCount })
        : t("thisVaultWasResetFromGoogle"));
      const failures = [...run.failures].map(([path, error]) => ({ path, error }));
      counters.errors = failures.length;
      await this.reportFailedTransfers(failures, "reset-local-from-cloud-summary");
      await this.options.persistFailures?.(failures, [...active.map((remote) => remote.path), ...keep], "reset-local-from-cloud");
      return this.summary(startedAt, counters, "reset-local-from-cloud");
    } catch (error) {
      runError = explainError(error);
      throw error;
    } finally {
      this.previewedFiles = undefined;
      this.running = false;
      this.progress.end(runError);
    }
  }

  /** Records a local file that already matches the cloud; false when it can no longer be read. */
  private async indexUnchangedFile(remote: RemoteFileMeta, localMeta: LocalFileMeta, run: Run): Promise<boolean> {
    try {
      const content = localMeta.isText ? await this.options.scanner.read(remote.path) : undefined;
      run.index[remote.path] = await this.indexEntry(remote.path, remote.hash, remote.driveFileId, remote.revision, content);
      updateRecordFromSync(run.records, remote.path, localMeta, remote, this.options.getDeviceId(), false);
      return true;
    } catch {
      return false;
    }
  }

  async listLocalOnlyPaths(): Promise<string[]> {
    this.progress.begin(t("findFilesThatExistOnlyOn"), ["scanning", "remote"]);
    let runError: string | undefined;
    try {
      const local = await this.scan();
      this.progress.setStage("remote", t("readingTheCloudIndexFromGoogle"));
      const state = await this.options.drive.loadRemoteState(this.options.getRemoteFolderName(), this.options.getVaultId());
      return Object.keys(local).filter((path) => {
        const remote = state.manifest.files[path];
        return !remote || remote.deleted;
      }).sort();
    } catch (error) {
      runError = explainError(error);
      throw error;
    } finally {
      this.progress.end(runError);
    }
  }

  async createManualBackup(label: string): Promise<void> {
    if (this.running) throw new Error(t("googleDriveSyncIsAlreadyRunning"));
    this.running = true;
    this.progress.begin(t("manualBackup", { label }), ["scanning", "remote", "backup", "saving"]);
    let runError: string | undefined;
    try {
      const local = await this.scan();
      this.progress.setStage("remote", t("readingTheCloudIndexFromGoogle"));
      const state = await this.options.drive.loadRemoteState(this.options.getRemoteFolderName(), this.options.getVaultId());
      this.progress.setStage("backup", t("uploadingAFullCopyOfThis"));
      this.progress.growTotalBy(Object.keys(local).length);
      const backup = this.openBackup(state, label);
      for (const [path, meta] of Object.entries(local)) {
        this.assertRunning();
        if (this.options.scanner.isTooLarge(meta.size)) {
          this.tooLarge.add(path);
          continue;
        }
        // One file at a time, so a large vault does not have to fit into memory.
        const source = await this.localBackupSource(path, meta);
        if (source) await backup.add(path, source);
        this.progress.markDone(path, "backup");
      }
      await backup.finish([]);
      this.progress.setStage("saving", t("savingTheBackupList"));
      await this.options.drive.saveManifest(state);
      const missing = new Map<string, string>();
      this.reportTooLarge(missing);
      await this.reportFailedTransfers([...missing].map(([path, error]) => ({ path, error })), "manual-backup-summary");
    } catch (error) {
      runError = explainError(error);
      throw error;
    } finally {
      this.running = false;
      this.progress.end(runError);
    }
  }

  async restoreFromBackup(backupFileId: string): Promise<void> {
    await this.restore(t("restoreFromBackup"), backupFileId);
  }

  async restoreFileFromBackup(backupFileId: string, path: string): Promise<void> {
    await this.restore(t("restoreOneFileFromBackup"), backupFileId, path);
  }

  /** Brings back one file or all files of a backup. The versions they replace are backed up first; other files stay. */
  private async restore(title: string, backupFileId: string, onlyPath?: string): Promise<void> {
    if (this.running) throw new Error(t("googleDriveSyncIsAlreadyRunning"));
    this.running = true;
    this.progress.begin(title, ["remote", "transferring", "saving"]);
    let runError: string | undefined;
    try {
      this.progress.setStage("remote", t("readingTheBackupContents"));
      const data = await this.options.drive.loadBackupData(backupFileId);
      const entries = Object.entries(data.changedFiles ?? {}).filter(([path]) => onlyPath === undefined || path === onlyPath);
      if (onlyPath !== undefined && entries.length === 0) throw new Error(t("thisFileIsNotAvailableIn"));
      const run = this.newRun(await this.options.provider.prepare(), newCounters());
      run.index = { ...this.options.getIndex() };
      const localManifest = this.currentLocalManifest(run.index);
      run.records = localManifest.records;
      this.progress.setStage("transferring", t("restoringFiles"), entries.length);
      this.progress.growTotalBy(entries.length);
      for (const [path, entry] of entries) {
        this.progress.start(path, "download", t("fromBackup"));
        try {
          await this.restorePath(path, entry, run);
          run.offline = 0;
          this.progress.finish(path);
        } catch (error) {
          await this.handlePathError(path, error, run, "download");
        }
      }
      this.progress.setStage("saving", t("savingTheSyncState"));
      await this.finishBackup(run);
      await this.saveRun(run, localManifest);
      const failures = [...run.failures].map(([path, error]) => ({ path, error }));
      if (failures.length === 0) return;
      await this.reportFailedTransfers(failures, "restore-summary");
      throw new Error(failures.length === entries.length
        ? t("nothingCouldBeRestored", { error: failures[0].error })
        : t("ofFilesWereRestoredCouldNot", { count: entries.length - failures.length, count2: entries.length, count3: failures.length, list: failures.map((item) => item.path).slice(0, 5).join(", ") }));
    } catch (error) {
      runError = explainError(error);
      throw error;
    } finally {
      this.running = false;
      this.progress.end(runError);
    }
  }

  private async restorePath(path: string, entry: BackupFileEntry, run: Run): Promise<void> {
    if (!isSafeVaultPath(path)) throw new Error(t("thisFileNameIsNotAllowed"));
    const reason = unstorableReason(path);
    if (reason) throw new Error(reason);
    const bytes = await this.options.drive.downloadFile(entry.driveFileId, entry.size);
    const hash = await sha256Hex(bytes);
    // Backups made by versions up to 1.3.4 describe text after decoding.
    if (hash !== entry.hash && !(isLikelyText(path) && await sha256Hex(new TextDecoder().decode(bytes)) === entry.hash)) {
      throw new Error(t("theBackupCopyIsDamagedOr"));
    }
    const remote = run.state.manifest.files[path];
    const live = remote && !remote.deleted ? remote : undefined;
    const known = baseHashOf({ entry: run.index[path], record: run.records[path] });
    const file = this.options.app.vault.getAbstractFileByPath(path);
    const current = file instanceof TFile ? await this.options.scanner.read(path) : undefined;
    const currentHash = current === undefined ? null : await sha256Hex(current);
    if (currentHash !== hash) {
      if (file instanceof TFile && current !== undefined) {
        await this.keepCopy(run, path, async () => ({
          driveFileId: "", hash: currentHash ?? "", size: byteSize(current), mtime: file.stat.mtime, content: current,
          mimeType: mimeType(path, typeof current === "string")
        }));
      }
      await this.journalWrite(path, { from: currentHash, to: hash, remote: "" });
      await this.writeLocal(path, contentFor(path, bytes));
    }
    // The next sync must see the restored text as the newest edit. Only a cloud change this device has never seen
    // (another device's work) is left to the normal conflict handling.
    if (!live) {
      run.index[path] = { ...this.emptyEntry(path), deleted: true };
      updateRecordFromSync(run.records, path, undefined, remote, this.options.getDeviceId(), true);
    } else if (known === null || live.hash === known || live.hash === currentHash) {
      run.index[path] = await this.indexEntry(path, live.hash, live.driveFileId, live.revision, undefined);
      updateRecordFromSync(run.records, path, { path, hash: live.hash, size: 0, extension: "", mtime: 0, isText: false }, live, this.options.getDeviceId(), false);
    }
  }

  /** Builds a (mtime, size) -> hash cache from the last known local state, so scan() can skip unchanged files. */
  private buildScanCache(): Record<string, ScanCacheEntry> {
    const manifest = this.options.getLocalManifest();
    const cache: Record<string, ScanCacheEntry> = {};
    // Read a moment ago for the preview; a file saved since then has another time and is read again.
    for (const [path, { mtime, size, hash }] of Object.entries(this.previewedFiles ?? {})) {
      if (mtime !== undefined) cache[path] = { mtime, size, hash };
    }
    if (!manifest) return cache;
    for (const record of Object.values(manifest.records)) {
      if (record.deleted) continue;
      if (record.lastLocalModified == null || record.lastLocalSize == null || record.lastKnownLocalHash == null) continue;
      cache[record.path] = { mtime: record.lastLocalModified, size: record.lastLocalSize, hash: record.lastKnownLocalHash };
    }
    return cache;
  }

  private currentLocalManifest(index: Record<string, SyncIndexEntry>): LocalSyncManifest {
    const existing = this.options.getLocalManifest();
    if (existing?.version === 1) {
      return {
        ...existing,
        records: { ...existing.records }
      };
    }
    const migrated = Object.keys(index).length > 0
      ? manifestFromIndex(index, this.options.getDeviceId())
      : createLocalManifest(this.options.getDeviceId());
    return migrated;
  }

  private shouldCaptureRoutineBackups(manifest: RemoteManifest): boolean {
    const mode = this.options.getBackupMode();
    if (mode === "every-sync") return true;
    if (mode === "safety-only") return false;
    const intervalMs = Math.max(1, this.options.getBackupIntervalMinutes()) * 60 * 1000;
    const latestBackupAt = Math.max(0, ...(manifest.backups ?? []).map((backup) => backup.createdAt));
    return latestBackupAt === 0 || Date.now() - latestBackupAt >= intervalMs;
  }

  /**
   * Another device changed only upper or lower case letters of a name. Where the system ignores letter case both names
   * are the same file, so it is renamed here; deleting one and downloading the other would remove both.
   */
  private async applyRemoteCaseRenames(run: Run, local: Record<string, LocalFileMeta>): Promise<boolean> {
    const { vault } = this.options.app;
    const { files } = run.state.manifest;
    const deletedHere = Object.keys(local).filter((path) => files[path]?.deleted);
    if (deletedHere.length === 0) return false;
    const liveByLowerCase = new Map(Object.values(files).filter((file) => !file.deleted).map((file) => [file.path.toLowerCase(), file.path]));
    let renamed = false;
    for (const path of deletedHere) {
      const target = liveByLowerCase.get(path.toLowerCase());
      if (!target || local[target] || !isSafeVaultPath(target)) continue;
      try {
        const from = path.split("/");
        const to = target.split("/");
        for (let depth = 0; depth < to.length; depth += 1) {
          if (from[depth] === to[depth]) continue;
          const before = [...to.slice(0, depth), from[depth]].join("/");
          const after = to.slice(0, depth + 1).join("/");
          const item = vault.getAbstractFileByPath(before);
          const sameItem = await vault.adapter.exists(after) && !await vault.adapter.exists(after, true);
          if (!sameItem) break;
          if (!item) continue;
          this.localWrites.add(before);
          this.localWrites.add(after);
          await vault.rename(item, after);
          renamed = true;
        }
        if (!(vault.getAbstractFileByPath(target) instanceof TFile)) continue;
        const { index, records } = run;
        if (index[path]) index[target] = { ...index[path], path: target };
        if (records[path]) records[target] = { ...records[path], path: target };
        index[path] = { ...(index[path] ?? this.emptyEntry(path)), deleted: true };
        updateRecordFromSync(records, path, undefined, files[path], this.options.getDeviceId(), true);
        this.progress.note(target, "rename", "done", t("movedFrom", { path }));
      } catch (error) {
        await this.log("sync-engine-case-rename-failed", { path, error: rawError(error) });
      }
    }
    return renamed;
  }

  /** Recognises files that were moved or renamed here, so the cloud file is moved instead of uploaded again. */
  private async applyLocalRenames(local: Record<string, LocalFileMeta>, run: Run): Promise<void> {
    const { index, records } = run;
    const { files } = run.state.manifest;
    const missingByHash = new Map<string, RemoteFileMeta[]>();
    for (const [oldPath, remote] of Object.entries(files)) {
      if (local[oldPath] || remote.deleted || !isSafeVaultPath(oldPath) || this.isExcluded(oldPath)) continue;
      if (baseHashOf({ entry: index[oldPath], record: records[oldPath] }) !== remote.hash) continue;
      const bucket = missingByHash.get(remote.hash) ?? [];
      bucket.push(remote);
      missingByHash.set(remote.hash, bucket);
    }
    if (missingByHash.size === 0) return;

    const added = Object.keys(local).filter((path) => isSafeVaultPath(path) && (!files[path] || files[path].deleted) && missingByHash.has(local[path].hash));
    const takeCandidate = (newPath: string, sameName: boolean): RemoteFileMeta | undefined => {
      const candidates = missingByHash.get(local[newPath].hash) ?? [];
      const position = sameName ? candidates.findIndex((remote) => baseName(remote.path) === baseName(newPath)) : candidates.length - 1;
      return position < 0 ? undefined : candidates.splice(position, 1)[0];
    };
    // Files with identical content are told apart by their names first; whatever is left can be paired freely.
    const pairs = added.map((newPath) => ({ newPath, source: takeCandidate(newPath, true) }));
    for (const pair of pairs) pair.source ??= takeCandidate(pair.newPath, false);
    for (const { newPath, source } of pairs) {
      if (!source || await this.existsOnDisk(source.path)) continue;
      const oldPath = source.path;
      this.progress.start(newPath, "rename", t("movedFrom2", { oldPath }));
      try {
        await this.options.provider.rename(oldPath, newPath);
      } catch (error) {
        this.progress.finish(newPath, "error", explainError(error));
        if (googleErrorKind(error) === "auth" || isNetworkError(error)) throw error;
        // Without the move the file is uploaded under its new name and deleted under the old one.
        await this.log("sync-engine-rename-failed", { path: newPath, error: rawError(error) });
        continue;
      }
      this.progress.finish(newPath);
      const renamed = files[newPath];
      index[newPath] = { ...(index[oldPath] ?? this.emptyEntry(newPath)), path: newPath, lastSyncedHash: renamed.hash, lastSyncedRemoteId: renamed.driveFileId, lastSyncedRemoteRevision: renamed.revision, lastSyncedAt: Date.now(), deleted: false };
      index[oldPath] = { ...(index[oldPath] ?? this.emptyEntry(oldPath)), deleted: true, lastSyncedAt: Date.now() };
      updateRecordFromSync(records, newPath, local[newPath], renamed, this.options.getDeviceId(), false);
      updateRecordFromSync(records, oldPath, undefined, files[oldPath], this.options.getDeviceId(), true);
      run.counters.uploads += 1;
    }
  }

  private async uploadLocal(path: string, localMeta: LocalFileMeta, run: Run): Promise<void> {
    const content = await this.options.scanner.read(path);
    // The note may have changed since the scan (the user kept typing): the cloud and the sync
    // baseline must describe the bytes actually sent, never the older scan result.
    const sent = await this.describeSentContent(localMeta, content);
    if (sent.changedSinceScan) await this.log("sync-engine-upload-newer-than-scan", { path });
    const localFile: LocalFile = { ...sent.forCloud, content };
    this.progress.start(path, "upload");
    try {
      await this.options.provider.upload(localFile);
    } catch (error) {
      this.progress.finish(path, "error", explainError(error));
      if (isNetworkError(error)) await this.options.offlineQueue.enqueue("upload", path);
      throw error;
    }
    this.progress.finish(path);
    const uploadedMeta = run.state.manifest.files[path];
    run.index[path] = await this.indexEntry(path, sent.forRecord.hash, uploadedMeta?.driveFileId, uploadedMeta?.revision, content);
    updateRecordFromSync(run.records, path, sent.forRecord, uploadedMeta, this.options.getDeviceId(), false);
    run.counters.uploads += 1;
  }

  /**
   * @param expectedLocalHash What the local note held when this download was planned (null: no local
   *   note). When given, the download is not written if the note changed since or is being typed in.
   *   Left undefined only by explicit "replace this vault" actions.
   */
  private async downloadRemote(path: string, remoteMeta: RemoteFileMeta, run: Run, expectedLocalHash?: string | null): Promise<void> {
    this.progress.start(path, "download");
    let remote: RemoteFile;
    try {
      remote = await this.options.provider.download(path, baseHashOf({ entry: run.index[path], record: run.records[path] }));
      await this.oneAtATime(async () => {
        // Checked after the (slow) download, right before writing, so typing during it is noticed.
        if (expectedLocalHash !== undefined) await this.assertSafeToOverwrite(path, expectedLocalHash);
        await this.writeLocal(path, remote.content);
      });
    } catch (error) {
      if (error instanceof LocalEditInProgress) {
        error.reported = true;
        this.progress.finish(path, "skipped", error.message);
        throw error;
      }
      this.progress.finish(path, "error", explainError(error));
      throw error;
    }
    this.progress.finish(path);
    await this.recordDownloaded(path, run.state.manifest.files[path] ?? remoteMeta, remote.content, run);
    run.counters.downloads += 1;
  }

  /** The cloud version was written into the vault: from now on it is the common starting point. */
  private async recordDownloaded(path: string, remoteMeta: RemoteFileMeta, content: string | ArrayBuffer, run: Run): Promise<void> {
    const size = byteSize(content);
    const file = this.options.app?.vault.getAbstractFileByPath(path);
    // The time of exactly this write lets the next scan skip the file; when in doubt it is read again.
    const mtime = file instanceof TFile && file.stat.size === size ? file.stat.mtime : 0;
    run.index[path] = await this.indexEntry(path, remoteMeta.hash, remoteMeta.driveFileId, remoteMeta.revision, content);
    updateRecordFromSync(run.records, path, {
      path, hash: remoteMeta.hash, size, extension: getExtension(path), mtime, isText: isLikelyText(path)
    }, remoteMeta, this.options.getDeviceId(), false);
  }

  private async resolveDeleteConflict(path: string, localMeta: LocalFileMeta, remoteMeta: RemoteFileMeta, run: Run): Promise<void> {
    const deletedAt = remoteMeta.deletedAt ?? remoteMeta.updatedAt ?? null;
    await this.log("sync-engine-delete-conflict-detected", {
      path, localHash: localMeta.hash, deletedBy: remoteMeta.deviceName ?? remoteMeta.deviceId, deletedAt
    });
    const choice = await showRemoteDeleteConflictModal(
      this.options.app, path, remoteMeta.deviceName ?? remoteMeta.deviceId ?? t("anotherDevice"), deletedAt, this.options.getBackupEnabled()
    );
    await this.log("sync-engine-delete-conflict-answer", { path, choice });
    if (choice === "keep-local") {
      this.assertSpace(run);
      await this.uploadLocal(path, localMeta, run);
      return;
    }
    if (choice === "delete-local") {
      await this.keepLocalCopy(run, path, localMeta);
      await this.safeLocalDelete(path, run, localMeta.hash);
      run.deletedPaths.push(path);
      return;
    }
    this.progress.note(path, "conflict", "skipped", t("deletedOnAnotherDeviceSkippedFor"));
    run.counters.conflicts += 1;
    run.handled.add(path);
  }

  /** Both sides changed. Returns false when the user postponed the decision. */
  private async resolveConflict(path: string, status: PathState, run: Run, manual: boolean): Promise<boolean> {
    const localMeta = status.local as LocalFileMeta;
    const remoteMeta = status.remote as RemoteFileMeta;
    const base = baseHashOf(status);
    this.assertSpace(run);
    const policy = this.options.getConflictPolicy();
    // Every outcome except "prefer-local" rewrites the local note: never do that (or pop up a
    // conflict window) while the user is typing in it. A later sync merges once they pause.
    if (policy !== "prefer-local") await this.assertSafeToOverwrite(path, localMeta.hash);
    const remoteFile = await this.options.provider.download(path, base);
    const interrupted = isInterruptedWrite(status);
    if (interrupted || base === null) {
      const localBytes = new Uint8Array(toBytes(await this.options.scanner.read(path)));
      // The beginning of the cloud version and nothing else: a download that was cut off, not an edit.
      if (startsWith(remoteFile.content, localBytes)) {
        await this.log("sync-engine-interrupted-download-completed", { path });
        await this.takeRemote(path, localMeta, remoteFile, run);
        return true;
      }
    }
    if (policy === "prefer-local") {
      await this.keepCopy(run, path, async () => this.remoteBackupSource(path, remoteMeta, remoteFile.content));
      await this.uploadLocal(path, localMeta, run);
      return true;
    }
    if (policy === "prefer-remote") {
      await this.keepLocalCopy(run, path, localMeta);
      await this.takeRemote(path, localMeta, remoteFile, run);
      return true;
    }
    const localContent = await this.options.scanner.read(path);
    const remoteContent = remoteFile.content;
    const isText = typeof localContent === "string" && typeof remoteContent === "string"
      && localMeta.size <= MAX_SNAPSHOT_BYTES && byteSize(remoteContent) <= MAX_SNAPSHOT_BYTES;
    if (!isText) {
      await this.log("sync-engine-conflict-keep-both-binary", { path });
      await this.keepBothConflict(path, localMeta, remoteFile, run);
      return true;
    }
    const baseText = interrupted ? undefined : await this.baseTextFor(path, base, run);
    if (baseText !== undefined && await this.tryAutoMergeConflict(path, localMeta, baseText, localContent, remoteFile, run)) return true;

    await this.log("sync-engine-conflict-modal-open", { path, manual });
    const choice = await showManualConflictModal(this.options.app, {
      path,
      localText: localContent,
      remoteText: remoteContent,
      deviceName: remoteMeta.deviceName ?? remoteMeta.deviceId ?? t("anotherDevice"),
      modifiedAt: remoteMeta.mtime ?? remoteMeta.updatedAt ?? null,
      changeCount: baseText === undefined ? 2 : countChangedLines(baseText, localContent) + countChangedLines(baseText, remoteContent),
      backups: this.options.getBackupEnabled()
    });
    if (choice === "keep-local") {
      await this.keepCopy(run, path, async () => this.remoteBackupSource(path, remoteMeta, remoteContent));
      await this.uploadLocal(path, localMeta, run);
      return true;
    }
    if (choice === "keep-remote") {
      await this.keepLocalCopy(run, path, localMeta);
      await this.takeRemote(path, localMeta, remoteFile, run);
      return true;
    }
    if (choice === "keep-both") {
      await this.keepBothConflict(path, localMeta, remoteFile, run);
      return true;
    }
    return false;
  }

  /**
   * Obsidian or the device was stopped while a merged note was being written. The merged text exists nowhere else, so it
   * is completed; if the note was edited, moved or deleted since, the missing part comes back as a copy next to it.
   * Runs before anything is compared. Returns true when the vault changed.
   */
  private async recoverInterruptedWrites(run: Run, local: Record<string, LocalFileMeta>, pending: Record<string, PendingWrite>): Promise<boolean> {
    let changed = false;
    for (const [path, { from, to, content }] of Object.entries(pending)) {
      const hash = local[path]?.hash;
      if (content === undefined || hash === from || hash === to) continue;
      const current = local[path] ? new Uint8Array(toBytes(await this.options.scanner.read(path))) : undefined;
      if (current && startsWith(content, current) && await this.isSafeToOverwrite(path, hash)) {
        await this.log("sync-engine-interrupted-write-completed", { path });
        await this.writeLocal(path, content);
        changed = true;
      } else {
        const present = new Set(new TextDecoder().decode(current).split(/\r?\n/));
        if (content.split(/\r?\n/).some((line) => !present.has(line))) {
          const copyPath = this.freeCopyPath(path, "recovered", run);
          await this.log("sync-engine-interrupted-write-recovered", { path, copyPath });
          await this.writeLocal(copyPath, content);
          changed = true;
        }
      }
      delete pending[path];
    }
    return changed;
  }

  private async isSafeToOverwrite(path: string, expectedLocalHash: string): Promise<boolean> {
    try {
      await this.assertSafeToOverwrite(path, expectedLocalHash);
      return true;
    } catch (error) {
      if (error instanceof LocalEditInProgress) return false;
      throw error;
    }
  }

  private freeCopyPath(path: string, label: string, run: Run): string {
    const taken = new Set(Object.values(run.state.manifest.files).filter((file) => !file.deleted).map((file) => file.path.toLowerCase()));
    return conflictPath(path, label, (candidate) => this.options.app.vault.getAbstractFileByPath(candidate) !== null || taken.has(candidate.toLowerCase()));
  }

  /** Replaces the local version with an already downloaded cloud version. */
  private async takeRemote(path: string, localMeta: LocalFileMeta, remoteFile: RemoteFile, run: Run): Promise<void> {
    const remoteMeta = run.state.manifest.files[path];
    await this.journalWrite(path, { from: localMeta.hash, to: remoteMeta.hash, remote: remoteMeta.hash });
    await this.assertSafeToOverwrite(path, localMeta.hash);
    await this.writeLocal(path, remoteFile.content);
    await this.recordDownloaded(path, remoteMeta, remoteFile.content, run);
    this.progress.markDone(path, "download");
    run.counters.downloads += 1;
  }

  /** The text both devices started from: kept on this device for recently edited notes, otherwise an earlier version on Drive. */
  private async baseTextFor(path: string, base: string | null, run: Run): Promise<string | undefined> {
    const entry = run.index[path];
    const snapshot = entry?.baseSnapshot;
    if (snapshot !== undefined && base !== null && await sha256Hex(snapshot) === base) return snapshot;
    if (isMergeablePath(path) && base !== null && entry?.lastSyncedRemoteId) {
      const earlier = await this.options.provider.downloadVersion(entry.lastSyncedRemoteId, entry.lastSyncedRemoteRevision, base);
      const text = earlier && contentFor(path, earlier);
      if (typeof text === "string") return text;
    }
    await this.log("sync-engine-conflict-auto-merge-skipped", { path, reason: "missing-base-snapshot" });
    return undefined;
  }

  private async tryAutoMergeConflict(
    path: string, localMeta: LocalFileMeta, baseText: string, localText: string, remoteFile: RemoteFile, run: Run
  ): Promise<boolean> {
    const merged = this.mergeEngine.merge(path, baseText, localText, remoteFile.content as string);
    if (merged.status === "conflict") {
      await this.log("sync-engine-conflict-auto-merge-conflict", { path, reason: merged.reason });
      return false;
    }
    const mergedText = merged.status === "no-changes" ? localText : merged.content;
    const hash = await sha256Hex(mergedText);
    if (mergedText !== localText) {
      // Write only when the merge really adds something, and only if the note still holds exactly
      // the text that was merged: anything typed meanwhile must never be replaced.
      const localHash = await sha256Hex(localText);
      await this.assertSafeToOverwrite(path, localHash);
      await this.keepLocalCopy(run, path, localMeta);
      await this.journalWrite(path, { from: localHash, to: hash, remote: run.state.manifest.files[path].hash, content: mergedText });
      await this.assertSafeToOverwrite(path, localHash);
      await this.writeLocal(path, mergedText);
    }
    this.progress.note(path, "merge", "done", t("editsFromBothDevicesWereCombined"));
    await this.log("sync-engine-conflict-auto-merged", { path, status: merged.status });
    await this.uploadLocal(path, { ...localMeta, hash, size: byteSize(mergedText), mtime: this.modifiedTime(path) }, run);
    return true;
  }

  private modifiedTime(path: string): number {
    const file = this.options.app.vault.getAbstractFileByPath(path);
    return file instanceof TFile ? file.stat.mtime : 0;
  }

  /** The cloud version keeps the name; this device's version becomes a copy next to it. */
  private async keepBothConflict(path: string, localMeta: LocalFileMeta, remoteFile: RemoteFile, run: Run): Promise<void> {
    const localContent = await this.options.scanner.read(path);
    const localHash = await sha256Hex(localContent);
    const { files } = run.state.manifest;
    const copyPath = this.freeCopyPath(path, this.options.getDeviceName(), run);
    await this.log("sync-engine-keep-both-write-copy", { path, copyPath });
    await this.journalWrite(path, { from: localHash, to: files[path].hash, remote: files[path].hash });
    await this.assertSafeToOverwrite(path, localHash);
    await this.writeLocal(copyPath, localContent);
    // Both local writes happen back to back (the copy's upload comes after), so nothing typed slips in between.
    await this.assertSafeToOverwrite(path, localHash);
    await this.writeLocal(path, remoteFile.content);
    await this.recordDownloaded(path, files[path], remoteFile.content, run);
    this.progress.note(path, "conflict", "done", t("keptBothVersionsYourCopyIs", { baseName: baseName(copyPath) }));
    run.counters.downloads += 1;
    await this.uploadLocal(copyPath, {
      ...localMeta, path: copyPath, hash: localHash, size: byteSize(localContent), mtime: this.modifiedTime(copyPath)
    }, run);
  }

  private async tombstoneRemote(path: string, run: Run): Promise<void> {
    if (!run.state.manifest.files[path]) return;
    this.progress.markDone(path, "delete-remote");
    await this.options.provider.delete(path);
    run.index[path] = { ...(run.index[path] ?? this.emptyEntry(path)), deleted: true, lastSyncedAt: Date.now() };
    updateRecordFromSync(run.records, path, undefined, run.state.manifest.files[path], this.options.getDeviceId(), true);
    run.counters.remoteDeletes += 1;
  }

  private async safeLocalDelete(path: string, run: Run, expectedLocalHash?: string): Promise<void> {
    const file = this.options.app.vault.getAbstractFileByPath(path);
    if (file instanceof TFile) {
      if (expectedLocalHash !== undefined) await this.assertSafeToOverwrite(path, expectedLocalHash);
      this.localWrites.add(path);
      this.progress.start(path, "delete-local");
      try {
        // Always the trash the user chose in Obsidian. If it refuses, the file stays and the sync reports it.
        await this.options.app.fileManager.trashFile(file);
      } catch (error) {
        this.progress.finish(path, "error", explainError(error));
        throw error;
      }
      this.progress.finish(path);
    }
    run.index[path] = { ...(run.index[path] ?? this.emptyEntry(path)), deleted: true, lastSyncedAt: Date.now() };
    updateRecordFromSync(run.records, path, undefined, run.state.manifest.files[path], this.options.getDeviceId(), true);
    run.counters.localDeletes += 1;
  }

  /**
   * Throws LocalEditInProgress unless the local note can be replaced without losing anything:
   * it must still hold exactly `expectedHash` (null: must still not exist), and must not be open
   * in an editor that has unsaved text or was saved moments ago (the user is typing).
   */
  private async assertSafeToOverwrite(path: string, expectedHash: string | null): Promise<void> {
    const file = this.options.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) {
      if (expectedHash === null) return;
      throw new LocalEditInProgress(path, "missing");
    }
    if (expectedHash === null) throw new LocalEditInProgress(path, "created");
    const editors = this.openEditorsFor(path);
    if (editors.length > 0 && Math.abs(Date.now() - file.stat.mtime) < EDIT_QUIET_MS) throw new LocalEditInProgress(path, "typing");
    const current = await this.options.scanner.read(path);
    if (typeof current === "string") {
      const onDisk = normalizeLineEndings(current);
      if (editors.some((view) => normalizeLineEndings(view.getViewData()) !== onDisk)) throw new LocalEditInProgress(path, "unsaved");
    }
    if ((await sha256Hex(current)) !== expectedHash) throw new LocalEditInProgress(path, "changed");
  }

  private openEditorsFor(path: string): MarkdownView[] {
    const views: MarkdownView[] = [];
    for (const leaf of this.options.app.workspace.getLeavesOfType("markdown")) {
      if (leaf.view instanceof MarkdownView && leaf.view.file?.path === path) views.push(leaf.view);
    }
    return views;
  }

  /** Hash/size of the content actually uploaded; differs from the scan when the note changed in between. */
  private async describeSentContent(
    localMeta: LocalFileMeta,
    content: string | ArrayBuffer
  ): Promise<{ forCloud: LocalFileMeta; forRecord: LocalFileMeta; changedSinceScan: boolean }> {
    const hash = await sha256Hex(content);
    if (hash === localMeta.hash) return { forCloud: localMeta, forRecord: localMeta, changedSinceScan: false };
    const size = byteSize(content);
    return {
      forCloud: { ...localMeta, hash, size, mtime: Date.now() },
      // The file's mtime that matches this content is unknown: 0 makes the next scan re-read and re-hash it.
      forRecord: { ...localMeta, hash, size, mtime: 0 },
      changedSinceScan: true
    };
  }

  private async indexEntry(
    path: string,
    hash: string,
    remoteId: string | undefined,
    remoteRevision: string | undefined,
    content: string | ArrayBuffer | undefined
  ): Promise<SyncIndexEntry> {
    const entry: SyncIndexEntry = {
      path,
      lastSyncedHash: hash,
      lastSyncedRemoteId: remoteId,
      lastSyncedRemoteRevision: remoteRevision,
      lastSyncedAt: Date.now(),
      deleted: false
    };
    // Base snapshots power the three-way merge, which only runs on Markdown notes. Storing them
    // for other text files (JSON, canvas, CSS...) only bloats the plugin's data file.
    if (typeof content === "string" && isMergeablePath(path) && byteSize(content) <= MAX_SNAPSHOT_BYTES) {
      entry.baseSnapshot = content;
      entry.baseSnapshotHash = await sha256Hex(content);
    }
    return entry;
  }

  private emptyEntry(path: string): SyncIndexEntry {
    return {
      path,
      lastSyncedHash: "",
      lastSyncedAt: Date.now()
    };
  }

  private async markCommandApplied(id: string): Promise<void> {
    await this.options.setAppliedCommandIds(unique([...this.options.getAppliedCommandIds(), id]).slice(-50));
  }

  private summary(startedAt: number, counters: SyncCounters, command?: string): SyncSummary {
    const finishedAt = Date.now();
    return {
      startedAt,
      finishedAt,
      durationMs: finishedAt - startedAt,
      uploads: counters.uploads,
      downloads: counters.downloads,
      localDeletes: counters.localDeletes,
      remoteDeletes: counters.remoteDeletes,
      conflicts: counters.conflicts,
      errors: counters.errors,
      deferred: counters.deferred,
      command
    };
  }
}

function timestampPath(date: Date): string {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0")
  ].join("-") + "-" + [
    String(date.getHours()).padStart(2, "0"),
    String(date.getMinutes()).padStart(2, "0"),
    String(date.getSeconds()).padStart(2, "0")
  ].join("-");
}

/** Flat backup folder name: `<basename>-<hash>` keeps paths short and unique without deep encoded trees. */
function conflictBackupRoot(stamp: string, path: string): string {
  const base = (path.replace(/\\/g, "/").split("/").filter(Boolean).pop() || "root").replace(/[\\/:*?"<>|]/g, "_");
  return `.sync/backups/${stamp}/${base}-${fnv1a(path)}`;
}

function fnv1a(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function normalizeLineEndings(text: string): string {
  return text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
}

function isMergeablePath(path: string): boolean {
  return path.toLowerCase().endsWith(".md");
}

function countChangedLines(base: string, changed: string): number {
  const baseLines = base.split("\n");
  const changedLines = changed.split("\n");
  const length = Math.max(baseLines.length, changedLines.length);
  let count = 0;
  for (let index = 0; index < length; index += 1) {
    if (baseLines[index] !== changedLines[index]) count += 1;
  }
  return count;
}

function newCounters(): SyncCounters {
  return { uploads: 0, downloads: 0, localDeletes: 0, remoteDeletes: 0, conflicts: 0, errors: 0, deferred: 0 };
}

/** The untouched message, for the log. */
function rawError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** Files this device has synced and not deleted since. */
function knownLivePaths(index: Record<string, SyncIndexEntry>, records: Record<string, SyncRecord>): string[] {
  return unique([...Object.keys(index), ...Object.keys(records)]).filter((path) => baseHashOf({ entry: index[path], record: records[path] }) !== null);
}

/** State entries are replaced, never edited in place, so comparing the references is enough. */
function sameEntries<T>(a: Record<string, T>, b: Record<string, T>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

function restoreKey<T>(target: Record<string, T>, source: Record<string, T>, key: string): void {
  if (source[key]) target[key] = source[key];
  else delete target[key];
}

/** True when `part` is a beginning of `content`, but not all of it. */
function startsWith(content: string | ArrayBuffer, part: Uint8Array): boolean {
  const whole = new Uint8Array(toBytes(content));
  return part.length < whole.length && part.every((byte, index) => byte === whole[index]);
}
