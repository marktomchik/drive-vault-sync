import { Notice, Platform, Plugin, TAbstractFile, TFile, moment, normalizePath, setIcon } from "obsidian";
import { GoogleAuth, canUseBrowserFlow, hasFullDriveScope } from "./auth";
import { decodeTransferPayload } from "./authTransfer";
import { GoogleDriveClient } from "./drive";
import { explainError } from "./errors";
import { GoogleApiError, isNetworkError } from "./googleRequest";
import {
  EXTERNAL_IMPORT_LIMIT,
  ExternalPathResolver,
  alreadyAdopted,
  countSkipReasons,
  externalScanSince,
  findChangedExternalFiles,
  planExternalImport
} from "./externalImport";
import {
  AuthExportModal,
  BrowserFlowModal,
  DeviceFlowModal,
  ExternalPreviewModal,
  SyncFailuresModal,
  SyncLogModal,
  SyncProgressModal,
  chooseDisconnect,
  chooseInitialSyncDirection,
  chooseLocalFilesToKeep,
  chooseRemoteCleanupCandidates,
  confirmAuthImport,
  confirmDangerAction,
  confirmFirstSync,
  confirmResetIndex,
  isDecisionModalOpen,
  showAuthImportModal
} from "./modals";
import { trimSnapshots } from "./localManifest";
import { redactReport } from "./logPrivacy";
import { OfflineSyncQueue } from "./offlineQueue";
import { STAGE_LABELS, progressPercent } from "./progress";
import { overallState, statusIcon, waitingDecisions } from "./status";
import { GoogleDriveProvider } from "./provider";
import { RequestQueue } from "./queue";
import { LocalVaultScanner } from "./scanner";
import { DriveVaultSyncSettingTab } from "./settings";
import { SetupWizardModal } from "./setupWizard";
import { EDIT_QUIET_MS, FirstSyncPreview, SyncEngine, TransferFailure } from "./sync";
import {
  BackupMeta,
  DEFAULT_SETTINGS,
  DriveVaultSyncSettings,
  InitialSyncDirection,
  PluginData,
  RemoteCleanupCandidate,
  StoredAuth,
  StoredPluginData,
  SyncFailureEntry,
  SyncProgressState,
  SyncStatus,
  SyncSummary,
  defaultIgnoredPaths
} from "./types";
import { byteSize, createLogger, ensureFolder, ignoreMatcherFor, sanitizeLogValue, sleep, stringifyEntries } from "./utils";
import { t } from "./strings";

const SYNC_LOG_PATH = ".sync/drive-vault-sync.log";
const MAX_SYNC_LOG_BYTES = 512 * 1024;
const STARTUP_SYNC_DELAY_MS = 2500;
const MOBILE_SCAN_CONCURRENCY = 2;
const MOBILE_TRANSFER_CONCURRENCY = 2;
/** A file is held in memory while it is transferred, partly more than once; above this phones start closing Obsidian. */
const MOBILE_MAX_FILE_BYTES = 100 * 1024 * 1024;
/** Without anything else to save, the time of the last sync is written this often. */
const STATUS_SAVE_INTERVAL_MS = 60 * 60 * 1000;
/** Some systems wrongly report “no network”, so the cloud is still checked now and then. */
const OFFLINE_CHECK_INTERVAL_MS = 5 * 60 * 1000;
const RESUME_CHECK_MIN_INTERVAL_MS = 15000;
/** Vault events for files the sync itself just wrote are ignored for this long after a sync. */
const OWN_WRITE_GRACE_MS = 5000;
/** Notes skipped because the user was typing in them are retried once typing has paused this long. */
const DEFERRED_RETRY_MS = EDIT_QUIET_MS + 3000;
/** Files added by other apps don't touch the cloud index, so cloud watch looks for them separately. */
const EXTERNAL_POLL_INTERVAL_MS = 60000;
/** Folder name used by earlier releases; settings and sign-in are imported from it once. */
const LEGACY_PLUGIN_ID = "google-drive-vault-sync";
const SETTINGS_UNREADABLE = t("theDriveVaultSyncSettingsFile");

export default class DriveVaultSyncPlugin extends Plugin {
  settings: DriveVaultSyncSettings = { ...DEFAULT_SETTINGS };
  pluginData: PluginData = {};
  /** True until the first save: nothing has been set up in this vault yet. */
  private isNewInstall = false;
  queue = new RequestQueue(DEFAULT_SETTINGS.requestConcurrency);
  auth!: GoogleAuth;
  drive!: GoogleDriveClient;
  provider!: GoogleDriveProvider;
  offlineQueue!: OfflineSyncQueue;
  scanner!: LocalVaultScanner;
  syncEngine!: SyncEngine;
  accountLabel?: string;
  /** Called when the connection or setup state changes (the settings tab re-renders). */
  onConnectionChange?: () => void;
  /** Called on every status/progress change (the settings tab refreshes its status card). */
  onStatusChange?: () => void;

  /** More external files than the limit are waiting for the user's review. */
  externalImportHeld = false;

  private externalLargeImportApproved = false;
  private externalBlindNotified = false;
  private externalPollResolver?: ExternalPathResolver;
  private lastExternalPollAt = 0;
  private statusBarEl?: HTMLElement;
  private mobileProgressNotice?: Notice;
  private lastResumeCheckAt = 0;
  private ribbonEl?: HTMLElement;
  private progressModal?: SyncProgressModal;
  private setupWizard?: SetupWizardModal;
  private syncTimer?: number;
  private cloudWatchTimer?: number;
  private debounceTimer?: number;
  private deferredRetryTimer?: number;
  private cloudWatchRunning = false;
  private startupSyncRunning = false;
  private syncRunning = false;
  private normalUploadUnlocked = false;
  private ignoreOwnWritesUntil = 0;
  private recentOwnWrites = new Set<string>();
  /** Paths edited while a sync was running; they trigger a follow-up sync. */
  private pendingEventPaths = new Set<string>();
  private dirtyPaths = new Set<string>();
  private log = createLogger(() => this.settings.debugMode);
  private logSessionId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  private lastCloudWatchSkipLogAt = 0;
  private logSize?: number;
  private logWrites: Promise<void> = Promise.resolve();
  private pendingLogLines: string[] = [];
  private logFlushTimer?: number;
  private scheduledSave?: { promise: Promise<void>; timer: number; settle: (run: Promise<void>) => void };
  private dataWriteChain: Promise<void> = Promise.resolve();
  private cachedRawData: StoredPluginData | null = null;
  private dataLoadFailed = false;
  /** data.json was read or written successfully, so it may become the backup. */
  private dataFileIsGood = false;
  private savedStatus = "";
  private savedStatusAt = 0;
  /** After this the files belong to the next plugin instance (an update starts it right away). */
  private unloaded = false;
  private startupTimer?: number;
  private lastOfflineCheckAt = 0;
  private shownStatus = "";
  private importedFromLegacy = false;
  private statusRefreshQueued = false;

  async onload() {
    await this.loadSettings();
    await this.loadPluginData();
    this.ensureDeviceIdentity();
    this.queue.setConcurrency(this.settings.requestConcurrency);
    this.createAuth();
    this.drive = new GoogleDriveClient(this.auth, this.queue);
    // A vault that already syncs with a folder someone shared keeps doing so; a new one never joins such a folder by name.
    this.drive.allowSharedRoot = () => Object.keys(this.pluginData.index ?? {}).length > 0;
    this.provider = new GoogleDriveProvider(
      this.drive,
      () => this.settings.remoteFolderName,
      () => this.getVaultId(),
      () => this.getDeviceId(),
      () => this.getDeviceName()
    );
    this.offlineQueue = new OfflineSyncQueue(
      () => this.pluginData.offlineQueue ?? [],
      async (offlineQueue) => this.stagePluginData({ offlineQueue }),
      () => this.getDeviceId()
    );
    this.scanner = Platform.isMobile
      ? new LocalVaultScanner(this.app.vault, () => this.settings.ignoredPaths, MOBILE_SCAN_CONCURRENCY, MOBILE_MAX_FILE_BYTES)
      : new LocalVaultScanner(this.app.vault, () => this.settings.ignoredPaths);
    if (Platform.isMobile) this.drive.maxDownloadBytes = MOBILE_MAX_FILE_BYTES;
    this.syncEngine = new SyncEngine({
      app: this.app,
      scanner: this.scanner,
      drive: this.drive,
      provider: this.provider,
      offlineQueue: this.offlineQueue,
      getRemoteFolderName: () => this.settings.remoteFolderName,
      getVaultId: () => this.getVaultId(),
      getCloudLink: () => this.pluginData.cloudLink,
      setCloudLink: async (cloudLink) => this.stagePluginData({ cloudLink }),
      getPendingWrites: () => this.pluginData.pendingWrites ?? {},
      setPendingWrites: async (pendingWrites, later) => (later ? this.stagePluginData({ pendingWrites }) : this.savePluginDataNow({ pendingWrites })),
      isStopped: () => this.unloaded,
      getTransferConcurrency: () => (Platform.isMobile ? Math.min(MOBILE_TRANSFER_CONCURRENCY, this.settings.requestConcurrency) : this.settings.requestConcurrency),
      getIndex: () => this.pluginData.index ?? {},
      setIndex: async (index) => this.stagePluginData({ index }),
      getLocalManifest: () => this.pluginData.localManifest,
      setLocalManifest: async (localManifest) => this.stagePluginData({ localManifest }),
      getOfflineQueueItems: () => this.pluginData.offlineQueue ?? [],
      getMaxDeletionPercent: () => this.settings.maxDeletionPercent,
      getConflictPolicy: () => this.settings.conflictPolicy,
      getDeviceId: () => this.getDeviceId(),
      getDeviceName: () => this.getDeviceName(),
      getAppliedCommandIds: () => this.pluginData.appliedCommandIds ?? [],
      setAppliedCommandIds: async (appliedCommandIds) => this.stagePluginData({ appliedCommandIds }),
      getBackupEnabled: () => this.settings.backupEnabled,
      getBackupMode: () => this.settings.backupMode,
      getBackupIntervalMinutes: () => this.settings.backupIntervalMinutes,
      getMaxBackups: () => this.settings.maxBackups,
      appendLog: (message, details) => this.appendSyncLog(message, details),
      persistFailures: (failures, attemptedPaths, operation) => this.recordSyncFailures(failures, attemptedPaths, operation),
      onProgress: (state) => this.handleProgressUpdate(state),
      getRecentFirstDays: () => {
        const days = Number(this.settings.recentFirstDays);
        return Number.isFinite(days) && days >= 0 ? days : DEFAULT_SETTINGS.recentFirstDays;
      },
      getExternalImportMode: () => this.settings.externalImportMode,
      canSeeExternalFiles: () => this.hasFullDriveAccess(),
      onExternalBlind: () => this.handleExternalBlind(),
      isIgnoredPath: (path) => this.isIgnoredBySettings(path),
      getExternalMaxBytes: () => this.externalMaxBytes(),
      getExternalTrashOriginals: () => this.settings.externalTrashOriginals !== false,
      getExternalDedupe: () => this.settings.externalDedupe !== false,
      getExternalScanAt: () => this.pluginData.lastExternalScanAt,
      // Written with the next save; after a restart an older time only means that a little more is looked through.
      setExternalScanAt: async (lastExternalScanAt) => { this.pluginData = { ...this.pluginData, lastExternalScanAt }; },
      shouldFullScanExternal: (manual) => this.shouldFullScanExternal(manual),
      setExternalFullScanAt: async (lastExternalFullScanAt) => this.stagePluginData({ lastExternalFullScanAt }),
      getExternalAdopted: () => this.pluginData.externalAdopted ?? {},
      addExternalAdopted: (entries) => this.savePluginDataNow({ externalAdopted: { ...(this.pluginData.externalAdopted ?? {}), ...entries } }),
      consumeExternalLargeImportApproval: () => {
        const approved = this.externalLargeImportApproved;
        this.externalLargeImportApproved = false;
        return approved;
      },
      onExternalHeld: (count) => this.handleExternalHeld(count)
    });
    await this.appendSyncLog("plugin-loaded", {
      version: this.manifest.version,
      mobile: Platform.isMobile,
      syncOnStartup: this.settings.syncOnStartup,
      initialSyncCompleted: this.isInitialSyncCompleted(),
      connected: this.getStoredAuth() !== undefined,
      importedFromLegacy: this.importedFromLegacy
    });

    this.addSettingTab(new DriveVaultSyncSettingTab(this.app, this));
    this.registerCommands();
    this.registerLifecycle();
    this.statusBarEl = this.addStatusBarItem();
    this.statusBarEl.addClass("dvs-status-bar");
    this.statusBarEl.setAttribute("aria-label-position", "top");
    this.statusBarEl.addEventListener("click", () => this.handleStatusBarClick());
    this.ribbonEl = this.addRibbonIcon("cloud", t("syncWithGoogleDrive"), () => this.handleStatusBarClick());
    this.updateStatusBar();
    this.registerObsidianProtocolHandler("drive-vault-sync", (params) => {
      if (typeof params.payload === "string" && params.payload) void this.handleAuthImport(params.payload);
    });

    if (this.importedFromLegacy) {
      new Notice(t("driveVaultSyncImportedYourSettings"), 0);
    }

    this.app.workspace.onLayoutReady(() => void this.afterLayoutReady());
  }

  private createAuth() {
    this.auth = this.newAuth((data) => this.savePluginData(data), async () => {
      await this.markDisconnected();
      new Notice(t("googleNoLongerAcceptsThisSign"), 0);
    });
    this.auth.beforeReplace = () => this.waitUntilIdle();
    this.auth.setAuth(this.pluginData.auth);
  }

  private newAuth(save: (data: Partial<PluginData>) => Promise<void>, onRejected: () => Promise<void>): GoogleAuth {
    return new GoogleAuth(
      this,
      () => this.settings.clientId,
      () => this.settings.clientSecret,
      () => this.settings.desktopClientId,
      () => this.settings.desktopClientSecret,
      save,
      onRejected
    );
  }

  private async afterLayoutReady() {
    if (this.unloaded) return;
    // Only now: while a vault is opened, Obsidian reports every file as created.
    this.registerVaultEvents();
    if (this.isNewInstall) this.openSetupWizard();
    void this.refreshAccountLabel();
    if (this.settings.syncOnStartup && this.getStoredAuth() && this.isInitialSyncCompleted()) {
      await this.appendSyncLog("startup-sync-scheduled", { delayMs: STARTUP_SYNC_DELAY_MS });
      if (this.unloaded) return;
      this.startupTimer = window.setTimeout(() => void this.safeStartupSync(), STARTUP_SYNC_DELAY_MS);
    } else {
      this.normalUploadUnlocked = true;
      this.configureTimers();
      await this.appendSyncLog("startup-sync-skipped", {
        syncOnStartup: this.settings.syncOnStartup,
        connected: this.getStoredAuth() !== undefined,
        initialSyncCompleted: this.isInitialSyncCompleted()
      });
    }
  }

  onunload() {
    if (this.startupTimer !== undefined) window.clearTimeout(this.startupTimer);
    if (this.syncTimer !== undefined) window.clearInterval(this.syncTimer);
    if (this.cloudWatchTimer !== undefined) window.clearInterval(this.cloudWatchTimer);
    if (this.debounceTimer !== undefined) window.clearTimeout(this.debounceTimer);
    if (this.deferredRetryTimer !== undefined) window.clearTimeout(this.deferredRetryTimer);
    if (this.logFlushTimer !== undefined) {
      window.clearTimeout(this.logFlushTimer);
      this.logFlushTimer = undefined;
      void this.flushSyncLog();
    }
    if (this.scheduledSave) void this.flushPluginData().catch(() => undefined);
    this.unloaded = true;
    this.progressModal?.close();
    this.setupWizard?.close();
    this.mobileProgressNotice?.hide();
  }

  // -------------------------------------------------------------------------
  // Plugin data (settings, sign-in, sync index)
  // -------------------------------------------------------------------------

  private get pluginDir(): string {
    return this.manifest.dir ?? normalizePath(`${this.app.vault.configDir}/plugins/${this.manifest.id}`);
  }

  private get dataFilePath(): string {
    return `${this.pluginDir}/data.json`;
  }

  private get dataBackupPath(): string {
    return `${this.pluginDir}/data.json.bak`;
  }

  /**
   * Reads data.json, falling back to the last good backup or an interrupted write. If this plugin
   * has no data yet, settings from the previous release (different plugin folder) are imported.
   */
  private async readVaultDataFile(): Promise<StoredPluginData | null> {
    if (this.cachedRawData !== null) return this.cachedRawData;
    const adapter = this.app.vault.adapter;
    const parse = async (path: string): Promise<StoredPluginData | undefined> => {
      try {
        if (!(await adapter.exists(path))) return undefined;
        const data: unknown = JSON.parse(await adapter.read(path));
        return typeof data === "object" && data !== null && !Array.isArray(data) ? data : undefined;
      } catch {
        return undefined;
      }
    };
    // Without data.json the last save was cut off right before its final step: then the temporary file is the newest one.
    const tmpPath = `${this.dataFilePath}.tmp`;
    const hasDataFile = await adapter.exists(this.dataFilePath).catch(() => true);
    for (const path of hasDataFile ? [this.dataFilePath, this.dataBackupPath, tmpPath] : [tmpPath, this.dataBackupPath]) {
      const data = await parse(path);
      if (!data) continue;
      this.cachedRawData = data;
      this.dataFileIsGood = path === this.dataFilePath;
      if (hasDataFile && path !== this.dataFilePath) new Notice(t("driveVaultSyncTheSettingsFile"));
      return data;
    }
    try {
      if (await adapter.exists(this.dataFilePath)) {
        this.dataLoadFailed = true;
        new Notice(t("driveVaultSyncTheSettingsFile2"), 0);
        return null;
      }
    } catch {
      // ignore
    }
    const legacyDir = normalizePath(`${this.app.vault.configDir}/plugins/${LEGACY_PLUGIN_ID}`);
    if (legacyDir !== this.pluginDir) {
      for (const path of [`${legacyDir}/data.json`, `${legacyDir}/data.json.bak`]) {
        const data = await parse(path);
        if (!data) continue;
        this.cachedRawData = data;
        this.importedFromLegacy = true;
        return data;
      }
    }
    return null;
  }

  async loadSettings() {
    const data = await this.readVaultDataFile();
    this.isNewInstall = data === null && !this.dataLoadFailed;
    const defaultsIgnored = defaultIgnoredPaths(this.app.vault.configDir, this.pluginDir);
    const settings: DriveVaultSyncSettings = {
      ...DEFAULT_SETTINGS,
      ignoredPaths: defaultsIgnored,
      // An update must not change how an existing vault behaves: these were on by default up to 1.3.4.
      ...(data ? { externalTrashOriginals: true, externalDedupe: true } : {}),
      ...(data?.settings ?? {})
    };
    if (!data?.settings?.ignoredPaths) settings.ignoredPaths = defaultsIgnored;
    const lines = settings.ignoredPaths.split(/\r?\n/).map((line) => line.trim());
    const required = [".sync/", `${this.pluginDir}/`];
    for (const entry of required) {
      if (!lines.includes(entry)) settings.ignoredPaths = `${settings.ignoredPaths.trim()}\n${entry}`.trim();
    }
    // Settings of a feature removed in 1.3.0.
    for (const key of ["pluginStagingFolder", "stagedPluginIds", "autoInstallStagedPlugins"]) {
      delete (settings as unknown as Record<string, unknown>)[key];
    }
    if (data && data.settings?.fullDriveAccess === undefined) {
      // Up to 1.3.4 a "Desktop app" client always meant full access.
      settings.fullDriveAccess = data.auth ? hasFullDriveScope(data.auth) : !!settings.desktopClientId;
    }
    if (!settings.externalImportMigrated130) {
      if (data) settings.externalImportMode = "on";
      settings.externalImportMigrated130 = true;
    }
    this.settings = settings;
  }

  async saveSettings() {
    await this.savePluginData({ settings: this.settings });
  }

  async loadPluginData() {
    const data = await this.readVaultDataFile();
    const storedIndex = data?.index ?? {};
    const index = trimSnapshots(storedIndex, data?.localManifest?.records);
    const hasPreviousSyncState = Object.keys(index).length > 0 || data?.syncStatus?.lastSummary !== undefined;
    this.pluginData = {
      auth: data?.auth,
      index,
      localManifest: data?.localManifest,
      offlineQueue: data?.offlineQueue ?? [],
      vaultId: data?.vaultId,
      deviceId: data?.deviceId,
      appliedCommandIds: data?.appliedCommandIds ?? [],
      initialSyncCompleted: data?.initialSyncCompleted ?? (data?.auth ? hasPreviousSyncState : false),
      syncStatus: data?.syncStatus?.state === "syncing"
        ? { ...data.syncStatus, state: data.auth ? "idle" : "disconnected" }
        : data?.syncStatus ?? { state: data?.auth ? "idle" : "disconnected" },
      cloudLink: data?.cloudLink,
      pendingWrites: data?.pendingWrites,
      lastRemoteUpdatedAt: data?.lastRemoteUpdatedAt,
      lastRemoteCommandId: data?.lastRemoteCommandId,
      lastRemoteManifestVersion: data?.lastRemoteManifestVersion,
      lastExternalScanAt: data?.lastExternalScanAt,
      lastExternalFullScanAt: data?.lastExternalFullScanAt,
      externalAdopted: data?.externalAdopted,
      syncFailures: data?.syncFailures ?? []
    };
    this.savedStatus = this.statusKey();
    this.savedStatusAt = this.pluginData.syncStatus?.lastFinishedAt ?? 0;
    // The parsed file is no longer needed; it can be as large as the vault's notes.
    this.cachedRawData = null;
    if (this.importedFromLegacy) await this.savePluginData({});
    else if (index !== storedIndex) this.stagePluginData({});
  }

  async savePluginData(data: Partial<StoredPluginData>): Promise<void> {
    const next = { ...data };
    delete next.settings;
    this.pluginData = { ...this.pluginData, ...next };
    return this.scheduleDataSave();
  }

  /** Like savePluginData, but on disk when it returns and an error if that failed. Used before notes are changed. */
  private async savePluginDataNow(data: Partial<StoredPluginData>): Promise<void> {
    this.pluginData = { ...this.pluginData, ...data };
    return this.flushPluginData();
  }

  /** Used during a sync: the pieces of its state reach the disk together, at the latest when it ends. */
  private stagePluginData(data: Partial<StoredPluginData>): void {
    this.savePluginData(data).catch((error) => this.log("Could not save the plugin data", error instanceof Error ? error.message : String(error)));
  }

  /** Coalesces bursts of saves (a sync updates state many times) into one disk write. */
  private scheduleDataSave(): Promise<void> {
    if (this.unloaded) return Promise.resolve();
    if (!this.scheduledSave) {
      let settle!: (run: Promise<void>) => void;
      const promise = new Promise<void>((resolve) => { settle = resolve; });
      const timer = window.setTimeout(() => void this.flushPluginData().catch(() => undefined), 500);
      this.scheduledSave = { promise, timer, settle };
    }
    return this.scheduledSave.promise;
  }

  /** Writes are chained so two flushes can never interleave their temp-file/rename steps. */
  private flushPluginData(): Promise<void> {
    if (this.unloaded) return Promise.reject(new Error(t("thePluginWasTurnedOff")));
    const scheduled = this.scheduledSave;
    this.scheduledSave = undefined;
    if (scheduled) window.clearTimeout(scheduled.timer);
    const run = this.dataWriteChain.then(() => this.writePluginData());
    this.dataWriteChain = run.catch(() => undefined);
    scheduled?.settle(run);
    return run;
  }

  private async writePluginData(): Promise<void> {
    if (this.dataLoadFailed) return;
    const data: StoredPluginData = { ...this.pluginData, settings: this.settings };
    const status = this.statusKey();
    const adapter = this.app.vault.adapter;
    try {
      // The new file is complete before the old one is touched; the old one stays as the backup.
      const tmpPath = `${this.dataFilePath}.tmp`;
      await adapter.write(tmpPath, await serializePluginData(data));
      if (await adapter.exists(this.dataFilePath) && !await this.keepAsBackup()) await adapter.remove(this.dataFilePath);
      await adapter.rename(tmpPath, this.dataFilePath);
    } catch (error) {
      this.log("Atomic data.json write failed, using saveData fallback", error instanceof Error ? error.message : String(error));
      await this.saveData(data);
    }
    this.dataFileIsGood = true;
    this.savedStatus = status;
    this.savedStatusAt = Date.now();
  }

  /** Turns data.json into data.json.bak. False when that is not possible or the file is damaged: the older backup is better then. */
  private async keepAsBackup(): Promise<boolean> {
    if (!this.dataFileIsGood) return false;
    const adapter = this.app.vault.adapter;
    try {
      if (await adapter.exists(this.dataBackupPath)) await adapter.remove(this.dataBackupPath);
      await adapter.rename(this.dataFilePath, this.dataBackupPath);
      return true;
    } catch {
      return false;
    }
  }

  /** The part of the status that must survive a restart; the times alone are not worth a write after every sync. */
  private statusKey(): string {
    const { syncStatus, lastRemoteManifestVersion } = this.pluginData;
    const { state, lastError, offline, lastSummary } = syncStatus ?? {};
    return JSON.stringify([state, lastError, offline, lastSummary?.conflicts, lastSummary?.deferred, lastSummary?.errors, lastRemoteManifestVersion]);
  }

  getStoredAuth(): StoredAuth | undefined {
    return this.pluginData.auth;
  }

  // -------------------------------------------------------------------------
  // Google account
  // -------------------------------------------------------------------------

  async connectGoogleDrive(fullAccess = this.settings.fullDriveAccess, onStarted?: () => void) {
    const retry = (started: () => void) => this.connectGoogleDrive(fullAccess, started);
    if (this.canConnectInBrowser()) {
      const session = await this.auth.startBrowserFlow(fullAccess);
      onStarted?.();
      window.open(session.authUrl, "_blank");
      new BrowserFlowModal(this.app, session, retry).open();
      await session.done;
      this.settings.fullDriveAccess = this.hasFullDriveAccess();
      await this.saveSettings();
    } else {
      const session = await this.auth.startDeviceFlow();
      onStarted?.();
      const verificationUrl = session.device.verification_url_complete ?? session.device.verification_uri_complete;
      if (verificationUrl) window.open(verificationUrl, "_blank");
      new DeviceFlowModal(this.app, session, retry).open();
      await session.done;
    }
    await this.appendSyncLog("google-connected", { fullDriveAccess: this.hasFullDriveAccess() });
    await this.finishConnecting();
  }

  /** The part after the sign-in itself; can be repeated when Google Drive did not answer yet. */
  async finishConnecting() {
    await this.drive.test();
    await this.refreshAccountLabel();
    await this.setSyncStatus({ state: "idle" });
    new Notice(this.accountLabel ? t("googleDriveConnectedAs", { accountLabel: this.accountLabel }) : t("googleDriveConnected"));
    this.setupWizard?.close();
    this.onConnectionChange?.();
    await this.promptForInitialSyncIfNeeded();
  }

  openSetupWizard() {
    this.setupWizard?.close();
    this.setupWizard = new SetupWizardModal(this.app, this);
    this.setupWizard.open();
  }

  /** Browser sign-in is used whenever a "Desktop app" client is configured on a computer. */
  canConnectInBrowser(): boolean {
    return canUseBrowserFlow() && !!this.settings.desktopClientId.trim() && !!this.settings.desktopClientSecret.trim();
  }

  hasFullDriveAccess(): boolean {
    return hasFullDriveScope(this.getStoredAuth());
  }

  async disconnectGoogleDrive() {
    const choice = await chooseDisconnect(this.app);
    if (!choice) return;
    const revoked = choice === "device" || await this.auth.revoke();
    await this.markDisconnected();
    if (revoked) {
      new Notice(t("googleDriveDisconnected"));
    } else {
      new Notice(t("disconnectedHereButGoogleCouldNot"), 0);
    }
    await this.setSyncStatus({ state: "disconnected" });
    this.onConnectionChange?.();
  }

  showAuthExportModal() {
    const auth = this.getStoredAuth();
    if (!auth) {
      new Notice(t("googleDriveIsNotConnectedOpen"));
      return;
    }
    // Sign-ins from 1.0.x do not name their OAuth client; the other device needs it to stay signed in.
    const client = auth.client_id ? {} : { client_id: this.settings.clientId, client_secret: this.settings.clientSecret };
    new AuthExportModal(this.app, { ...auth, ...client }).open();
  }

  async handleAuthImport(rawPayload: string) {
    let payload;
    try {
      payload = decodeTransferPayload(rawPayload);
    } catch {
      new Notice(t("thisIsNotACompleteSign"));
      return;
    }
    if (!payload.encrypted) {
      new Notice(t("thisSignInCodeHasNo"), 0);
      return;
    }
    const imported = await showAuthImportModal(this.app, payload);
    if (!imported) return;
    // Anyone can make a sign-in link. Connecting to a stranger's Google Drive would send them the notes, so the
    // account is looked up first and shown before anything is replaced.
    const candidate = this.newAuth(async () => {}, async () => {});
    candidate.setAuth(imported);
    const account = await candidate.getAccountLabel();
    const auth = candidate.getAuth();
    if (!account || !auth) {
      new Notice(t("couldNotCheckWhichGoogleAccount"), 0);
      return;
    }
    const current = this.getStoredAuth() ? this.accountLabel ?? await this.auth.getAccountLabel() ?? t("anotherAccount") : undefined;
    if (!(await confirmAuthImport(this.app, account, current))) return;
    await this.waitUntilIdle();
    this.auth.setAuth(auth);
    await this.savePluginData({ auth });
    await this.refreshAccountLabel();
    await this.setSyncStatus({ state: "idle" });
    new Notice(t("signedInToGoogleDrive"));
    this.setupWizard?.close();
    this.onConnectionChange?.();
    await this.promptForInitialSyncIfNeeded();
  }

  async markDisconnected() {
    this.auth?.setAuth(undefined);
    this.accountLabel = undefined;
    // Twice: each save keeps the previous file as data.json.bak, and that one still holds the sign-in.
    await this.savePluginDataNow({ auth: undefined });
    await this.savePluginDataNow({ auth: undefined });
  }

  /** The account must not change while a sync is moving files between it and the vault. */
  private async waitUntilIdle(): Promise<void> {
    while (this.isBusy()) await sleep(200);
  }

  private async refreshAccountLabel() {
    if (!this.getStoredAuth()) return;
    this.accountLabel = await this.auth.getAccountLabel();
    this.requestStatusRefresh();
  }

  // -------------------------------------------------------------------------
  // Files added by other apps
  // -------------------------------------------------------------------------

  private isIgnoredBySettings(path: string): boolean {
    return ignoreMatcherFor(this.settings.ignoredPaths)(path);
  }

  private externalMaxBytes(): number {
    return Math.max(1, Number(this.settings.externalMaxFileSizeMB) || DEFAULT_SETTINGS.externalMaxFileSizeMB) * 1024 * 1024;
  }

  private shouldFullScanExternal(manual: boolean): boolean {
    const last = this.pluginData.lastExternalFullScanAt;
    const hours = Math.max(1, Number(this.settings.externalFullScanHours) || DEFAULT_SETTINGS.externalFullScanHours);
    return manual || !last || Date.now() - last >= hours * 60 * 60 * 1000;
  }

  /** The import is on, but this sign-in cannot see other apps' files: say so once. */
  private handleExternalBlind() {
    const desktop = canUseBrowserFlow();
    if (this.externalBlindNotified || (!desktop && this.settings.externalBlindHintShown)) return;
    this.externalBlindNotified = true;
    if (!desktop) {
      this.settings.externalBlindHintShown = true;
      void this.saveSettings();
    }
    new Notice(desktop
      ? t("driveVaultSyncNotesThatOther")
      : t("driveVaultSyncThisPhoneUses"), 20000);
  }

  private handleExternalHeld(count: number) {
    if (!this.externalImportHeld) {
      new Notice(t("driveVaultSyncFilesAddedOutside", { count, limit: EXTERNAL_IMPORT_LIMIT }), 0);
    }
    this.externalImportHeld = true;
  }

  async previewExternalImport() {
    if (!this.hasFullDriveAccess()) {
      new Notice(t("thisSignInOnlySeesFiles"), 8000);
      return;
    }
    const notice = new Notice(t("lookingForFilesAddedOutsideObsidian"), 0);
    try {
      const state = await this.drive.loadRemoteState(this.settings.remoteFolderName, this.getVaultId());
      const knownIds = new Set(Object.values(state.manifest.files).map((file) => file.driveFileId));
      if (state.manifestFileId) knownIds.add(state.manifestFileId);
      const adopted = this.pluginData.externalAdopted ?? {};
      const driveTimes = new Map<string, number>();
      const candidates = await findChangedExternalFiles(
        this.drive,
        new ExternalPathResolver(this.drive, state.filesFolderId, state.rootFolderId),
        externalScanSince(this.pluginData.lastExternalScanAt),
        knownIds,
        (path) => this.isIgnoredBySettings(path),
        alreadyAdopted(adopted),
        driveTimes
      );
      const preview = planExternalImport(state.manifest, candidates, adopted, this.externalMaxBytes(), driveTimes);
      await this.appendSyncLog("external-import-preview", { count: preview.plan.length, skipped: countSkipReasons(preview.skipped) });
      notice.hide();
      new ExternalPreviewModal(this.app, preview, this.settings.externalImportMode === "on", (count) => this.approveExternalImport(count)).open();
    } catch (error) {
      notice.hide();
      new Notice(t("previewFailed", { error: explainError(error) }));
      await this.appendSyncLog("external-import-preview-failed", this.errorDetails(error));
    }
  }

  private async approveExternalImport(count: number) {
    this.externalLargeImportApproved = count > EXTERNAL_IMPORT_LIMIT;
    this.externalImportHeld = false;
    if (this.settings.externalImportMode !== "on") {
      this.settings.externalImportMode = "on";
      await this.saveSettings();
    }
    await this.syncNow(true);
  }

  /** Cheap poll between syncs: does the vault folder hold files the last sync did not know about? */
  private async hasNewExternalFiles(): Promise<boolean> {
    if (!this.hasFullDriveAccess() || this.settings.externalImportMode !== "on" || this.externalImportHeld) return false;
    if (Date.now() - this.lastExternalPollAt < EXTERNAL_POLL_INTERVAL_MS) return false;
    this.lastExternalPollAt = Date.now();
    try {
      const { rootFolderId, filesFolderId } = await this.drive.getVaultFolderIds(this.settings.remoteFolderName);
      if (!this.externalPollResolver?.matches(filesFolderId, rootFolderId)) {
        this.externalPollResolver = new ExternalPathResolver(this.drive, filesFolderId, rootFolderId);
      }
      const knownIds = new Set<string>();
      for (const entry of Object.values(this.pluginData.index ?? {})) if (entry.lastSyncedRemoteId) knownIds.add(entry.lastSyncedRemoteId);
      for (const record of Object.values(this.pluginData.localManifest?.records ?? {})) if (record.fileId) knownIds.add(record.fileId);
      const candidates = await findChangedExternalFiles(
        this.drive,
        this.externalPollResolver,
        externalScanSince(this.pluginData.lastExternalScanAt),
        knownIds,
        (path) => this.isIgnoredBySettings(path),
        alreadyAdopted(this.pluginData.externalAdopted ?? {})
      );
      return candidates.length > 0;
    } catch (error) {
      await this.appendSyncLog("cloud-watch-external-error", this.errorDetails(error));
      return false;
    }
  }

  // -------------------------------------------------------------------------
  // Backups
  // -------------------------------------------------------------------------

  async getBackups(): Promise<BackupMeta[]> {
    const state = await this.drive.loadRemoteState(this.settings.remoteFolderName, this.getVaultId());
    return state.manifest.backups ?? [];
  }

  async getManualBackups(): Promise<BackupMeta[]> {
    const state = await this.drive.loadRemoteState(this.settings.remoteFolderName, this.getVaultId());
    return state.manifest.manualBackups ?? [];
  }

  async createManualBackup(label: string): Promise<void> {
    await this.syncEngine.createManualBackup(label);
    new Notice(t("backupCreated", { label }));
    this.requestStatusRefresh();
  }

  async restoreFromBackup(backup: BackupMeta): Promise<void> {
    await this.syncEngine.restoreFromBackup(backup.fileId);
    new Notice(t("restoredFromTheBackupOfThe", { time: new Date(backup.createdAt).toLocaleString() }));
    this.afterLocalRestore();
  }

  async restoreFileFromBackup(backup: BackupMeta, path: string): Promise<void> {
    await this.syncEngine.restoreFileFromBackup(backup.fileId, path);
    new Notice(t("restored", { path }));
    this.afterLocalRestore();
  }

  /** Restored files must reach the cloud too; their own vault events were suppressed during the restore. */
  private afterLocalRestore() {
    this.syncEngine.consumeLocalWrites();
    this.pendingEventPaths.clear();
    this.requestStatusRefresh();
    this.scheduleAutoSync();
  }

  async deleteBackup(backup: BackupMeta): Promise<void> {
    await this.drive.trashFile(backup.folderId ?? backup.fileId);
    const state = await this.drive.loadRemoteState(this.settings.remoteFolderName, this.getVaultId());
    state.manifest.backups = (state.manifest.backups ?? []).filter((item) => item.id !== backup.id);
    await this.drive.saveManifest(state);
  }

  async deleteManualBackup(backup: BackupMeta): Promise<void> {
    await this.drive.trashFile(backup.folderId ?? backup.fileId);
    const state = await this.drive.loadRemoteState(this.settings.remoteFolderName, this.getVaultId());
    state.manifest.manualBackups = (state.manifest.manualBackups ?? []).filter((item) => item.id !== backup.id);
    await this.drive.saveManifest(state);
  }

  // -------------------------------------------------------------------------
  // Syncing
  // -------------------------------------------------------------------------

  private isBusy(): boolean {
    return this.syncRunning || this.startupSyncRunning || this.syncEngine?.isRunning() === true;
  }

  async syncNow(manual = false) {
    if (this.unloaded) return;
    if (this.syncRunning || this.syncEngine?.isRunning()) {
      await this.appendSyncLog("sync-skipped-already-running", { manual, syncRunning: this.syncRunning, engineRunning: this.syncEngine?.isRunning() });
      if (manual) this.openProgressModal();
      return;
    }
    if (this.dataLoadFailed) {
      await this.appendSyncLog("sync-skipped-settings-unreadable", { manual });
      if (manual) new Notice(SETTINGS_UNREADABLE);
      return;
    }
    if (!this.getStoredAuth()) {
      await this.appendSyncLog("sync-skipped-disconnected", { manual });
      if (manual) new Notice(t("googleDriveIsNotConnectedOpen"));
      await this.setSyncStatus({ state: "disconnected" });
      return;
    }
    if (!this.isInitialSyncCompleted()) {
      await this.appendSyncLog("sync-skipped-initial-sync-incomplete", { manual });
      if (manual) await this.promptForInitialSyncIfNeeded();
      return;
    }
    const startedAt = Date.now();
    const wasOffline = this.pluginData.syncStatus?.offline === true;
    this.syncRunning = true;
    if (this.debounceTimer !== undefined) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = undefined;
    }
    await this.appendSyncLog("sync-start", {
      manual,
      dirtyCount: this.dirtyPaths.size,
      startupSyncRunning: this.startupSyncRunning,
      normalUploadUnlocked: this.normalUploadUnlocked
    });
    await this.setSyncStatus({ ...this.pluginData.syncStatus, state: "syncing", lastStartedAt: startedAt, lastError: undefined, offline: undefined });
    try {
      this.log("Starting sync", { dirtyCount: this.dirtyPaths.size });
      this.dirtyPaths.clear();
      const summary = await this.syncEngine.syncNow(manual);
      if (summary) await this.recordSyncSuccess(summary);
      else await this.setSyncStatus({ ...this.pluginData.syncStatus, state: "idle" });
      await this.appendSyncLog("sync-finished", summary);
      if (summary?.deferred) this.scheduleDeferredRetry(summary.deferred);
    } catch (error) {
      if (this.unloaded) return;
      // Without a connection every edit would bring the same message: once is enough, the status bar keeps showing it.
      if (!isNetworkError(error)) new Notice(t("googleDriveSyncFailed", { error: explainError(error) }));
      else if (manual || !wasOffline) new Notice(explainError(error));
      this.log("Sync failed", error instanceof Error ? error.message : String(error));
      await this.appendSyncLog("sync-error", this.errorDetails(error));
      await this.recordSyncError(error);
    } finally {
      this.recentOwnWrites = this.syncEngine.consumeLocalWrites();
      this.ignoreOwnWritesUntil = Date.now() + OWN_WRITE_GRACE_MS;
      this.syncRunning = false;
      await this.appendSyncLog("sync-unlocked", { ownWrites: this.recentOwnWrites.size, pendingEvents: this.pendingEventPaths.size });
      this.schedulePendingEventSync();
    }
  }

  private async safeStartupSync() {
    if (this.startupSyncRunning || this.unloaded) return;
    this.startupSyncRunning = true;
    this.normalUploadUnlocked = false;
    await this.appendSyncLog("startup-sync-start");
    try {
      await this.syncNow(false);
      this.normalUploadUnlocked = true;
      await this.appendSyncLog("startup-sync-finished");
    } catch (error) {
      await this.appendSyncLog("startup-sync-error", this.errorDetails(error));
      throw error;
    } finally {
      this.startupSyncRunning = false;
      this.normalUploadUnlocked = true;
      this.configureTimers();
      await this.appendSyncLog("startup-sync-unlocked");
      this.schedulePendingEventSync();
    }
  }

  /** Edits made while a sync was running are synced right after it (minus files the sync wrote itself). */
  private schedulePendingEventSync() {
    if (this.unloaded || this.pendingEventPaths.size === 0 || this.isBusy()) return;
    const userEdits = [...this.pendingEventPaths].filter((path) => !this.recentOwnWrites.has(path));
    this.pendingEventPaths.clear();
    if (userEdits.length === 0) return;
    for (const path of userEdits) this.dirtyPaths.add(path);
    void this.appendSyncLog("vault-events-during-sync", { count: userEdits.length });
    this.scheduleAutoSync();
  }

  /** Cloud changes for notes being typed in were held back: try again once typing has paused. */
  private scheduleDeferredRetry(count: number) {
    if (this.deferredRetryTimer !== undefined) window.clearTimeout(this.deferredRetryTimer);
    void this.appendSyncLog("deferred-retry-scheduled", { count, delayMs: DEFERRED_RETRY_MS });
    this.deferredRetryTimer = window.setTimeout(() => {
      this.deferredRetryTimer = undefined;
      // A sync already running (e.g. from new typing) re-checks those notes itself and reschedules if needed.
      if (!this.isBusy()) void this.syncNow();
    }, DEFERRED_RETRY_MS);
  }

  private scheduleAutoSync() {
    if (this.unloaded || !this.settings.autoSyncEnabled || !this.getStoredAuth() || !this.isInitialSyncCompleted() || !this.normalUploadUnlocked) return;
    if (this.debounceTimer !== undefined) window.clearTimeout(this.debounceTimer);
    const delayMs = Math.max(1, this.settings.syncDebounceSeconds) * 1000;
    this.debounceTimer = window.setTimeout(() => {
      this.debounceTimer = undefined;
      void this.syncNow();
    }, delayMs);
  }

  async openDailyNoteSafely() {
    if (!this.getStoredAuth()) {
      new Notice(t("googleDriveIsNotConnectedOpen"));
      return;
    }
    if (this.isInitialSyncCompleted()) await this.syncNow(false);
    const { folder, format } = await this.readDailyNoteSettings();
    const fileName = `${moment().format(format || "YYYY-MM-DD")}.md`;
    const path = normalizePath(folder ? `${folder}/${fileName}` : fileName);
    const existing = this.app.vault.getAbstractFileByPath(path);
    let file: TFile;
    if (existing instanceof TFile) {
      file = existing;
    } else {
      const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
      if (parent) await ensureFolder(this.app.vault, parent);
      file = await this.app.vault.create(path, "");
    }
    await this.app.workspace.getLeaf(false).openFile(file);
  }

  /** Reads the folder and date format configured in the core Daily notes plugin, if any. */
  private async readDailyNoteSettings(): Promise<{ folder: string; format: string }> {
    try {
      const raw = await this.app.vault.adapter.read(normalizePath(`${this.app.vault.configDir}/daily-notes.json`));
      const parsed = JSON.parse(raw) as { folder?: unknown; format?: unknown };
      return {
        folder: typeof parsed.folder === "string" ? parsed.folder.trim().replace(/^\/+|\/+$/g, "") : "",
        format: typeof parsed.format === "string" ? parsed.format.trim() : ""
      };
    } catch {
      return { folder: "", format: "" };
    }
  }

  async cleanRemoteDuplicates() {
    if (this.isBusy()) {
      new Notice(t("waitForTheCurrentSyncTo"));
      return;
    }
    if (!this.getStoredAuth()) {
      new Notice(t("googleDriveIsNotConnectedOpen"));
      return;
    }
    await this.appendSyncLog("remote-cleanup-start");
    const notice = new Notice(t("scanningTheGoogleDriveFolder"), 0);
    try {
      const state = await this.drive.loadRemoteState(this.settings.remoteFolderName, this.getVaultId());
      const remoteFiles = await this.drive.listVaultFiles(state.filesFolderId);
      const manifestByPath = new Map<string, string>();
      const manifestIds = new Set<string>();
      for (const file of Object.values(state.manifest.files)) {
        if (file.deleted) continue;
        manifestByPath.set(file.path, file.driveFileId);
        manifestIds.add(file.driveFileId);
      }
      const candidates: RemoteCleanupCandidate[] = remoteFiles
        .filter((file) => !manifestIds.has(file.id))
        .map((file) => {
          const keptFileId = manifestByPath.get(file.path);
          return {
            id: file.id,
            path: file.path,
            name: file.name,
            modifiedTime: file.modifiedTime ? Date.parse(file.modifiedTime) : null,
            size: file.size !== undefined ? Number(file.size) : undefined,
            reason: keptFileId ? "duplicate" as const : "orphan" as const,
            keptFileId
          };
        })
        .sort((a, b) => a.path.localeCompare(b.path) || (b.modifiedTime ?? 0) - (a.modifiedTime ?? 0));
      notice.hide();
      await this.appendSyncLog("remote-cleanup-scanned", {
        remoteFiles: remoteFiles.length,
        candidates: candidates.length,
        duplicates: candidates.filter((item) => item.reason === "duplicate").length,
        orphans: candidates.filter((item) => item.reason === "orphan").length
      });
      if (candidates.length === 0) {
        new Notice(t("noLeftoverFilesFoundGoogleDrive"));
        return;
      }
      const selected = await chooseRemoteCleanupCandidates(this.app, candidates);
      if (!selected || selected.length === 0) {
        await this.appendSyncLog("remote-cleanup-cancelled", { candidates: candidates.length });
        return;
      }
      const movingText = (done: number) => t("movingOfFilesToTheGoogle", { done, count: selected.length });
      const progress = new Notice(movingText(0), 0);
      let done = 0;
      for (const candidate of selected) {
        await this.drive.trashFile(candidate.id);
        done += 1;
        progress.setMessage(movingText(done));
      }
      progress.hide();
      await this.appendSyncLog("remote-cleanup-finished", { trashed: selected.length });
      new Notice(t("movedLeftoverToTheGoogleDrive", { count: selected.length }));
    } catch (error) {
      notice.hide();
      await this.appendSyncLog("remote-cleanup-error", this.errorDetails(error));
      new Notice(explainError(error));
    }
  }

  private async resetCloudFromLocal(firstSync = false) {
    this.requireConnected();
    await this.setSyncStatus({ ...this.pluginData.syncStatus, state: "syncing", lastStartedAt: Date.now(), lastError: undefined, offline: undefined });
    this.openProgressModal();
    try {
      const summary = await this.syncEngine.resetCloudFromLocal({ firstSync });
      await this.recordSyncSuccess(summary);
      await this.markInitialSyncCompleted();
    } catch (error) {
      await this.recordSyncError(error);
      throw error;
    } finally {
      this.recentOwnWrites = this.syncEngine.consumeLocalWrites();
      this.ignoreOwnWritesUntil = Date.now() + OWN_WRITE_GRACE_MS;
      this.schedulePendingEventSync();
    }
  }

  private async resetLocalFromCloud(keepLocalPaths: string[], trashLocalPaths?: string[]) {
    this.requireConnected();
    await this.setSyncStatus({ ...this.pluginData.syncStatus, state: "syncing", lastStartedAt: Date.now(), lastError: undefined, offline: undefined });
    this.openProgressModal();
    try {
      const summary = await this.syncEngine.resetLocalFromCloud(keepLocalPaths, trashLocalPaths);
      await this.recordSyncSuccess(summary);
      await this.markInitialSyncCompleted();
    } catch (error) {
      await this.recordSyncError(error);
      throw error;
    } finally {
      this.recentOwnWrites = this.syncEngine.consumeLocalWrites();
      this.ignoreOwnWritesUntil = Date.now() + OWN_WRITE_GRACE_MS;
      this.schedulePendingEventSync();
    }
  }

  private async listLocalOnlyPaths(): Promise<string[]> {
    this.requireConnected();
    this.openProgressModal();
    return this.syncEngine.listLocalOnlyPaths();
  }

  async confirmAndResetCloudFromLocal() {
    if (this.isBusy()) {
      new Notice(t("waitForTheCurrentSyncTo"));
      return;
    }
    const confirmed = await confirmDangerAction(
      this.app,
      t("replaceTheCloudCopyWithThis"),
      t("theCloudCopyBecomesIdenticalTo"),
      t("replaceCloudCopy")
    );
    if (confirmed) await this.resetCloudFromLocal();
  }

  async confirmAndResetLocalFromCloud() {
    if (this.isBusy()) {
      new Notice(t("waitForTheCurrentSyncTo"));
      return;
    }
    const confirmed = await confirmDangerAction(
      this.app,
      t("replaceThisVaultWithTheCloud"),
      t("filesOnThisDeviceAreOverwritten"),
      t("continue")
    );
    if (!confirmed) return;
    const localOnlyPaths = await this.listLocalOnlyPaths();
    const keepPaths = localOnlyPaths.length > 0 ? await chooseLocalFilesToKeep(this.app, localOnlyPaths) : [];
    if (keepPaths === null) return;
    await this.resetLocalFromCloud(keepPaths);
  }

  async resetLocalSyncIndex() {
    if (this.isBusy()) {
      new Notice(t("waitForTheCurrentSyncTo"));
      return;
    }
    if (!(await confirmResetIndex(this.app))) return;
    await this.savePluginData({ index: {}, localManifest: undefined, cloudLink: undefined, pendingWrites: {} });
    new Notice(t("theSyncStateOfThisDevice"));
  }

  configureTimers() {
    if (this.syncTimer !== undefined) window.clearInterval(this.syncTimer);
    if (this.cloudWatchTimer !== undefined) window.clearInterval(this.cloudWatchTimer);
    this.syncTimer = undefined;
    this.cloudWatchTimer = undefined;
    if (this.unloaded) return;
    if (this.settings.fullSyncFallbackEnabled && this.isInitialSyncCompleted()) {
      const intervalMs = Math.max(1, this.settings.syncIntervalMinutes) * 60 * 1000;
      this.syncTimer = window.setInterval(() => void this.syncNow(), intervalMs);
    }
    if (this.settings.cloudWatchEnabled && this.isInitialSyncCompleted()) {
      const intervalMs = Math.max(10, this.settings.cloudWatchIntervalSeconds) * 1000;
      this.cloudWatchTimer = window.setInterval(() => void this.checkCloudForChanges(), intervalMs);
    }
  }

  /** Polls a tiny change marker of the cloud index and starts a sync only when another device changed something. */
  private async checkCloudForChanges() {
    if (this.unloaded || activeDocument.visibilityState === "hidden") return;
    if (navigator.onLine === false) {
      if (Date.now() - this.lastOfflineCheckAt < OFFLINE_CHECK_INTERVAL_MS) return;
      this.lastOfflineCheckAt = Date.now();
    }
    if (this.cloudWatchRunning || this.isBusy() || !this.normalUploadUnlocked || !this.getStoredAuth() || !this.isInitialSyncCompleted()) {
      if (Date.now() - this.lastCloudWatchSkipLogAt > 60000) {
        this.lastCloudWatchSkipLogAt = Date.now();
        await this.appendSyncLog("cloud-watch-skipped", {
          cloudWatchRunning: this.cloudWatchRunning,
          startupSyncRunning: this.startupSyncRunning,
          syncRunning: this.syncRunning,
          normalUploadUnlocked: this.normalUploadUnlocked,
          connected: this.getStoredAuth() !== undefined
        });
      }
      return;
    }
    this.cloudWatchRunning = true;
    try {
      const marker = await this.drive.getManifestMarker(this.settings.remoteFolderName);
      if (!marker) {
        await this.appendSyncLog("cloud-watch-no-manifest");
        return;
      }
      if (this.pluginData.syncStatus?.offline) {
        await this.appendSyncLog("cloud-watch-connection-is-back");
        await this.syncNow();
        return;
      }
      if (marker === this.pluginData.lastRemoteManifestVersion) {
        if (await this.hasNewExternalFiles()) {
          await this.appendSyncLog("cloud-watch-external-files");
          await this.syncNow();
        }
        return;
      }
      await this.appendSyncLog("cloud-watch-trigger-sync", { marker, previous: this.pluginData.lastRemoteManifestVersion });
      this.log("Cloud watch detected a remote change", { marker });
      // Remember the marker first so a failing sync is not retried every few seconds;
      // the periodic full check and the next edit still pick the change up.
      this.pluginData = { ...this.pluginData, lastRemoteManifestVersion: marker };
      await this.syncNow();
    } catch (error) {
      this.log("Cloud watch failed", error instanceof Error ? error.message : String(error));
      await this.appendSyncLog("cloud-watch-error", this.errorDetails(error));
    } finally {
      this.cloudWatchRunning = false;
    }
  }

  // -------------------------------------------------------------------------
  // Commands & vault events
  // -------------------------------------------------------------------------

  private registerCommands() {
    this.addCommand({
      id: "preview-external-files",
      name: t("previewFilesAddedOutsideObsidianDry"),
      icon: "search",
      callback: () => void this.previewExternalImport()
    });
    this.addCommand({
      id: "sync-now",
      name: t("syncNow"),
      icon: "refresh-cw",
      callback: () => void this.syncNow(true)
    });
    this.addCommand({
      id: "show-sync-progress",
      name: t("showSyncProgress"),
      icon: "list-checks",
      callback: () => this.openProgressModal()
    });
    this.addCommand({
      id: "show-failed-files",
      name: t("showFilesThatFailedToSync"),
      icon: "alert-circle",
      callback: () => this.openSyncFailuresModal()
    });
    this.addCommand({
      id: "open-sync-log",
      name: t("openSyncLog"),
      icon: "scroll-text",
      callback: () => this.openSyncLogModal()
    });
    this.addCommand({
      id: "connect-google-drive",
      name: t("connectGoogleDrive"),
      callback: () => void this.connectGoogleDrive().catch((error) => new Notice(explainError(error)))
    });
    this.addCommand({
      id: "disconnect-google-drive",
      name: t("disconnectGoogleDrive"),
      checkCallback: (checking) => {
        if (!this.getStoredAuth()) return false;
        if (!checking) void this.disconnectGoogleDrive();
        return true;
      }
    });
    this.addCommand({
      id: "open-daily-note-after-sync",
      name: t("syncThenOpenTodaysDailyNote"),
      icon: "calendar-check",
      callback: () => void this.openDailyNoteSafely()
    });
    this.addCommand({
      id: "clean-remote-duplicates",
      name: t("cleanUpLeftoverFilesInGoogle"),
      callback: () => void this.cleanRemoteDuplicates()
    });
    this.addCommand({
      id: "reset-local-sync-index",
      name: t("forgetTheSyncStateOfThis"),
      callback: () => void this.resetLocalSyncIndex()
    });
  }

  private registerVaultEvents() {
    const handle = (file: TAbstractFile | null, extraPath?: string) => {
      const path = file?.path;
      const paths = [path, extraPath].filter((value): value is string => !!value);
      const relevant = paths.filter((candidate) => !this.isExcludedPath(candidate));
      if (paths.length > 0 && relevant.length === 0) return;
      if (this.isBusy()) {
        for (const candidate of relevant) this.pendingEventPaths.add(candidate);
        return;
      }
      if (Date.now() < this.ignoreOwnWritesUntil && relevant.every((candidate) => this.recentOwnWrites.has(candidate))) return;
      for (const candidate of relevant) this.dirtyPaths.add(candidate);
      this.scheduleAutoSync();
    };
    this.registerEvent(this.app.vault.on("create", (file) => handle(file)));
    this.registerEvent(this.app.vault.on("modify", (file) => handle(file)));
    this.registerEvent(this.app.vault.on("delete", (file) => handle(file)));
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => handle(file, oldPath)));
  }

  /** The cloud is not watched while Obsidian is in the background, and phones freeze it there: catch up on return. */
  private registerLifecycle() {
    this.registerDomEvent(window, "online", () => {
      if (this.pluginData.syncStatus?.offline && this.syncsByItself()) void this.syncNow();
      else this.handleAppResumed();
    });
    this.registerDomEvent(activeDocument, "visibilitychange", () => {
      if (activeDocument.visibilityState !== "hidden") this.handleAppResumed();
      else if (Platform.isMobile) this.handleAppHidden();
    });
  }

  /** Whether a sync that failed without a connection is repeated without the user. */
  syncsByItself(): boolean {
    return this.settings.autoSyncEnabled || this.settings.cloudWatchEnabled || this.settings.fullSyncFallbackEnabled;
  }

  /** Sends edits waiting for the debounce right away: the system may freeze the app before the timer fires. */
  private handleAppHidden() {
    if (this.debounceTimer === undefined) return;
    window.clearTimeout(this.debounceTimer);
    this.debounceTimer = undefined;
    void this.syncNow();
  }

  private handleAppResumed() {
    if (Date.now() - this.lastResumeCheckAt < RESUME_CHECK_MIN_INTERVAL_MS) return;
    this.lastResumeCheckAt = Date.now();
    if (this.dirtyPaths.size > 0 || (this.pluginData.offlineQueue?.length ?? 0) > 0) this.scheduleAutoSync();
    else if (this.settings.cloudWatchEnabled) void this.checkCloudForChanges();
  }

  private isExcludedPath(path: string): boolean {
    return path.startsWith(".sync/")
      || path.startsWith(".trash/")
      || path.startsWith(`${this.pluginDir}/`)
      || this.isIgnoredBySettings(path);
  }

  // -------------------------------------------------------------------------
  // Identity & first sync
  // -------------------------------------------------------------------------

  private getVaultId(): string {
    if (this.pluginData.vaultId) return this.pluginData.vaultId;
    const vaultId = randomHex(16);
    this.pluginData.vaultId = vaultId;
    void this.savePluginData({ vaultId });
    return vaultId;
  }

  private getDeviceId(): string {
    if (this.pluginData.deviceId) return this.pluginData.deviceId;
    const deviceId = randomHex(12);
    this.pluginData.deviceId = deviceId;
    void this.savePluginData({ deviceId });
    return deviceId;
  }

  private getDeviceName(): string {
    const shortId = this.getDeviceId().slice(0, 6);
    return this.settings.deviceName.trim() || t("device", { shortId });
  }

  private ensureDeviceIdentity() {
    const deviceId = this.getDeviceId();
    if (!this.settings.deviceName.trim()) {
      const shortId = deviceId.slice(0, 4);
      const kind = Platform.isMobile ? (Platform.isTablet ? t("tablet") : t("phone")) : Platform.isMacOS ? t("mac") : Platform.isWin ? t("windowsPc") : t("computer");
      this.settings.deviceName = `${kind} ${shortId}`;
      void this.saveSettings();
    }
  }

  private requireConnected() {
    if (this.dataLoadFailed) throw new Error(SETTINGS_UNREADABLE);
    if (!this.getStoredAuth()) throw new Error(t("googleDriveIsNotConnectedOpen"));
  }

  isInitialSyncCompleted(): boolean {
    return this.pluginData.initialSyncCompleted === true;
  }

  async promptForInitialSyncIfNeeded() {
    if (!this.getStoredAuth() || this.isInitialSyncCompleted()) return;
    const direction = await chooseInitialSyncDirection(this.app);
    if (!direction) return this.postponeInitialSync();
    try {
      await this.runInitialSync(direction);
    } catch (error) {
      new Notice(explainError(error), 0);
    }
  }

  private postponeInitialSync() {
    new Notice(t("syncingIsPausedUntilYouChoose"));
    this.onConnectionChange?.();
  }

  /** Counts first, shows account, folder and numbers, and changes files only after a yes. */
  async runInitialSync(direction: InitialSyncDirection): Promise<void> {
    this.requireConnected();
    if (this.isInitialSyncCompleted()) {
      new Notice(t("thisDeviceIsAlreadySyncing"));
      return;
    }
    if (this.isBusy()) {
      new Notice(t("waitForTheCurrentSyncTo"));
      return;
    }
    const counting = new Notice(t("countingTheFilesNothingIsChanged"), 0);
    let preview: FirstSyncPreview;
    try {
      preview = await this.syncEngine.previewFirstSync(direction);
      if (!this.accountLabel) await this.refreshAccountLabel();
    } finally {
      counting.hide();
    }
    const folder = this.settings.remoteFolderName;
    if (direction === "local-to-cloud" && preview.cloudFiles > 0) {
      const download = await confirmDangerAction(
        this.app,
        t("googleDriveAlreadyHoldsAVault"),
        t("theFolderAlreadyHasASynced", { folder, cloudFiles: preview.cloudFiles }),
        t("downloadInstead")
      );
      return download ? this.runInitialSync("cloud-to-local") : this.postponeInitialSync();
    }
    if (direction === "cloud-to-local" && preview.cloudFiles === 0) {
      const upload = await confirmDangerAction(
        this.app,
        t("thereIsNothingToDownloadYet"),
        t("theFolderInThisGoogleDrive", { folder }),
        t("uploadThisVault")
      );
      return upload ? this.runInitialSync("local-to-cloud") : this.postponeInitialSync();
    }
    if (direction === "cloud-to-local" && preview.looksLikeAnotherVault && !(await confirmDangerAction(
      this.app,
      t("thisLooksLikeADifferentVault"),
      t("googleDriveHoldsFilesAndThis", { cloudFiles: preview.cloudFiles, localFiles: preview.localFiles, common: preview.common }),
      t("mixThemAnyway")
    ))) return this.postponeInitialSync();

    let keep: string[] = [];
    if (direction === "cloud-to-local" && preview.localOnly.length > 0) {
      const chosen = await chooseLocalFilesToKeep(this.app, preview.localOnly);
      if (chosen === null) return this.postponeInitialSync();
      keep = chosen;
    }
    const kept = new Set(keep);
    const trash = direction === "cloud-to-local" ? preview.localOnly.filter((path) => !kept.has(path)) : [];
    const confirmed = await confirmFirstSync(this.app, {
      direction,
      account: this.accountLabel,
      folder,
      download: preview.download,
      replace: preview.replace,
      same: preview.same,
      unstorable: preview.unstorable,
      upload: direction === "cloud-to-local" ? keep.length : preview.upload,
      trash: trash.length,
      backups: this.settings.backupEnabled
    });
    if (!confirmed) return this.postponeInitialSync();
    if (direction === "local-to-cloud") await this.resetCloudFromLocal(true);
    else await this.resetLocalFromCloud(keep, trash);
  }

  private async markInitialSyncCompleted() {
    if (this.pluginData.initialSyncCompleted) return;
    await this.savePluginDataNow({ initialSyncCompleted: true });
    this.normalUploadUnlocked = true;
    this.configureTimers();
    this.onConnectionChange?.();
  }

  // -------------------------------------------------------------------------
  // Status, progress & reports
  // -------------------------------------------------------------------------

  private async setSyncStatus(status: SyncStatus) {
    this.pluginData = { ...this.pluginData, syncStatus: status };
    this.updateStatusBar();
    this.requestStatusRefresh();
    if (status.state === "syncing") return;
    if (this.scheduledSave || this.statusKey() !== this.savedStatus || Date.now() - this.savedStatusAt >= STATUS_SAVE_INTERVAL_MS) {
      await this.savePluginDataNow({});
    }
  }

  private handleStatusBarClick() {
    if (this.syncEngine?.getProgress().active || !this.getStoredAuth() || !this.isInitialSyncCompleted()) {
      if (!this.getStoredAuth() || !this.isInitialSyncCompleted()) {
        void this.promptForInitialSyncIfNeeded();
        if (!this.getStoredAuth()) this.openSetupWizard();
        return;
      }
      this.openProgressModal();
      return;
    }
    void this.syncNow(true);
  }

  openProgressModal() {
    if (this.progressModal) {
      this.progressModal.render(this.syncEngine.getProgress());
      return;
    }
    if (isDecisionModalOpen()) {
      new Notice(t("finishTheOpenSyncDialogFirst"));
      return;
    }
    this.progressModal = new SyncProgressModal(
      this.app,
      this.syncEngine.getProgress(),
      () => { this.progressModal = undefined; },
      { openFailures: () => this.openSyncFailuresModal() }
    );
    this.progressModal.open();
  }

  openSyncFailuresModal() {
    new SyncFailuresModal(this.app, {
      getFailures: () => this.getSyncFailures(),
      clearOne: (path) => this.clearSyncFailure(path),
      clearAll: () => this.clearSyncFailures(),
      retry: () => void this.syncNow(true)
    }).open();
  }

  openSyncLogModal() {
    new SyncLogModal(this.app, (withNames) => this.buildSyncLogReport(withNames)).open();
  }

  private handleProgressUpdate(state: SyncProgressState) {
    this.updateStatusBar();
    this.updateMobileProgressNotice(state);
    this.progressModal?.render(state);
    this.requestStatusRefresh();
  }

  /** Phones have no status bar, so syncs that transfer files report their progress in a notice. */
  private updateMobileProgressNotice(state: SyncProgressState) {
    if (!Platform.isMobile) return;
    if (!state.active || this.progressModal) {
      this.mobileProgressNotice?.hide();
      this.mobileProgressNotice = undefined;
      return;
    }
    if (state.total === 0) return;
    const message = t("syncingWithGoogleDriveOf", { completed: state.completed, total: state.total });
    if (this.mobileProgressNotice) this.mobileProgressNotice.setMessage(message);
    else this.mobileProgressNotice = new Notice(message, 0);
  }

  /** Throttles settings-tab refreshes to one per animation frame. */
  private requestStatusRefresh() {
    if (!this.onStatusChange || this.statusRefreshQueued) return;
    this.statusRefreshQueued = true;
    window.requestAnimationFrame(() => {
      this.statusRefreshQueued = false;
      this.onStatusChange?.();
    });
  }

  private updateStatusBar() {
    const connected = this.getStoredAuth() !== undefined;
    const progress = this.syncEngine?.getProgress();
    const syncing = progress?.active === true;
    const status = this.pluginData.syncStatus;
    const failures = this.getSyncFailures().length;
    const state = overallState({ connected, syncing, firstSyncDone: this.isInitialSyncCompleted(), status, failures });

    const icon = statusIcon(state);
    let text = "";
    let label = t("googleDriveClickToSync");
    if (state === "disconnected") {
      label = t("googleDriveNotConnectedOpenThe");
    } else if (state === "syncing" && progress) {
      if (progress.stage === "scanning" && progress.stageTotal > 0) text = `${progressPercent(progress)}%`;
      else if (progress.total > 0) text = `${progress.completed}/${progress.total}`;
      label = t("clickForDetails", { operation: progress.operation, value: progress.stageDetail || STAGE_LABELS[progress.stage] });
    } else if (state === "offline") {
      label = t("googleDriveNoConnection");
    } else if (state === "error") {
      text = t("syncError");
      label = t("googleDriveClickToRetry", { value: status?.lastError ?? t("theLastSyncFailed") });
    } else if (state === "first-sync") {
      label = t("googleDriveChooseHowThisDevice");
    } else if (state === "decisions") {
      const count = waitingDecisions(status);
      text = `${count}`;
      label = t("googleDriveDecisionsWaiting", { count });
    } else if (state === "failed") {
      text = `${failures}`;
      label = t("googleDriveCouldNotBeSynced", { failures });
    } else if (state === "synced") {
      label = t("googleDriveEverythingSyncedClickTo", { time: status?.lastFinishedAt ? ` (${new Date(status.lastFinishedAt).toLocaleTimeString()})` : "" });
    }

    const shown = [state, icon, text, label].join("\n");
    if (shown === this.shownStatus) return;
    this.shownStatus = shown;
    if (this.statusBarEl) {
      this.statusBarEl.empty();
      this.statusBarEl.toggleClass("is-syncing", state === "syncing");
      this.statusBarEl.toggleClass("is-error", state === "error");
      const iconEl = this.statusBarEl.createSpan("dvs-status-bar-icon");
      setIcon(iconEl, icon);
      if (text) this.statusBarEl.createSpan({ text, cls: "dvs-status-bar-text" });
      this.statusBarEl.setAttribute("aria-label", label);
    }
    if (this.ribbonEl) {
      setIcon(this.ribbonEl, icon);
      this.ribbonEl.toggleClass("dvs-ribbon-syncing", state === "syncing");
      this.ribbonEl.setAttribute("aria-label", label);
    }
  }

  private async recordSyncSuccess(summary: SyncSummary) {
    // Exactly the version this sync worked with: whatever another device saved since then is noticed by the next check.
    this.pluginData = { ...this.pluginData, lastRemoteManifestVersion: this.provider.marker() ?? this.pluginData.lastRemoteManifestVersion };
    await this.setSyncStatus({
      state: "idle",
      lastStartedAt: summary.startedAt,
      lastFinishedAt: summary.finishedAt,
      lastDurationMs: summary.durationMs,
      lastSummary: summary
    });
  }

  private async recordSyncError(error: unknown) {
    await this.setSyncStatus({
      state: "error",
      lastStartedAt: this.pluginData.syncStatus?.lastStartedAt,
      lastFinishedAt: Date.now(),
      lastError: explainError(error),
      ...(isNetworkError(error) ? { offline: true } : {}),
      lastSummary: this.pluginData.syncStatus?.lastSummary
    });
  }

  getSyncFailures(): SyncFailureEntry[] {
    return this.pluginData.syncFailures ?? [];
  }

  async clearSyncFailures() {
    await this.savePluginData({ syncFailures: [] });
    this.updateStatusBar();
    this.requestStatusRefresh();
  }

  async clearSyncFailure(path: string) {
    await this.savePluginData({ syncFailures: this.getSyncFailures().filter((entry) => entry.path !== path) });
    this.updateStatusBar();
    this.requestStatusRefresh();
  }

  /** Adds new failures and clears entries for files that were attempted again and succeeded. */
  private async recordSyncFailures(failures: TransferFailure[], attemptedPaths: string[], operation: string) {
    const existing = this.getSyncFailures();
    if (existing.length === 0 && failures.length === 0) return;
    const now = Date.now();
    const attempted = new Set(attemptedPaths);
    const failedNow = new Set(failures.map((failure) => failure.path));
    const kept = existing.filter((entry) => !attempted.has(entry.path) || failedNow.has(entry.path));
    const byPath = new Map(kept.map((entry) => [entry.path, { ...entry }]));
    for (const failure of failures) {
      const entry = byPath.get(failure.path);
      if (entry) {
        entry.error = failure.error;
        entry.operation = operation;
        entry.lastFailedAt = now;
        entry.count += 1;
      } else {
        byPath.set(failure.path, { path: failure.path, error: failure.error, operation, firstFailedAt: now, lastFailedAt: now, count: 1 });
      }
    }
    const next = Array.from(byPath.values()).sort((a, b) => b.lastFailedAt - a.lastFailedAt).slice(0, 200);
    this.stagePluginData({ syncFailures: next });
    this.updateStatusBar();
    this.requestStatusRefresh();
  }

  private async buildSyncLogReport(withNames: boolean): Promise<string> {
    const status = this.pluginData.syncStatus;
    const progress = this.syncEngine?.getProgress();
    const settings = this.settings;
    const lines: string[] = [];
    const iso = (value?: number) => (value ? new Date(value).toISOString() : "—");
    const row = (label: string, value: string | number | boolean | undefined | null) => lines.push(`${label}: ${value === undefined || value === null || value === "" ? "—" : String(value)}`);

    lines.push("=== Drive Vault Sync — sync log ===");
    row("Generated", new Date().toISOString());
    row("Plugin version", this.manifest.version);
    row("Platform", Platform.isMobile ? "mobile" : "desktop");
    row("Device name", this.getDeviceName());
    row("Log session id", this.logSessionId);
    lines.push("", "--- Runtime state ---");
    row("Connected", this.getStoredAuth() !== undefined);
    row("Account", this.accountLabel);
    row("Initial sync completed", this.isInitialSyncCompleted());
    row("Sync running (plugin lock)", this.syncRunning);
    row("Sync engine running", this.syncEngine?.isRunning() ?? false);
    row("Startup sync running", this.startupSyncRunning);
    row("Cloud watch running", this.cloudWatchRunning);
    row("Normal upload unlocked", this.normalUploadUnlocked);
    row("Dirty paths queued", this.dirtyPaths.size);
    row("Edits waiting for the next sync", this.pendingEventPaths.size);
    row("Full-sync timer active", this.syncTimer !== undefined);
    row("Cloud-watch timer active", this.cloudWatchTimer !== undefined);
    row("Debounce timer active", this.debounceTimer !== undefined);
    row("Offline queue operations", this.pluginData.offlineQueue?.length ?? 0);
    row("Remote reset commands applied", this.pluginData.appliedCommandIds?.length ?? 0);
    row("Cloud index marker", this.pluginData.lastRemoteManifestVersion);
    lines.push("", "--- Last sync status ---");
    row("State", status?.state);
    row("Last started", iso(status?.lastStartedAt));
    row("Last finished", iso(status?.lastFinishedAt));
    row("Last duration", status?.lastDurationMs !== undefined ? `${(status.lastDurationMs / 1000).toFixed(1)}s` : undefined);
    row("Last error", status?.lastError);
    if (status?.lastSummary) {
      const summary = status.lastSummary;
      row("Last summary", `${summary.uploads} uploads, ${summary.downloads} downloads, ${summary.localDeletes} local deletes, ${summary.remoteDeletes} remote deletes, ${summary.conflicts} conflicts, ${summary.errors} errors${summary.command ? ` (command: ${summary.command})` : ""}`);
    }
    lines.push("", "--- Progress ---");
    if (progress) {
      row("Operation", progress.operation);
      row("Active", progress.active);
      row("Stage", `${progress.stage} — ${progress.stageDetail}`);
      row("Completed / total", `${progress.completed} / ${progress.total} (${progressPercent(progress)}%)`);
      row("Counts", Object.entries(progress.counts).filter(([, value]) => value > 0).map(([key, value]) => `${key} ${value}`).join(", "));
      if (progress.error) row("Error", progress.error);
      if (progress.items.length > 0) {
        lines.push("Recent items:");
        for (const item of progress.items.slice(0, 60)) lines.push(`  [${item.status}] ${item.kind} — ${item.path}${item.detail ? ` (${item.detail})` : ""}`);
      }
    } else {
      lines.push("(progress tracker unavailable)");
    }
    lines.push("", "--- Settings (secrets excluded) ---");
    row("Remote folder", settings.remoteFolderName);
    row("Auto sync local changes", settings.autoSyncEnabled);
    row("Sync on startup", settings.syncOnStartup);
    row("Full sync fallback", `${settings.fullSyncFallbackEnabled} / every ${settings.syncIntervalMinutes} min`);
    row("Cloud watch", `${settings.cloudWatchEnabled} / every ${settings.cloudWatchIntervalSeconds} s`);
    row("Sync delay after edits", `${settings.syncDebounceSeconds} s`);
    row("Conflict policy", settings.conflictPolicy);
    row("Backups", `${settings.backupEnabled} / mode ${settings.backupMode} / keep ${settings.maxBackups} / interval ${settings.backupIntervalMinutes} min`);
    row("Request concurrency", settings.requestConcurrency);
    row("Max deletion percent", settings.maxDeletionPercent);
    row("Debug mode", settings.debugMode);
    row("OAuth client id set", !!settings.clientId);
    row("OAuth client secret set", !!settings.clientSecret);
    row("Ignored path entries", settings.ignoredPaths.split(/\r?\n/).filter((line) => line.trim().length > 0).length);
    lines.push("");
    const failures = this.getSyncFailures();
    lines.push(`--- Files that failed to sync (${failures.length}) ---`);
    if (failures.length === 0) lines.push("(none)");
    for (const failure of failures.slice(0, 100)) {
      lines.push(`- ${failure.path} [${failure.operation}, ${failure.count}×, last ${iso(failure.lastFailedAt)}]`);
      lines.push(`  ${failure.error.replace(/\n/g, " ")}`);
    }
    lines.push("", `--- Recent activity (${SYNC_LOG_PATH}) ---`);
    await this.flushSyncLog().catch(() => undefined);
    let logText = "";
    try {
      logText = await this.app.vault.adapter.read(SYNC_LOG_PATH);
    } catch {
      logText = "";
    }
    const tail = logText.split(/\r?\n/).filter((line) => line.length > 0).slice(-200).join("\n");
    lines.push(tail || "(no activity logged yet)");
    const report = lines.join("\n");
    if (withNames) return report;
    return redactReport(report, {
      paths: [
        ...this.app.vault.getFiles().map((file) => file.path),
        ...Object.keys(this.pluginData.index ?? {}),
        ...failures.map((failure) => failure.path),
        ...(progress?.items.map((item) => item.path) ?? [])
      ],
      names: [this.getDeviceName(), this.accountLabel ?? "", settings.remoteFolderName === DEFAULT_SETTINGS.remoteFolderName ? "" : settings.remoteFolderName, this.app.vault.getName()]
    });
  }

  private async appendSyncLog(message: string, details?: unknown): Promise<void> {
    const suffix = details === undefined ? "" : ` ${sanitizeLogValue(details)}`;
    this.pendingLogLines.push(`${new Date().toISOString()} [${this.logSessionId}] ${message}${suffix}\n`);
    if (this.logFlushTimer === undefined) {
      this.logFlushTimer = window.setTimeout(() => {
        this.logFlushTimer = undefined;
        void this.flushSyncLog();
      }, 1000);
    }
  }

  private flushSyncLog(): Promise<void> {
    this.logWrites = this.logWrites.then(() => this.writeSyncLog());
    return this.logWrites;
  }

  private async writeSyncLog(): Promise<void> {
    if (this.pendingLogLines.length === 0) return;
    const added = this.pendingLogLines.join("");
    this.pendingLogLines = [];
    const { adapter } = this.app.vault;
    try {
      if (this.logSize === undefined) {
        if (!(await adapter.exists(".sync"))) await adapter.mkdir(".sync");
        this.logSize = (await adapter.stat(SYNC_LOG_PATH))?.size ?? 0;
      }
      if (this.logSize === 0) {
        await adapter.write(SYNC_LOG_PATH, added);
        this.logSize = byteSize(added);
      } else if (this.logSize < MAX_SYNC_LOG_BYTES) {
        await adapter.append(SYNC_LOG_PATH, added);
        this.logSize += byteSize(added);
      } else {
        // Only the newer half stays, so this rewrite is rare.
        const recent = `${await adapter.read(SYNC_LOG_PATH)}${added}`.slice(-MAX_SYNC_LOG_BYTES / 2);
        const next = `${new Date().toISOString()} [${this.logSessionId}] log-truncated\n${recent.slice(recent.indexOf("\n") + 1)}`;
        await adapter.write(SYNC_LOG_PATH, next);
        this.logSize = byteSize(next);
      }
    } catch (error) {
      console.warn("[Drive Vault Sync] Could not write the sync log", error);
    }
  }

  private errorDetails(error: unknown): Record<string, string | undefined> {
    return {
      name: error instanceof Error ? error.name : undefined,
      message: error instanceof Error ? error.message : String(error),
      ...(error instanceof GoogleApiError ? { action: error.action, status: String(error.status), reason: error.reason } : {}),
      stack: error instanceof Error ? error.stack : undefined
    };
  }
}

function randomHex(bytes: number): string {
  const values = new Uint8Array(bytes);
  crypto.getRandomValues(values);
  return Array.from(values).map((value) => value.toString(16).padStart(2, "0")).join("");
}

/** JSON of data.json. The sync state of a large vault is by far the biggest part and is written in portions. */
async function serializePluginData({ index, localManifest, ...rest }: StoredPluginData): Promise<string> {
  let body = JSON.stringify(rest).slice(0, -1);
  if (index) body += `,"index":${await stringifyEntries(index)}`;
  if (localManifest) {
    const { records, ...meta } = localManifest;
    body += `,"localManifest":${JSON.stringify(meta).slice(0, -1)},"records":${await stringifyEntries(records)}}`;
  }
  return `${body}}`;
}
