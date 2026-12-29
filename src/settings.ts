import { App, Notice, PluginSettingTab, Setting, SliderComponent, setIcon } from "obsidian";
import { canUseBrowserFlow, runGoogleNetworkDiagnostics } from "./auth";
import { explainError } from "./errors";
import type DriveVaultSyncPlugin from "./main";
import { COUNT_LABELS, confirmDangerAction, destructive, labelledBy, relativeTime, requestManualBackupName, showBackupRestoreModal } from "./modals";
import { progressPercent } from "./progress";
import { overallState, statusIcon, waitingDecisions } from "./status";
import { BackupMeta, DEFAULT_SETTINGS, ExternalImportMode } from "./types";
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

export class DriveVaultSyncSettingTab extends PluginSettingTab {
  private statusCardEl?: HTMLElement;
  private advancedOpen = false;

  constructor(app: App, private plugin: DriveVaultSyncPlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    const { scrollTop } = containerEl;
    containerEl.empty();
    containerEl.addClass("dvs-settings");
    this.plugin.onConnectionChange = () => this.display();
    this.plugin.onStatusChange = () => this.renderStatusCard();

    const connected = this.plugin.getStoredAuth() !== undefined;
    this.statusCardEl = containerEl.createDiv("dvs-status-card");
    this.renderStatusCard();

    if (!connected) {
      this.renderSetup(containerEl);
    } else if (!this.plugin.isInitialSyncCompleted()) {
      this.renderFirstSync(containerEl);
    }

    if (connected) {
      this.renderSyncSection(containerEl);
      this.renderBackupSection(containerEl);
      this.renderDeviceSection(containerEl);
    }
    this.renderAdvancedSection(containerEl, connected);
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
    new Setting(containerEl)
      .setName(t("setUpThePlugin"))
      .setDesc(t("theWizardLeadsYouThroughIt"))
      .addButton((button) => button.setButtonText(t("startTheSetup")).setCta().onClick(() => this.plugin.openSetupWizard()));

    const manual = containerEl.createEl("details", { cls: "dvs-section-details" });
    manual.createEl("summary", { text: t("setUpByHand") });
    this.renderSignInLink(manual);
    if (canUseBrowserFlow()) {
      new Setting(manual).setName(t("keyOfTheTypeDesktopApp")).setHeading();
      this.renderDesktopClientFields(manual);
      new Setting(manual)
        .setName(t("allowAccessToTheWholeGoogle"))
        .setDesc(t("leaveThisOffUnlessOtherApps"))
        .addToggle((toggle) => toggle.setValue(this.plugin.settings.fullDriveAccess).onChange(async (value) => {
          this.plugin.settings.fullDriveAccess = value;
          await this.plugin.saveSettings();
        }));
    }
    new Setting(manual).setName(t("keyOfTheTypeTvsAnd")).setHeading();
    const steps = manual.createEl("ol", { cls: "dvs-steps" });
    for (const step of DEVICE_CLIENT_STEPS) steps.createEl("li", { text: step });
    new Setting(manual)
      .setName("Client ID")
      .setDesc(t("clientIdExample"))
      .addText((text) => text
        .setPlaceholder("Client ID")
        .setValue(this.plugin.settings.clientId)
        .onChange(async (value) => {
          this.plugin.settings.clientId = value.trim();
          await this.plugin.saveSettings();
        }));
    new Setting(manual)
      .setName("Client secret")
      .setDesc(t("storedOnlyOnThisDeviceIn"))
      .addText((text) => {
        text.inputEl.type = "password";
        text.setPlaceholder("Client secret")
          .setValue(this.plugin.settings.clientSecret)
          .onChange(async (value) => {
            this.plugin.settings.clientSecret = value.trim();
            await this.plugin.saveSettings();
          });
      });
    new Setting(manual)
      .setName(t("signInWithGoogle"))
      .setDesc(t("usesTheDesktopAppKeyWhen"))
      .addButton((button) => button.setButtonText(t("connect")).setCta().onClick(async () => {
        if (!this.plugin.canConnectInBrowser() && (!this.plugin.settings.clientId || !this.plugin.settings.clientSecret)) {
          new Notice(t("enterTheClientIdAndClient"));
          return;
        }
        try {
          await this.plugin.connectGoogleDrive();
          this.display();
        } catch (error) {
          new Notice(explainError(error));
        }
      }));
  }

  private renderSignInLink(containerEl: HTMLElement) {
    let signInLink = "";
    new Setting(containerEl)
      .setName(t("signInWithALinkFrom"))
      .setDesc(t("pasteTheLinkOrTheText"))
      .addTextArea((area) => {
        area.setPlaceholder("obsidian://drive-vault-sync?payload=…").onChange((value) => { signInLink = value; });
        area.inputEl.rows = 3;
      })
      .addButton((button) => button.setButtonText(t("signIn")).setCta().onClick(async () => {
        if (!signInLink.trim()) {
          new Notice(t("pasteTheSignInLinkFirst"));
          return;
        }
        await this.plugin.handleAuthImport(signInLink);
        this.display();
      }));
  }

  private renderDesktopClientFields(containerEl: HTMLElement) {
    const settings = this.plugin.settings;
    new Setting(containerEl)
      .setName("Client ID")
      .addText((text) => text
        .setPlaceholder("1234567890-abc….apps.googleusercontent.com")
        .setValue(settings.desktopClientId)
        .onChange(async (value) => {
          settings.desktopClientId = value.trim();
          await this.plugin.saveSettings();
        }));
    new Setting(containerEl)
      .setName("Client secret")
      .addText((text) => {
        text.inputEl.type = "password";
        text.setPlaceholder("Client secret")
          .setValue(settings.desktopClientSecret)
          .onChange(async (value) => {
            settings.desktopClientSecret = value.trim();
            await this.plugin.saveSettings();
          });
      });
  }

  private renderFirstSync(containerEl: HTMLElement) {
    new Setting(containerEl).setName(t("startSyncing")).setHeading();
    containerEl.createEl("p", { cls: "dvs-intro", text: t("nothingIsChangedYetYouSee") });
    new Setting(containerEl)
      .setName(t("downloadFromGoogleDrive"))
      .setDesc(t("theVaultAlreadySyncsOnAnother"))
      .addButton((button) => button.setButtonText(t("download")).setCta().onClick(() => void this.runFirstSync("cloud-to-local")));
    new Setting(containerEl)
      .setName(t("uploadThisVault"))
      .setDesc(t("thisIsYourFirstDeviceAnd"))
      .addButton((button) => button.setButtonText(t("upload")).onClick(() => void this.runFirstSync("local-to-cloud")));
  }

  private async runFirstSync(direction: "cloud-to-local" | "local-to-cloud") {
    try {
      await this.plugin.runInitialSync(direction);
      this.display();
    } catch (error) {
      new Notice(explainError(error));
    }
  }

  // -------------------------------------------------------------------------
  // Sync behaviour
  // -------------------------------------------------------------------------

  private renderSyncSection(containerEl: HTMLElement) {
    const settings = this.plugin.settings;
    new Setting(containerEl).setName(t("sync")).setHeading();

    new Setting(containerEl)
      .setName(t("syncWhenIEditNotes"))
      .setDesc(t("changesAreSentAFewSeconds"))
      .addToggle((toggle) => toggle.setValue(settings.autoSyncEnabled).onChange(async (value) => {
        settings.autoSyncEnabled = value;
        await this.plugin.saveSettings();
        this.plugin.configureTimers();
      }));
    new Setting(containerEl)
      .setName(t("syncWhenObsidianStarts"))
      .addToggle((toggle) => toggle.setValue(settings.syncOnStartup).onChange(async (value) => {
        settings.syncOnStartup = value;
        await this.plugin.saveSettings();
      }));
    new Setting(containerEl)
      .setName(t("watchForChangesFromOtherDevices"))
      .setDesc(t("checksATinyMarkerOnGoogle"))
      .addToggle((toggle) => toggle.setValue(settings.cloudWatchEnabled).onChange(async (value) => {
        settings.cloudWatchEnabled = value;
        await this.plugin.saveSettings();
        this.plugin.configureTimers();
      }))
      .addDropdown((dropdown) => {
        for (const seconds of [15, 30, 60, 120, 300]) dropdown.addOption(String(seconds), seconds < 60 ? everySeconds(seconds) : everyMinutes(seconds / 60));
        if (!dropdown.selectEl.querySelector(`option[value="${settings.cloudWatchIntervalSeconds}"]`)) {
          dropdown.addOption(String(settings.cloudWatchIntervalSeconds), everySeconds(settings.cloudWatchIntervalSeconds));
        }
        dropdown.setValue(String(settings.cloudWatchIntervalSeconds)).onChange(async (value) => {
          settings.cloudWatchIntervalSeconds = Math.max(10, Number(value) || DEFAULT_SETTINGS.cloudWatchIntervalSeconds);
          await this.plugin.saveSettings();
          this.plugin.configureTimers();
        });
      });
    new Setting(containerEl)
      .setName(t("whenANoteChangedOnTwo"))
      .setDesc(t("markdownEditsInDifferentPartsOf"))
      .addDropdown((dropdown) => dropdown
        .addOption("keep-both", t("askMeKeepBothIfUnsure"))
        .addOption("prefer-local", t("keepThisDevicesVersion"))
        .addOption("prefer-remote", t("keepTheCloudVersion"))
        .setValue(settings.conflictPolicy)
        .onChange(async (value) => {
          settings.conflictPolicy = value as typeof settings.conflictPolicy;
          await this.plugin.saveSettings();
        }));
  }

  // -------------------------------------------------------------------------
  // Backups
  // -------------------------------------------------------------------------

  private renderBackupSection(containerEl: HTMLElement) {
    const settings = this.plugin.settings;
    new Setting(containerEl).setName(t("backups")).setHeading();
    new Setting(containerEl)
      .setName(t("backUpBeforeOverwritingOrDeleting"))
      .setDesc(t("keepsThePreviousVersionOfEvery"))
      .addToggle((toggle) => toggle.setValue(settings.backupEnabled).onChange(async (value) => {
        settings.backupEnabled = value;
        await this.plugin.saveSettings();
        this.display();
      }));
    new Setting(containerEl)
      .setName(t("fullBackupNow"))
      .setDesc(t("uploadsACompleteNamedCopyOf"))
      .addButton((button) => button.setButtonText(t("createBackup")).onClick(async () => {
        const label = await requestManualBackupName(this.app);
        if (!label) return;
        button.setDisabled(true).setButtonText(t("creating"));
        this.plugin.openProgressModal();
        try {
          await this.plugin.createManualBackup(label);
          this.display();
        } catch (error) {
          new Notice(explainError(error));
          button.setDisabled(false).setButtonText(t("createBackup"));
        }
      }));

    const browser = containerEl.createEl("details", { cls: "dvs-section-details" });
    browser.createEl("summary", { text: t("browseAndRestoreBackups") });
    const manualEl = browser.createDiv();
    const autoEl = browser.createDiv();
    let loaded = false;
    browser.addEventListener("toggle", () => {
      if (!browser.open || loaded) return;
      loaded = true;
      this.renderBackupList(manualEl, t("manualBackups"), () => this.plugin.getManualBackups(), (backup) => this.plugin.deleteManualBackup(backup));
      this.renderBackupList(autoEl, t("automaticBackups"), () => this.plugin.getBackups(), (backup) => this.plugin.deleteBackup(backup));
    });
  }

  private renderBackupList(
    container: HTMLElement,
    title: string,
    load: () => Promise<BackupMeta[]>,
    remove: (backup: BackupMeta) => Promise<void>
  ) {
    container.createEl("h4", { text: title, cls: "dvs-subheading" });
    const listEl = container.createDiv("dvs-backup-list");
    listEl.setText(t("loading"));
    load().then((backups) => {
      listEl.empty();
      if (backups.length === 0) {
        listEl.createDiv({ cls: "dvs-muted", text: t("noneYet") });
        return;
      }
      for (const backup of backups) {
        const files = backup.kind === "manual" ? t("files", { changedCount: backup.changedCount }) : t("changedDeleted", { changedCount: backup.changedCount, deletedCount: backup.deletedCount });
        new Setting(listEl)
          .setName(backup.label || new Date(backup.createdAt).toLocaleString())
          .setDesc(`${backup.label ? `${new Date(backup.createdAt).toLocaleString()} · ` : ""}${backup.deviceName} · ${files}`)
          .addButton((button) => button.setButtonText(t("open")).onClick(async () => {
            try {
              button.setDisabled(true).setButtonText(t("loading"));
              const data = await this.plugin.drive.loadBackupData(backup.fileId);
              button.setDisabled(false).setButtonText(t("open"));
              const choice = await showBackupRestoreModal(this.app, backup, data, (fileId) => this.plugin.drive.downloadFile(fileId));
              if (!choice) return;
              this.plugin.openProgressModal();
              if (choice.type === "file") await this.plugin.restoreFileFromBackup(backup, choice.path);
              else await this.plugin.restoreFromBackup(backup);
            } catch (error) {
              button.setDisabled(false).setButtonText(t("open"));
              new Notice(explainError(error));
            }
          }))
          .addExtraButton((button) => button.setIcon("trash-2").setTooltip(t("deleteThisBackup")).onClick(async () => {
            const message = t("deleteBackupMessage", { name: backup.label || backup.deviceName, date: new Date(backup.createdAt).toLocaleString(), files });
            if (!(await confirmDangerAction(this.app, t("deleteBackupQuestion"), message, t("deleteBackup")))) return;
            try {
              await remove(backup);
              container.empty();
              this.renderBackupList(container, title, load, remove);
            } catch (error) {
              new Notice(explainError(error));
            }
          }));
      }
    }).catch((error) => {
      listEl.setText(explainError(error));
    });
  }

  // -------------------------------------------------------------------------
  // This device
  // -------------------------------------------------------------------------

  private renderDeviceSection(containerEl: HTMLElement) {
    new Setting(containerEl).setName(t("thisDevice")).setHeading();
    new Setting(containerEl)
      .setName(t("deviceName"))
      .setDesc(t("shownToYourOtherDevicesIn"))
      .addText((text) => text
        .setPlaceholder(t("myLaptop"))
        .setValue(this.plugin.settings.deviceName)
        .onChange(async (value) => {
          this.plugin.settings.deviceName = value.trim();
          await this.plugin.saveSettings();
        }));
    new Setting(containerEl)
      .setName(t("googleAccount"))
      .setDesc(this.plugin.accountLabel ?? t("connected"))
      .addButton((button) => button.setButtonText(t("signInOnAnotherDevice")).onClick(() => this.plugin.showAuthExportModal()))
      .addButton((button) => destructive(button).setButtonText(t("disconnect")).onClick(async () => {
        await this.plugin.disconnectGoogleDrive();
        this.display();
      }));
  }

  /** Full Drive access (browser sign-in), needed to see files that other apps add. */
  private renderFullAccess(containerEl: HTMLElement) {
    const fullAccess = this.plugin.hasFullDriveAccess();
    new Setting(containerEl)
      .setName(t("filesAddedByOtherApps"))
      .setDesc(fullAccess
        ? t("onNotesThatOtherAppsPut")
        : t("offThisSignInOnlySees"));
    if (!canUseBrowserFlow()) {
      if (!fullAccess) {
        containerEl.createEl("p", { cls: "dvs-muted", text: t("onAPhoneTurnThisOn") });
      }
      return;
    }
    const details = containerEl.createEl("details", { cls: "dvs-guide" });
    details.createEl("summary", { text: fullAccess ? t("yourGoogleKey") : t("turnOn") });
    if (!fullAccess) {
      const steps = details.createEl("ol");
      for (const step of FULL_ACCESS_STEPS) steps.createEl("li", { text: step });
    }
    this.renderDesktopClientFields(details);
    const label = fullAccess ? t("signInAgain") : t("signInWithFullAccess");
    new Setting(details)
      .setName(label)
      .setDesc(t("opensGoogleInYourBrowserYour"))
      .addButton((button) => button.setButtonText(label).setCta().onClick(async () => {
        if (!this.plugin.canConnectInBrowser()) {
          new Notice(t("enterTheClientIdAndClient"));
          return;
        }
        try {
          await this.plugin.connectGoogleDrive(true);
          this.display();
        } catch (error) {
          new Notice(explainError(error));
        }
      }));
  }

  private renderExternalImport(containerEl: HTMLElement) {
    const settings = this.plugin.settings;
    new Setting(containerEl)
      .setName(t("importFilesAddedByOtherApps"))
      .setDesc(t("onNewAndChangedFilesThat"))
      .addDropdown((dropdown) => dropdown
        .addOption("off", t("off"))
        .addOption("on", t("on"))
        .setValue(settings.externalImportMode === "on" ? "on" : "off")
        .onChange(async (value) => {
          settings.externalImportMode = value as ExternalImportMode;
          this.plugin.externalImportHeld = false;
          await this.plugin.saveSettings();
        }))
      .addButton((button) => button.setButtonText(t("preview")).onClick(() => void this.plugin.previewExternalImport()));
    new Setting(containerEl)
      .setName(t("tidyUpImportedOriginals"))
      .setDesc(t("afterAFileAddedByAnother"))
      .addToggle((toggle) => toggle.setValue(settings.externalTrashOriginals !== false).onChange(async (value) => {
        settings.externalTrashOriginals = value;
        await this.plugin.saveSettings();
      }));
    new Setting(containerEl)
      .setName(t("keepOnlyTheNewestCopyOf"))
      .setDesc(t("whenGoogleDriveHoldsSeveralFiles"))
      .addToggle((toggle) => toggle.setValue(settings.externalDedupe !== false).onChange(async (value) => {
        settings.externalDedupe = value;
        await this.plugin.saveSettings();
      }));
    new Setting(containerEl)
      .setName(t("checkTheWholeFolderEveryHours"))
      .setDesc(t("listsEveryFileInTheVault"))
      .addText((text) => text.setValue(String(settings.externalFullScanHours ?? DEFAULT_SETTINGS.externalFullScanHours)).onChange(async (value) => {
        const hours = Number(value);
        if (!Number.isFinite(hours) || hours < 1) return;
        settings.externalFullScanHours = hours;
        await this.plugin.saveSettings();
      }));
    new Setting(containerEl)
      .setName(t("syncRecentFilesFirstDays"))
      .setDesc(t("filesChangedInThisManyDays"))
      .addText((text) => text.setValue(String(settings.recentFirstDays ?? DEFAULT_SETTINGS.recentFirstDays)).onChange(async (value) => {
        const days = Number(value);
        if (!Number.isFinite(days) || days < 0) return;
        settings.recentFirstDays = days;
        await this.plugin.saveSettings();
      }));
    new Setting(containerEl)
      .setName(t("largestFileToImportMb"))
      .setDesc(t("biggerFilesAreSkippedSoPhones"))
      .addText((text) => text.setValue(String(settings.externalMaxFileSizeMB)).onChange(async (value) => {
        const megabytes = Number(value);
        if (!Number.isFinite(megabytes) || megabytes <= 0) return;
        settings.externalMaxFileSizeMB = megabytes;
        await this.plugin.saveSettings();
      }));
  }

  // -------------------------------------------------------------------------
  // Advanced
  // -------------------------------------------------------------------------

  private renderSyncDetails(containerEl: HTMLElement) {
    const settings = this.plugin.settings;
    new Setting(containerEl).setName(t("sync")).setHeading();
    new Setting(containerEl)
      .setName(t("waitAfterAnEdit"))
      .setDesc(t("secondsOfQuietBeforeAnAutomatic"))
      .addSlider((slider) => showValue(slider)
        .setLimits(1, 60, 1)
        .setValue(Math.max(1, settings.syncDebounceSeconds))
        .onChange(async (value) => {
          settings.syncDebounceSeconds = value;
          await this.plugin.saveSettings();
        }));
    new Setting(containerEl)
      .setName(t("fullCheckAsASafetyNet"))
      .setDesc(t("runsACompleteSyncPeriodicallyEven"))
      .addToggle((toggle) => toggle.setValue(settings.fullSyncFallbackEnabled).onChange(async (value) => {
        settings.fullSyncFallbackEnabled = value;
        await this.plugin.saveSettings();
        this.plugin.configureTimers();
      }))
      .addDropdown((dropdown) => {
        for (const minutes of [15, 30, 60, 120, 240]) dropdown.addOption(String(minutes), minutes < 60 ? everyMinutes(minutes) : everyHours(minutes / 60));
        if (!dropdown.selectEl.querySelector(`option[value="${settings.syncIntervalMinutes}"]`)) {
          dropdown.addOption(String(settings.syncIntervalMinutes), everyMinutes(settings.syncIntervalMinutes));
        }
        dropdown.setValue(String(settings.syncIntervalMinutes)).onChange(async (value) => {
          settings.syncIntervalMinutes = Math.max(1, Number(value) || DEFAULT_SETTINGS.syncIntervalMinutes);
          await this.plugin.saveSettings();
          this.plugin.configureTimers();
        });
      });
  }

  private renderBackupDetails(containerEl: HTMLElement) {
    const settings = this.plugin.settings;
    if (!settings.backupEnabled) return;
    new Setting(containerEl).setName(t("backups")).setHeading();
    new Setting(containerEl)
      .setName(t("howOften"))
      .setDesc(t("onlyWhenNeededBacksUpRisky"))
      .addDropdown((dropdown) => dropdown
        .addOption("safety-only", t("onlyWhenNeeded"))
        .addOption("timed", t("regularly"))
        .addOption("every-sync", t("everySync"))
        .setValue(settings.backupMode)
        .onChange(async (value) => {
          settings.backupMode = value as typeof settings.backupMode;
          await this.plugin.saveSettings();
          this.display();
        }));
    if (settings.backupMode === "timed") {
      new Setting(containerEl)
        .setName(t("regularBackupInterval"))
        .addDropdown((dropdown) => {
          for (const minutes of [15, 30, 60, 180, 720, 1440]) dropdown.addOption(String(minutes), minutes < 60 ? everyMinutes(minutes) : everyHours(minutes / 60));
          if (!dropdown.selectEl.querySelector(`option[value="${settings.backupIntervalMinutes}"]`)) {
            dropdown.addOption(String(settings.backupIntervalMinutes), everyMinutes(settings.backupIntervalMinutes));
          }
          dropdown.setValue(String(settings.backupIntervalMinutes)).onChange(async (value) => {
            settings.backupIntervalMinutes = Math.max(1, Number(value) || DEFAULT_SETTINGS.backupIntervalMinutes);
            await this.plugin.saveSettings();
          });
        });
    }
    new Setting(containerEl)
      .setName(t("automaticBackupsToKeep"))
      .setDesc(t("olderAutomaticBackupsAreDeletedManual"))
      .addSlider((slider) => showValue(slider)
        .setLimits(1, 50, 1)
        .setValue(settings.maxBackups)
        .onChange(async (value) => {
          settings.maxBackups = value;
          await this.plugin.saveSettings();
        }));
  }

  private renderAdvancedSection(containerEl: HTMLElement, connected: boolean) {
    const settings = this.plugin.settings;
    const details = containerEl.createEl("details", { cls: "dvs-section-details" });
    details.createEl("summary", { text: t("advanced") });
    // Changing a setting redraws the page; the section the user works in must not close.
    details.open = this.advancedOpen;
    details.addEventListener("toggle", () => { this.advancedOpen = details.open; });

    if (connected) {
      this.renderSyncDetails(details);
      this.renderBackupDetails(details);
      this.renderFullAccess(details);
      this.renderExternalImport(details);
      new Setting(details).setName(t("other")).setHeading();
    }
    const clientId = this.plugin.getStoredAuth()?.client_id ?? settings.clientId;
    if (connected && clientId) {
      new Setting(details)
        .setName(t("googleKey"))
        .setDesc(t("clientIdToUseADifferent", { part: clientId.slice(0, 16) }));
    }
    new Setting(details)
      .setName(t("googleDriveFolder"))
      .setDesc(t("nameOfTheFolderInYour"))
      .addText((text) => text.setValue(settings.remoteFolderName).onChange(async (value) => {
        settings.remoteFolderName = value.trim() || DEFAULT_SETTINGS.remoteFolderName;
        await this.plugin.saveSettings();
      }));
    new Setting(details)
      .setName(t("excludedPaths"))
      .setDesc(t("oneFileOrFolderPerLine"))
      .addTextArea((text) => {
        text.inputEl.rows = 7;
        text.inputEl.addClass("dvs-textarea");
        text.setValue(settings.ignoredPaths).onChange(async (value) => {
          settings.ignoredPaths = value;
          await this.plugin.saveSettings();
        });
      });
    new Setting(details)
      .setName(t("deletionSafetyLimit"))
      .setDesc(t("ifASyncWouldDeleteMore"))
      .addSlider((slider) => showValue(slider)
        .setLimits(0, 100, 5)
        .setValue(settings.maxDeletionPercent)
        .onChange(async (value) => {
          settings.maxDeletionPercent = value;
          await this.plugin.saveSettings();
        }));
    new Setting(details)
      .setName(t("parallelTransfers"))
      .setDesc(t("moreIsFasterOnGoodConnections"))
      .addSlider((slider) => showValue(slider)
        .setLimits(1, 8, 1)
        .setValue(settings.requestConcurrency)
        .onChange(async (value) => {
          settings.requestConcurrency = value;
          this.plugin.queue.setConcurrency(value);
          await this.plugin.saveSettings();
        }));
    new Setting(details)
      .setName(t("debugLogging"))
      .setDesc(t("writesExtraDetailsToTheDeveloper"))
      .addToggle((toggle) => toggle.setValue(settings.debugMode).onChange(async (value) => {
        settings.debugMode = value;
        await this.plugin.saveSettings();
      }));
    if (connected) {
      new Setting(details)
        .setName(t("cleanUpGoogleDrive"))
        .setDesc(t("findLeftoverDuplicateFilesInThe"))
        .addButton((button) => button.setButtonText(t("scan")).onClick(() => void this.plugin.cleanRemoteDuplicates()));
    }

    const diagnostics = new Setting(details)
      .setName(t("connectionTest"))
      .setDesc(t("checksThatThisDeviceCanReach"));
    const resultEl = details.createDiv("dvs-diagnostics dvs-hidden");
    diagnostics.addButton((button) => button.setButtonText(t("runTest")).onClick(async () => {
      button.setDisabled(true).setButtonText(t("testing"));
      resultEl.removeClass("dvs-hidden");
      resultEl.setText(t("testing"));
      try {
        const results = await runGoogleNetworkDiagnostics(settings.clientId, settings.clientSecret);
        resultEl.empty();
        for (const result of results) {
          const item = resultEl.createDiv("dvs-diagnostic-item");
          const ok = result.reachable;
          const head = item.createDiv("dvs-diagnostic-head");
          setIcon(head.createSpan(ok ? "dvs-success-text" : "dvs-error-text"), ok ? "check-circle" : "x-circle");
          head.createSpan({ text: ok ? t("reachableHttpMs", { name: result.name, status: result.status, durationMs: result.durationMs }) : t("noConnection", { name: result.name }) });
          if (result.note) item.createDiv({ cls: "dvs-muted", text: result.note });
          if (!ok && result.error) item.createDiv({ cls: "dvs-error-text", text: result.error });
          if (ok && !result.ok && !result.expectedErrorResponse && result.responseDescription) {
            item.createDiv({ cls: "dvs-muted", text: t("googleSaid", { responseDescription: result.responseDescription }) });
          }
        }
        const failures = results.filter((result) => !result.reachable).length;
        new Notice(failures === 0 ? t("googleIsReachableFromThisDevice") : t("googleUnreachableFromThisDevice", { failures }));
      } catch (error) {
        resultEl.setText(explainError(error));
      } finally {
        button.setDisabled(false).setButtonText(t("runTest"));
      }
    }));
  }

  // -------------------------------------------------------------------------
  // Danger zone
  // -------------------------------------------------------------------------

  private renderDangerZone(containerEl: HTMLElement) {
    const details = containerEl.createEl("details", { cls: "dvs-section-details dvs-danger" });
    details.createEl("summary", { text: t("dangerZone") });
    details.createEl("p", { cls: "dvs-muted", text: t("useTheseOnlyToRecoverFrom") });
    new Setting(details)
      .setName(t("replaceTheCloudCopyWithThis2"))
      .setDesc(t("uploadsThisVaultAsTheOnly"))
      .addButton((button) => destructive(button).setButtonText(t("replaceCloud")).onClick(async () => {
        try {
          await this.plugin.confirmAndResetCloudFromLocal();
          this.display();
        } catch (error) {
          new Notice(explainError(error));
        }
      }));
    new Setting(details)
      .setName(t("replaceThisVaultWithTheCloud2"))
      .setDesc(t("downloadsEverythingFromGoogleDriveAnd"))
      .addButton((button) => destructive(button).setButtonText(t("replaceThisVault")).onClick(async () => {
        try {
          await this.plugin.confirmAndResetLocalFromCloud();
          this.display();
        } catch (error) {
          new Notice(explainError(error));
        }
      }));
    new Setting(details)
      .setName(t("forgetTheSyncStateOfThis"))
      .setDesc(t("keepsAllFilesTheNextSync"))
      .addButton((button) => button.setButtonText(t("reset")).onClick(() => void this.plugin.resetLocalSyncIndex()));
  }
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
