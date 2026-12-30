import { App, ButtonComponent, Notice, PluginSettingTab, Setting, SliderComponent, setIcon } from "obsidian";
import { canUseBrowserFlow } from "./browserSignIn";
import { ConnectionCheck, checkConnection } from "./connectionTest";
import { explainError } from "./errors";
import type DriveVaultSyncPlugin from "./main";
import { COUNT_LABELS, confirmDangerAction, destructive, labelledBy, relativeTime, requestManualBackupName, showBackupRestoreModal } from "./modals";
import { progressPercent } from "./progress";
import { overallState, statusIcon, waitingDecisions } from "./status";
import { BackupMeta, DEFAULT_SETTINGS, DriveVaultSyncSettings, InitialSyncDirection } from "./types";
import { t } from "./strings";

/** For people who set the plugin up with this kind of key; new installs use the wizard. */
const DEVICE_CLIENT_STEPS = [
  t("openConsoleCloudGoogleComWith"),
  t("googleAuthPlatformClientsCreateClient"),
  t("applicationTypeTvsAndLimitedInput"),
  t("copyTheClientIdAndThe")
];

const FULL_ACCESS_STEPS = [
  t("openConsoleCloudGoogleComWith2"),
  t("createClientApplicationTypeDesktopApp"),
  t("copyItsClientIdAndClient"),
  t("pressSignInWithFullAccess")
];

/** The settings whose value is a boolean, a number, a text. */
type KeysOf<T> = { [K in keyof DriveVaultSyncSettings]-?: DriveVaultSyncSettings[K] extends T | undefined ? K : never }[keyof DriveVaultSyncSettings];
type ButtonStyle = "main" | "danger";

export class DriveVaultSyncSettingTab extends PluginSettingTab {
  private statusCardEl?: HTMLElement;
  private advancedOpen = false;

  constructor(app: App, private plugin: DriveVaultSyncPlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl, plugin } = this;
    const { scrollTop } = containerEl;
    containerEl.empty();
    containerEl.addClass("dvs-settings");
    plugin.onConnectionChange = () => this.display();
    plugin.onStatusChange = () => this.renderStatusCard();
    this.statusCardEl = containerEl.createDiv("dvs-status-card");
    this.renderStatusCard();

    const connected = plugin.getStoredAuth() !== undefined;
    if (!connected) this.renderSetup(containerEl);
    else if (!plugin.isInitialSyncCompleted()) this.renderFirstSync(containerEl);
    if (connected) {
      this.renderSync(containerEl);
      this.renderBackups(containerEl);
      this.renderDevice(containerEl);
    }
    this.renderAdvanced(containerEl, connected);
    if (connected) this.renderDangerZone(containerEl);
    nameFields(containerEl);
    containerEl.scrollTop = scrollTop;
  }

  hide(): void {
    this.plugin.onConnectionChange = undefined;
    this.plugin.onStatusChange = undefined;
    this.statusCardEl = undefined;
  }

  // -------------------------------------------------------------------------
  // Building blocks: every field shows one setting and saves it
  // -------------------------------------------------------------------------

  private async change<K extends keyof DriveVaultSyncSettings>(key: K, value: DriveVaultSyncSettings[K], then?: () => void) {
    this.plugin.settings[key] = value;
    await this.plugin.saveSettings();
    then?.();
  }

  private value<K extends keyof DriveVaultSyncSettings>(key: K): DriveVaultSyncSettings[K] {
    return this.plugin.settings[key] ?? DEFAULT_SETTINGS[key];
  }

  private addToggle(row: Setting, key: KeysOf<boolean>, then?: () => void): Setting {
    return row.addToggle((toggle) => toggle.setValue(this.value(key) === true).onChange((value) => this.change(key, value, then)));
  }

  private addText(row: Setting, key: KeysOf<string>, { placeholder = "", secret = false, fallback = "" } = {}): Setting {
    return row.addText((text) => {
      if (secret) text.inputEl.type = "password";
      text.setPlaceholder(placeholder).setValue(String(this.value(key))).onChange((value) => this.change(key, (value.trim() || fallback) as never));
    });
  }

  /** While something that is no number is typed, the last good value stays. */
  private addNumber(row: Setting, key: KeysOf<number>, smallest: number): Setting {
    return row.addText((text) => text.setValue(String(this.value(key))).onChange(async (typed) => {
      const value = Number(typed);
      if (typed.trim() && Number.isFinite(value) && value >= smallest) await this.change(key, value);
    }));
  }

  private addSlider(row: Setting, key: KeysOf<number>, [from, to, step]: [number, number, number], then?: () => void): Setting {
    return row.addSlider((slider) => showValue(slider).setLimits(from, to, step).setValue(Math.max(from, Number(this.value(key))))
      .onChange((value) => this.change(key, value, then)));
  }

  private addChoice<K extends keyof DriveVaultSyncSettings>(row: Setting, key: K, options: Array<[DriveVaultSyncSettings[K], string]>, then?: () => void): Setting {
    return row.addDropdown((dropdown) => {
      const current = this.value(key);
      // A value from an older version or from data.json is shown as it is, not replaced by the first one of the list.
      for (const [value, label] of options.some(([value]) => value === current) ? options : [...options, [current, everyInterval(key, Number(current))] as const]) {
        dropdown.addOption(String(value), label);
      }
      dropdown.setValue(String(current)).onChange((chosen) => this.change(key, (typeof current === "number" ? Number(chosen) : chosen) as DriveVaultSyncSettings[K], then));
    });
  }

  private addInterval(row: Setting, key: "cloudWatchIntervalSeconds" | "syncIntervalMinutes" | "backupIntervalMinutes", values: number[], then?: () => void): Setting {
    return this.addChoice(row, key, values.map((value) => [value, everyInterval(key, value)]), then);
  }

  /** The button rests while its action runs; what goes wrong is explained, and the page shows the new state. */
  private addAction(row: Setting, label: string, run: (button: ButtonComponent) => unknown, style?: ButtonStyle): Setting {
    return row.addButton((button) => {
      if (style === "main") button.setCta();
      if (style === "danger") destructive(button);
      button.setButtonText(label).onClick(async () => {
        button.setDisabled(true);
        try {
          await run(button);
        } catch (error) {
          new Notice(explainError(error));
        } finally {
          button.setDisabled(false).setButtonText(label);
        }
      });
    });
  }

  // -------------------------------------------------------------------------
  // Status card
  // -------------------------------------------------------------------------

  private renderStatusCard() {
    const card = this.statusCardEl;
    if (!card) return;
    card.empty();
    const connected = this.plugin.getStoredAuth() !== undefined;
    const status = this.plugin.pluginData.syncStatus;
    const progress = this.plugin.syncEngine?.getProgress();
    const failures = this.plugin.getSyncFailures().length;
    const syncing = progress?.active === true;
    const firstSyncDone = this.plugin.isInitialSyncCompleted();
    const state = overallState({ connected, syncing, firstSyncDone, status, failures });
    const waiting = waitingDecisions(status);
    const lastSyncedAt = status?.lastSummary?.finishedAt;

    card.className = `dvs-status-card is-${state}`;
    const icon = card.createDiv("dvs-status-icon");
    setIcon(icon, statusIcon(state));
    if (syncing) icon.addClass("dvs-spin");

    const body = card.createDiv("dvs-status-body");
    let title: string;
    let subtitle: string;
    if (!connected) {
      title = t("notConnected");
      subtitle = t("pressStartTheSetupBelowTo");
    } else if (syncing && progress) {
      title = `${progress.operation}… ${progressPercent(progress)}%`;
      subtitle = progress.stageDetail;
    } else if (state === "first-sync") {
      title = t("connectedChooseHowToStart");
      subtitle = this.plugin.accountLabel ?? t("pickTheFirstSyncDirectionBelow");
    } else if (state === "offline") {
      title = t("noInternet");
      subtitle = t(this.plugin.syncsByItself() ? "notesAreSafeSyncsByItself" : "notesAreSafePressTryNow");
    } else if (state === "error") {
      title = t("theLastSyncFailed2");
      subtitle = status?.lastError ?? t("openTheSyncLogForDetails");
    } else if (state === "decisions") {
      title = t("decisionsWaiting", { count: waiting });
      subtitle = t("decisionsWaitingWhy", { count: waiting });
    } else {
      title = state === "failed" ? t("filesNotSynced", { failures }) : t(state === "synced" ? "everythingIsSynced" : "notSyncedYetTitle");
      subtitle = [
        this.plugin.accountLabel,
        status?.lastFinishedAt ? t("lastSync", { time: relativeTime(status.lastFinishedAt) }) : undefined
      ].filter(Boolean).join(" · ");
    }
    body.createDiv({ cls: "dvs-status-title", text: title });
    body.createDiv({ cls: "dvs-status-subtitle", text: subtitle });
    if (syncing && progress) {
      const bar = body.createDiv("dvs-progress-bar dvs-progress-bar-small");
      bar.createDiv("dvs-progress-bar-fill").setCssProps({ "--dvs-progress": `${progressPercent(progress)}%` });
    } else if (state === "offline" || state === "error") {
      if (lastSyncedAt) body.createDiv({ cls: "dvs-status-summary", text: t("lastGoodSync", { time: relativeTime(lastSyncedAt) }) });
    } else if (connected && status?.lastSummary && firstSyncDone) {
      const summary = status.lastSummary;
      const parts = [
        summary.uploads ? COUNT_LABELS.uploaded(summary.uploads) : "",
        summary.downloads ? COUNT_LABELS.downloaded(summary.downloads) : "",
        summary.localDeletes + summary.remoteDeletes ? COUNT_LABELS.deleted(summary.localDeletes + summary.remoteDeletes) : "",
        summary.conflicts ? COUNT_LABELS.conflicts(summary.conflicts) : "",
        summary.errors ? COUNT_LABELS.failed(summary.errors) : ""
      ].filter(Boolean);
      if (parts.length > 0) body.createDiv({ cls: "dvs-status-summary", text: t("lastRun", { list: parts.join(", ") }) });
    }

    const actions = card.createDiv("dvs-status-actions");
    if (connected && firstSyncDone) {
      const action = (text: string, run: () => void, main = false) => actions.createEl("button", { text, cls: main ? "mod-cta" : "" }).addEventListener("click", run);
      const sync = () => void this.plugin.syncNow(true);
      if (state === "failed") {
        action(t("failedFiles", { failures }), () => this.plugin.openSyncFailuresModal(), true);
        action(t("syncNow"), sync);
      } else {
        if (syncing) action(t("showProgress"), () => this.plugin.openProgressModal(), true);
        else action(t(state === "offline" ? "tryNow" : state === "decisions" ? "resolve" : "syncNow"), sync, true);
        if (failures > 0) action(t("failedFiles", { failures }), () => this.plugin.openSyncFailuresModal());
      }
      if (!syncing && this.plugin.syncEngine?.getProgress().startedAt) action(t("progress"), () => this.plugin.openProgressModal());
      action(t("syncLog"), () => this.plugin.openSyncLogModal());
    }
  }

  // -------------------------------------------------------------------------
  // First-time setup
  // -------------------------------------------------------------------------

  private renderSetup(containerEl: HTMLElement) {
    this.addAction(row(containerEl, t("setUpThePlugin"), t("theWizardLeadsYouThroughIt")), t("startTheSetup"), () => this.plugin.openSetupWizard(), "main");

    const manual = section(containerEl, t("setUpByHand"));
    let link = "";
    const signIn = row(manual, t("signInWithALinkFrom"), t("pasteTheLinkOrTheText")).addTextArea((area) => {
      area.inputEl.rows = 3;
      area.setPlaceholder("obsidian://drive-vault-sync?payload=…").onChange((value) => { link = value; });
    });
    this.addAction(signIn, t("signIn"), async () => {
      if (!link.trim()) return new Notice(t("pasteTheSignInLinkFirst"));
      await this.plugin.handleAuthImport(link);
      this.display();
    }, "main");

    if (canUseBrowserFlow()) {
      heading(manual, t("keyOfTheTypeDesktopApp"));
      this.renderDesktopKey(manual);
      this.addToggle(row(manual, t("allowAccessToTheWholeGoogle"), t("leaveThisOffUnlessOtherApps")), "fullDriveAccess");
    }
    heading(manual, t("keyOfTheTypeTvsAnd"));
    list(manual, DEVICE_CLIENT_STEPS);
    this.addText(row(manual, "Client ID", t("clientIdExample")), "clientId", { placeholder: "Client ID" });
    this.addText(row(manual, "Client secret", t("storedOnlyOnThisDeviceIn")), "clientSecret", { placeholder: "Client secret", secret: true });
    this.addAction(row(manual, t("signInWithGoogle"), t("usesTheDesktopAppKeyWhen")), t("connect"), () => this.connect(), "main");
  }

  private renderDesktopKey(containerEl: HTMLElement) {
    this.addText(row(containerEl, "Client ID"), "desktopClientId", { placeholder: "1234567890-abc….apps.googleusercontent.com" });
    this.addText(row(containerEl, "Client secret"), "desktopClientSecret", { placeholder: "Client secret", secret: true });
  }

  /** `fullAccess` needs the "Desktop app" key; without it either key will do. */
  private async connect(fullAccess?: true) {
    const { clientId, clientSecret } = this.plugin.settings;
    if (!this.plugin.canConnectInBrowser() && (fullAccess || !clientId || !clientSecret)) {
      new Notice(t("enterTheClientIdAndClient"));
      return;
    }
    await this.plugin.connectGoogleDrive(fullAccess);
    this.display();
  }

  private renderFirstSync(containerEl: HTMLElement) {
    const start = async (direction: InitialSyncDirection) => {
      await this.plugin.runInitialSync(direction);
      this.display();
    };
    heading(containerEl, t("startSyncing"));
    containerEl.createEl("p", { cls: "dvs-intro", text: t("nothingIsChangedYetYouSee") });
    this.addAction(row(containerEl, t("downloadFromGoogleDrive"), t("theVaultAlreadySyncsOnAnother")), t("download"), () => start("cloud-to-local"), "main");
    this.addAction(row(containerEl, t("uploadThisVault"), t("thisIsYourFirstDeviceAnd")), t("upload"), () => start("local-to-cloud"));
  }

  // -------------------------------------------------------------------------
  // What most people need
  // -------------------------------------------------------------------------

  private renderSync(containerEl: HTMLElement) {
    const retime = () => this.plugin.configureTimers();
    heading(containerEl, t("sync"));
    this.addToggle(row(containerEl, t("syncWhenIEditNotes"), t("changesAreSentAFewSeconds")), "autoSyncEnabled");
    this.addToggle(row(containerEl, t("syncWhenObsidianStarts")), "syncOnStartup");
    const watch = row(containerEl, t("watchForChangesFromOtherDevices"), t("checksATinyMarkerOnGoogle"));
    this.addToggle(watch, "cloudWatchEnabled", retime);
    this.addInterval(watch, "cloudWatchIntervalSeconds", [15, 30, 60, 120, 300], retime);
    this.addChoice(row(containerEl, t("whenANoteChangedOnTwo"), t("markdownEditsInDifferentPartsOf")), "conflictPolicy", [
      ["keep-both", t("askMeKeepBothIfUnsure")],
      ["prefer-local", t("keepThisDevicesVersion")],
      ["prefer-remote", t("keepTheCloudVersion")]
    ]);
  }

  private renderBackups(containerEl: HTMLElement) {
    heading(containerEl, t("backups"));
    this.addToggle(row(containerEl, t("backUpBeforeOverwritingOrDeleting"), t("keepsThePreviousVersionOfEvery")), "backupEnabled", () => this.display());
    this.addAction(row(containerEl, t("fullBackupNow"), t("uploadsACompleteNamedCopyOf")), t("createBackup"), async (button) => {
      const label = await requestManualBackupName(this.app);
      if (!label) return;
      button.setButtonText(t("creating"));
      this.plugin.openProgressModal();
      await this.plugin.createManualBackup(label);
      this.display();
    });
    const browser = section(containerEl, t("browseAndRestoreBackups"));
    const listEl = browser.createDiv();
    // Asked from Google Drive only when somebody wants to see them.
    browser.addEventListener("toggle", () => {
      if (browser.open && !listEl.hasChildNodes()) void this.renderBackupLists(listEl);
    });
  }

  private async renderBackupLists(listsEl: HTMLElement) {
    listsEl.setText(t("loading"));
    try {
      const { manual, automatic } = await this.plugin.listBackups();
      listsEl.empty();
      for (const [title, backups] of [[t("manualBackups"), manual], [t("automaticBackups"), automatic]] as const) {
        listsEl.createEl("h4", { cls: "dvs-subheading", text: title });
        const listEl = listsEl.createDiv("dvs-backup-list");
        if (backups.length === 0) listEl.createDiv({ cls: "dvs-muted", text: t("noneYet") });
        for (const backup of backups) this.renderBackup(listEl, backup, () => this.renderBackupLists(listsEl));
      }
    } catch (error) {
      listsEl.setText(explainError(error));
    }
  }

  private renderBackup(listEl: HTMLElement, backup: BackupMeta, reload: () => Promise<void>) {
    const { label, deviceName, changedCount, deletedCount, kind } = backup;
    const date = new Date(backup.createdAt).toLocaleString();
    const files = kind === "manual" ? t("files", { changedCount }) : t("changedDeleted", { changedCount, deletedCount });
    const entry = row(listEl, label || date, [label ? date : "", deviceName, files].filter(Boolean).join(" · "));
    this.addAction(entry, t("open"), async (button) => {
      button.setButtonText(t("loading"));
      const { drive } = this.plugin;
      const content = await drive.loadBackupData(backup.fileId);
      button.setButtonText(t("open"));
      const choice = await showBackupRestoreModal(this.app, backup, content, (fileId) => drive.downloadFile(fileId));
      if (!choice) return;
      this.plugin.openProgressModal();
      if (choice.type === "file") await this.plugin.restoreFileFromBackup(backup, choice.path);
      else await this.plugin.restoreFromBackup(backup);
    });
    entry.addExtraButton((button) => button.setIcon("trash-2").setTooltip(t("deleteThisBackup")).onClick(async () => {
      const message = t("deleteBackupMessage", { name: label || deviceName, date, files });
      if (!(await confirmDangerAction(this.app, t("deleteBackupQuestion"), message, t("deleteBackup")))) return;
      try {
        await this.plugin.deleteBackup(backup);
        await reload();
      } catch (error) {
        new Notice(explainError(error));
      }
    }));
  }

  private renderDevice(containerEl: HTMLElement) {
    heading(containerEl, t("thisDevice"));
    this.addText(row(containerEl, t("deviceName"), t("shownToYourOtherDevicesIn")), "deviceName", { placeholder: t("myLaptop") });
    const account = row(containerEl, t("googleAccount"), this.plugin.accountLabel ?? t("connected"));
    this.addAction(account, t("signInOnAnotherDevice"), () => this.plugin.showAuthExportModal());
    this.addAction(account, t("disconnect"), async () => {
      await this.plugin.disconnectGoogleDrive();
      this.display();
    }, "danger");
  }

  // -------------------------------------------------------------------------
  // Advanced
  // -------------------------------------------------------------------------

  private renderAdvanced(containerEl: HTMLElement, connected: boolean) {
    const { plugin } = this;
    const details = section(containerEl, t("advanced"));
    // Changing a setting redraws the page; the section the user works in must not close.
    details.open = this.advancedOpen;
    details.addEventListener("toggle", () => { this.advancedOpen = details.open; });

    if (connected) {
      this.renderSyncDetails(details);
      if (plugin.settings.backupEnabled) this.renderBackupDetails(details);
      this.renderFullAccess(details);
      this.renderExternalImport(details);
      heading(details, t("other"));
      const clientId = plugin.getStoredAuth()?.client_id ?? plugin.settings.clientId;
      if (clientId) row(details, t("googleKey"), t("clientIdToUseADifferent", { part: clientId.slice(0, 16) }));
    }
    this.addText(row(details, t("googleDriveFolder"), t("nameOfTheFolderInYour")), "remoteFolderName", { fallback: DEFAULT_SETTINGS.remoteFolderName });
    row(details, t("excludedPaths"), t("oneFileOrFolderPerLine")).addTextArea((area) => {
      area.inputEl.rows = 7;
      area.inputEl.addClass("dvs-textarea");
      area.setValue(plugin.settings.ignoredPaths).onChange((value) => this.change("ignoredPaths", value));
    });
    this.addSlider(row(details, t("deletionSafetyLimit"), t("ifASyncWouldDeleteMore")), "maxDeletionPercent", [0, 100, 5]);
    this.addSlider(row(details, t("parallelTransfers"), t("moreIsFasterOnGoodConnections")), "requestConcurrency", [1, 8, 1],
      () => plugin.queue.setConcurrency(plugin.settings.requestConcurrency));
    this.addToggle(row(details, t("debugLogging"), t("writesExtraDetailsToTheDeveloper")), "debugMode");
    if (connected) this.addAction(row(details, t("cleanUpGoogleDrive"), t("findLeftoverDuplicateFilesInThe")), t("scan"), () => plugin.cleanRemoteDuplicates());

    const test = row(details, t("connectionTest"), t("checksThatThisDeviceCanReach"));
    const resultEl = details.createDiv("dvs-diagnostics dvs-hidden");
    this.addAction(test, t("runTest"), async (button) => {
      button.setButtonText(t("testing"));
      resultEl.removeClass("dvs-hidden");
      resultEl.setText(t("testing"));
      const checks = await checkConnection(plugin.settings.clientId, plugin.settings.clientSecret);
      resultEl.empty();
      for (const check of checks) renderCheck(resultEl, check);
      const failures = checks.filter(({ reachable }) => !reachable).length;
      new Notice(failures === 0 ? t("googleIsReachableFromThisDevice") : t("googleUnreachableFromThisDevice", { failures }));
    });
  }

  private renderSyncDetails(containerEl: HTMLElement) {
    const retime = () => this.plugin.configureTimers();
    heading(containerEl, t("sync"));
    this.addSlider(row(containerEl, t("waitAfterAnEdit"), t("secondsOfQuietBeforeAnAutomatic")), "syncDebounceSeconds", [1, 60, 1]);
    const fullCheck = row(containerEl, t("fullCheckAsASafetyNet"), t("runsACompleteSyncPeriodicallyEven"));
    this.addToggle(fullCheck, "fullSyncFallbackEnabled", retime);
    this.addInterval(fullCheck, "syncIntervalMinutes", [15, 30, 60, 120, 240], retime);
  }

  private renderBackupDetails(containerEl: HTMLElement) {
    heading(containerEl, t("backups"));
    this.addChoice(row(containerEl, t("howOften"), t("onlyWhenNeededBacksUpRisky")), "backupMode", [
      ["safety-only", t("onlyWhenNeeded")],
      ["timed", t("regularly")],
      ["every-sync", t("everySync")]
    ], () => this.display());
    if (this.plugin.settings.backupMode === "timed") {
      this.addInterval(row(containerEl, t("regularBackupInterval")), "backupIntervalMinutes", [15, 30, 60, 180, 720, 1440]);
    }
    this.addSlider(row(containerEl, t("automaticBackupsToKeep"), t("olderAutomaticBackupsAreDeletedManual")), "maxBackups", [1, 50, 1]);
  }

  /** Full Drive access (browser sign-in), needed to see files that other apps add. */
  private renderFullAccess(containerEl: HTMLElement) {
    const on = this.plugin.hasFullDriveAccess();
    row(containerEl, t("filesAddedByOtherApps"), on ? t("onNotesThatOtherAppsPut") : t("offThisSignInOnlySees"));
    if (!canUseBrowserFlow()) {
      if (!on) containerEl.createEl("p", { cls: "dvs-muted", text: t("onAPhoneTurnThisOn") });
      return;
    }
    const guide = section(containerEl, on ? t("yourGoogleKey") : t("turnOn"), "dvs-guide");
    if (!on) list(guide, FULL_ACCESS_STEPS, "");
    this.renderDesktopKey(guide);
    const label = on ? t("signInAgain") : t("signInWithFullAccess");
    this.addAction(row(guide, label, t("opensGoogleInYourBrowserYour")), label, () => this.connect(true), "main");
  }

  private renderExternalImport(containerEl: HTMLElement) {
    const imports = row(containerEl, t("importFilesAddedByOtherApps"), t("onNewAndChangedFilesThat"));
    this.addChoice(imports, "externalImportMode", [["off", t("off")], ["on", t("on")]], () => { this.plugin.externalImportHeld = false; });
    this.addAction(imports, t("preview"), () => this.plugin.previewExternalImport());
    this.addToggle(row(containerEl, t("tidyUpImportedOriginals"), t("afterAFileAddedByAnother")), "externalTrashOriginals");
    this.addToggle(row(containerEl, t("keepOnlyTheNewestCopyOf"), t("whenGoogleDriveHoldsSeveralFiles")), "externalDedupe");
    this.addNumber(row(containerEl, t("checkTheWholeFolderEveryHours"), t("listsEveryFileInTheVault")), "externalFullScanHours", 1);
    this.addNumber(row(containerEl, t("syncRecentFilesFirstDays"), t("filesChangedInThisManyDays")), "recentFirstDays", 0);
    this.addNumber(row(containerEl, t("largestFileToImportMb"), t("biggerFilesAreSkippedSoPhones")), "externalMaxFileSizeMB", 1);
  }

  // -------------------------------------------------------------------------
  // Danger zone
  // -------------------------------------------------------------------------

  private renderDangerZone(containerEl: HTMLElement) {
    const details = section(containerEl, t("dangerZone"), "dvs-section-details dvs-danger");
    details.createEl("p", { cls: "dvs-muted", text: t("useTheseOnlyToRecoverFrom") });
    const replace = (name: string, description: string, label: string, run: () => Promise<void>) => this.addAction(row(details, name, description), label, async () => {
      await run();
      this.display();
    }, "danger");
    replace(t("replaceTheCloudCopyWithThis2"), t("uploadsThisVaultAsTheOnly"), t("replaceCloud"), () => this.plugin.confirmAndResetCloudFromLocal());
    replace(t("replaceThisVaultWithTheCloud2"), t("downloadsEverythingFromGoogleDriveAnd"), t("replaceThisVault"), () => this.plugin.confirmAndResetLocalFromCloud());
    this.addAction(row(details, t("forgetTheSyncStateOfThis"), t("keepsAllFilesTheNextSync")), t("reset"), () => this.plugin.resetLocalSyncIndex());
  }
}

function row(containerEl: HTMLElement, name: string, description = ""): Setting {
  const setting = new Setting(containerEl).setName(name);
  return description ? setting.setDesc(description) : setting;
}

function heading(containerEl: HTMLElement, text: string) {
  row(containerEl, text).setHeading();
}

function section(containerEl: HTMLElement, title: string, cls = "dvs-section-details"): HTMLDetailsElement {
  const details = containerEl.createEl("details", { cls });
  details.createEl("summary", { text: title });
  return details;
}

function list(containerEl: HTMLElement, steps: string[], cls = "dvs-steps") {
  const listEl = containerEl.createEl("ol", { cls });
  for (const text of steps) listEl.createEl("li", { text });
}

function renderCheck(containerEl: HTMLElement, { name, reachable, status, durationMs, note, objection, error }: ConnectionCheck) {
  const item = containerEl.createDiv("dvs-diagnostic-item");
  const head = item.createDiv("dvs-diagnostic-head");
  setIcon(head.createSpan(reachable ? "dvs-success-text" : "dvs-error-text"), reachable ? "check-circle" : "x-circle");
  head.createSpan({ text: reachable ? t("reachableHttpMs", { name, status, durationMs }) : t("noConnection", { name }) });
  if (note) item.createDiv({ cls: "dvs-muted", text: note });
  if (error) item.createDiv({ cls: "dvs-error-text", text: error });
  if (objection) item.createDiv({ cls: "dvs-muted", text: t("googleSaid", { responseDescription: objection }) });
}

/** "every 30 seconds", "every 2 hours": in the largest unit that fits. */
function everyInterval(key: keyof DriveVaultSyncSettings, count: number): string {
  if (key === "cloudWatchIntervalSeconds") return count >= 60 && count % 60 === 0 ? everyMinutes(count / 60) : everySeconds(count);
  return count >= 60 && count % 60 === 0 ? everyHours(count / 60) : everyMinutes(count);
}

/** Newer Obsidian versions always show the value of a slider; older ones only when asked. */
function showValue(slider: SliderComponent): SliderComponent {
  (slider as unknown as { setDynamicTooltip?: () => void }).setDynamicTooltip?.();
  return slider;
}

/** Obsidian draws the name of a setting next to its field, but does not connect them for screen readers. */
function nameFields(containerEl: HTMLElement) {
  containerEl.querySelectorAll<HTMLElement>(".setting-item").forEach((item) => {
    const name = item.querySelector<HTMLElement>(".setting-item-name");
    if (name) item.querySelectorAll<HTMLElement>("input, select, textarea").forEach((field) => labelledBy(field, name));
  });
}

function everySeconds(count: number): string {
  return t("everyS", { count });
}

function everyMinutes(count: number): string {
  return t("everyMin", { count });
}

function everyHours(count: number): string {
  return t("everyH", { count });
}
