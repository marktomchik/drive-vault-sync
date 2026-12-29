import { App, Modal, Notice, Platform, Setting, TFile, setIcon } from "obsidian";
import { BrowserFlowSession, DeviceFlowSession } from "./auth";
import { EncryptedPayload, MIN_TRANSFER_PASSWORD, buildTransferUrl, decryptAuth, encryptAuth, generateQRCodeDataUrl } from "./authTransfer";
import { explainError } from "./errors";
import { EXTERNAL_DEVICE_NAME, EXTERNAL_IMPORT_LIMIT, ExternalPlan, ExternalSkipReason, countSkipReasons } from "./externalImport";
import {
  STAGE_LABELS,
  activeVerb,
  doneVerb,
  estimateRemainingMs,
  formatDuration,
  isIndeterminate,
  kindIcon,
  progressPercent
} from "./progress";
import {
  BackupData,
  BackupMeta,
  InitialSyncDirection,
  ManualConflictChoice,
  ManualConflictDetails,
  PlannedDeletion,
  RemoteCleanupCandidate,
  RemoteDeleteConflictChoice,
  StoredAuth,
  SyncFailureEntry,
  SyncProgressItem,
  SyncProgressState
} from "./types";
import { t } from "./strings";

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

let openDecisionModals = 0;

/** True while a dialog that waits for the user's decision (conflict, deletion review...) is open. */
export function isDecisionModalOpen(): boolean {
  return openDecisionModals > 0;
}

/**
 * Opens a modal that resolves a promise exactly once — when a button is pressed or the modal is
 * dismissed (resolving with `dismissValue`).
 */
function decisionModal<T>(
  app: App,
  dismissValue: T,
  build: (modal: Modal, finish: (value: T) => void) => void
): Promise<T> {
  return new Promise((resolve) => {
    const modal = new Modal(app);
    let settled = false;
    openDecisionModals += 1;
    const finish = (value: T, close = true) => {
      if (settled) return;
      settled = true;
      openDecisionModals = Math.max(0, openDecisionModals - 1);
      resolve(value);
      if (close) modal.close();
    };
    modal.modalEl.addClass("dvs-modal");
    build(modal, (value) => finish(value));
    modal.onClose = () => {
      finish(dismissValue, false);
      modal.contentEl.empty();
    };
    modal.open();
  });
}

function intro(container: HTMLElement, text: string): HTMLElement {
  return container.createEl("p", { text, cls: "dvs-intro" });
}

/** Renders a searchable list with "Select all / none" and one toggle per entry. */
function selectableList<T>(
  container: HTMLElement,
  items: T[],
  selected: Set<string>,
  keyOf: (item: T) => string,
  labelOf: (item: T) => string,
  descOf?: (item: T) => string
): void {
  const toolbar = container.createDiv("dvs-list-toolbar");
  const search = toolbar.createEl("input", { type: "search", placeholder: t("filterFiles"), cls: "dvs-search" });
  const selectAll = toolbar.createEl("button", { text: t("selectAll") });
  const selectNone = toolbar.createEl("button", { text: t("selectNone") });
  const counter = container.createDiv("dvs-list-counter");
  const list = container.createDiv("dvs-file-list");
  const visible = () => {
    const query = search.value.toLowerCase();
    return items.filter((item) => labelOf(item).toLowerCase().includes(query));
  };
  const render = () => {
    list.empty();
    counter.setText(t("ofSelected", { count: selected.size, count2: items.length }));
    for (const item of visible()) {
      const setting = new Setting(list).setName(labelOf(item));
      if (descOf) setting.setDesc(descOf(item));
      setting.addToggle((toggle) => toggle.setValue(selected.has(keyOf(item))).onChange((value) => {
        if (value) selected.add(keyOf(item));
        else selected.delete(keyOf(item));
        counter.setText(t("ofSelected", { count: selected.size, count2: items.length }));
      }));
    }
  };
  selectAll.addEventListener("click", () => {
    for (const item of visible()) selected.add(keyOf(item));
    render();
  });
  selectNone.addEventListener("click", () => {
    for (const item of visible()) selected.delete(keyOf(item));
    render();
  });
  search.addEventListener("input", render);
  render();
}

async function copyToClipboard(text: string, successMessage: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    new Notice(successMessage);
  } catch {
    new Notice(t("couldNotCopyToTheClipboard"));
  }
}

function splitPath(path: string): { folder: string; name: string } {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? { folder: "", name: path } : { folder: path.slice(0, slash + 1), name: path.slice(slash + 1) };
}

/** "3 uploaded", "2 conflicts": the same words in every summary. */
export const COUNT_LABELS = {
  uploaded: (count: number) => t("uploaded", { count }),
  downloaded: (count: number) => t("downloaded", { count }),
  deleted: (count: number) => t("deleted", { count }),
  renamed: (count: number) => t("renamed", { count }),
  merged: (count: number) => t("merged", { count }),
  backedUp: (count: number) => t("backedUp", { count }),
  conflicts: (count: number) => t("conflicts", { count }),
  failed: (count: number) => t("failed", { count })
};

export function relativeTime(timestamp: number): string {
  const seconds = Math.round((Date.now() - timestamp) / 1000);
  if (seconds < 10) return t("justNow");
  if (seconds < 60) return t("sAgo", { seconds });
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return t("minAgo", { minutes });
  const hours = Math.round(minutes / 60);
  if (hours < 24) return t("hAgo", { hours });
  return new Date(timestamp).toLocaleString();
}

// ---------------------------------------------------------------------------
// Google sign-in
// ---------------------------------------------------------------------------

export class DeviceFlowModal extends Modal {
  private timerId?: number;
  private statusEl!: HTMLElement;
  private countdownEl!: HTMLElement;
  private readonly openedAt = Date.now();

  constructor(app: App, private session: DeviceFlowSession, private onCancel: () => void) {
    super(app);
  }

  onOpen() {
    const { contentEl } = this;
    const device = this.session.device;
    const verificationUrl = device.verification_url_complete ?? device.verification_uri_complete ?? device.verification_url ?? device.verification_uri ?? "";
    this.modalEl.addClass("dvs-modal");
    this.titleEl.setText(t("connectGoogleDrive"));
    contentEl.empty();

    const steps = contentEl.createEl("ol", { cls: "dvs-steps" });
    steps.createEl("li", { text: t("openTheGooglePageBelowAnd") });
    steps.createEl("li", { text: t("enterThisCodeWhenGoogleAsks") });

    const codeRow = contentEl.createDiv("dvs-user-code-row");
    codeRow.createDiv({ text: device.user_code, cls: "dvs-user-code" });
    const copyButton = codeRow.createEl("button", { text: t("copyCode") });
    copyButton.addEventListener("click", () => void copyToClipboard(device.user_code, t("codeCopied")));

    contentEl.createEl("p", { text: t("thenAllowAccessThisWindowCloses"), cls: "dvs-muted" });
    this.countdownEl = contentEl.createEl("p", { cls: "dvs-muted" });
    this.statusEl = contentEl.createDiv("dvs-waiting");
    const spinner = this.statusEl.createSpan("dvs-spinner");
    setIcon(spinner, "loader");
    this.statusEl.createSpan({ text: t("waitingForGoogle") });

    new Setting(contentEl)
      .addButton((button) => button.setButtonText(t("openGoogleSignInPage")).setCta().onClick(() => window.open(verificationUrl, "_blank")))
      .addButton((button) => button.setButtonText(t("cancel")).onClick(() => {
        this.session.cancel();
        this.onCancel();
        this.close();
      }));
    this.timerId = window.setInterval(() => this.renderCountdown(), 1000);
    this.renderCountdown();
    this.session.done.then(() => this.close()).catch((error) => {
      this.statusEl.empty();
      this.statusEl.addClass("dvs-error-text");
      this.statusEl.setText(explainError(error));
    });
  }

  onClose() {
    // However the window was closed: a sign-in nobody sees any more must not finish later.
    this.session.cancel();
    if (this.timerId !== undefined) window.clearInterval(this.timerId);
    this.contentEl.empty();
  }

  private renderCountdown() {
    const remaining = Math.max(0, Math.ceil((this.session.device.expires_in * 1000 - (Date.now() - this.openedAt)) / 1000));
    const time = `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")}`;
    this.countdownEl.setText(t("theCodeExpiresIn", { time }));
  }
}

/** Shown while the browser sign-in ("Desktop app" client, full access) is waiting for Google. */
export class BrowserFlowModal extends Modal {
  private statusEl!: HTMLElement;

  constructor(app: App, private session: BrowserFlowSession) {
    super(app);
  }

  onOpen() {
    const { contentEl } = this;
    this.modalEl.addClass("dvs-modal");
    this.titleEl.setText(t("signInWithGoogle"));
    contentEl.empty();
    const steps = contentEl.createEl("ol", { cls: "dvs-steps" });
    steps.createEl("li", { text: t("yourBrowserOpenedGooglesSignIn") });
    steps.createEl("li", { text: t("allowAccessToGoogleDriveIf") });
    steps.createEl("li", { text: t("whenThePageSaysSignedIn") });
    this.statusEl = contentEl.createDiv("dvs-waiting");
    const spinner = this.statusEl.createSpan("dvs-spinner");
    setIcon(spinner, "loader");
    this.statusEl.createSpan({ text: t("waitingForGoogle") });
    new Setting(contentEl)
      .addButton((button) => button.setButtonText(t("openTheSignInPageAgain")).setCta().onClick(() => window.open(this.session.authUrl, "_blank")))
      .addButton((button) => button.setButtonText(t("cancel")).onClick(() => {
        this.session.cancel();
        this.close();
      }));
    this.session.done.then(() => this.close()).catch((error) => {
      this.statusEl.empty();
      this.statusEl.addClass("dvs-error-text");
      this.statusEl.setText(explainError(error));
    });
  }

  onClose() {
    // Without effect once Google has answered.
    this.session.cancel();
    this.contentEl.empty();
  }
}

// ---------------------------------------------------------------------------
// Files added by other apps
// ---------------------------------------------------------------------------

const EXTERNAL_PREVIEW_ROWS = 40;

function skipReasonLabel(reason: ExternalSkipReason): string {
  switch (reason) {
    case "too-large": return t("tooLarge");
    case "older-than-deletion": return t("deletedInTheVaultLater");
    case "older-than-vault-copy": return t("olderThanTheNoteInThe");
    case "older-duplicate": return t("olderCopyOfTheSameNote");
    case "download-failed": return t("couldNotBeDownloaded");
    case "upload-failed": return t("couldNotBeSavedToThe");
    case "same-content":
    case "same-as-local": return t("alreadyTheSame");
  }
}

/** Dry run of the external import: lists what would be imported before anything is downloaded. */
export class ExternalPreviewModal extends Modal {
  constructor(app: App, private preview: ExternalPlan, private importEnabled: boolean, private onApprove: (count: number) => Promise<void>) {
    super(app);
  }

  onOpen() {
    const { contentEl } = this;
    const { plan, skipped } = this.preview;
    const added = plan.filter((item) => item.action === "new").length;
    contentEl.empty();
    this.setTitle(t("filesAddedOutsideObsidian"));
    contentEl.createEl("p", {
      text: plan.length === 0
        ? t("nothingToImportRightNowNo")
        : t("wouldBeImportedNewUpdatedThis", { count: plan.length, added, value: plan.length - added })
    });
    if (plan.length > EXTERNAL_IMPORT_LIMIT) {
      contentEl.createEl("p", { cls: "mod-warning", text: t("thatIsMoreThanFilesCheck", { limit: EXTERNAL_IMPORT_LIMIT }) });
    }
    if (plan.length > 0) {
      const list = contentEl.createEl("ul");
      for (const item of plan.slice(0, EXTERNAL_PREVIEW_ROWS)) {
        list.createEl("li", { text: item.action === "new" ? t("new", { path: item.path, size: formatBytes(item.size) }) : t("update", { path: item.path, size: formatBytes(item.size) }) });
      }
      if (plan.length > EXTERNAL_PREVIEW_ROWS) contentEl.createEl("p", { cls: "dvs-muted", text: t("andMore", { value: plan.length - EXTERNAL_PREVIEW_ROWS }) });
    }
    const reasons = Object.entries(countSkipReasons(skipped)) as Array<[ExternalSkipReason, number]>;
    if (reasons.length > 0) contentEl.createEl("p", { cls: "dvs-muted", text: t("skipped", { list: reasons.map(([reason, count]) => `${skipReasonLabel(reason)}: ${count}`).join(", ") }) });
    contentEl.createEl("p", { cls: "dvs-muted", text: t("localNotesAreNeverOverwrittenBlindly") });
    const actions = new Setting(contentEl);
    if (plan.length > 0) {
      actions.addButton((button) => button.setButtonText(this.importEnabled ? t("importNow") : t("turnOnImportAndSync")).setCta().onClick(async () => {
        this.close();
        await this.onApprove(plan.length);
      }));
    }
    actions.addButton((button) => button.setButtonText(t("close")).onClick(() => this.close()));
  }

  onClose() {
    this.contentEl.empty();
  }
}

// ---------------------------------------------------------------------------
// Deletion review
// ---------------------------------------------------------------------------

export class LargeDeletionModal extends Modal {
  private selected = new Set<string>();
  private settled = false;

  constructor(
    app: App,
    private deletions: PlannedDeletion[],
    private percent: number,
    private resolve: (paths: PlannedDeletion[] | null) => void
  ) {
    super(app);
  }

  onOpen() {
    openDecisionModals += 1;
    const { contentEl } = this;
    this.modalEl.addClass("dvs-modal");
    this.titleEl.setText(t("reviewDeletionsBeforeSyncing"));
    contentEl.empty();
    const localCount = this.deletions.filter((item) => item.direction === "local").length;
    const remoteCount = this.deletions.length - localCount;
    intro(contentEl, t("thisSyncWouldDeleteFilesOf", { count: this.deletions.length, percent: this.percent.toFixed(1) }));
    const summary = contentEl.createEl("ul", { cls: "dvs-bullets" });
    if (localCount > 0) summary.createEl("li", { text: t("onThisDeviceTheyGoTo", { localCount }) });
    if (remoteCount > 0) summary.createEl("li", { text: t("inGoogleDriveMarkedAsDeleted", { remoteCount }) });
    intro(contentEl, t("turnOnTheFilesYouReally"));
    selectableList(
      contentEl,
      this.deletions,
      this.selected,
      deletionKey,
      (item) => item.path,
      (item) => item.direction === "local" ? t("deleteOnThisDevice") : t("deleteInGoogleDrive")
    );
    new Setting(contentEl)
      .addButton((button) => button.setButtonText(t("deleteSelected")).setWarning().onClick(() => {
        this.settle(this.deletions.filter((item) => this.selected.has(deletionKey(item))));
      }))
      .addButton((button) => button.setButtonText(t("keepAllFiles")).setCta().onClick(() => this.settle([])))
      .addButton((button) => button.setButtonText(t("cancelSync")).onClick(() => this.settle(null)));
  }

  onClose() {
    this.settle(null, false);
    this.contentEl.empty();
  }

  private settle(value: PlannedDeletion[] | null, close = true) {
    if (this.settled) return;
    this.settled = true;
    openDecisionModals = Math.max(0, openDecisionModals - 1);
    this.resolve(value);
    if (close) this.close();
  }
}

function deletionKey(deletion: PlannedDeletion): string {
  return `${deletion.direction}:${deletion.path}`;
}

// ---------------------------------------------------------------------------
// Live progress
// ---------------------------------------------------------------------------

type ProgressFilter = "all" | "active" | "errors";

export class SyncProgressModal extends Modal {
  private state: SyncProgressState;
  private filter: ProgressFilter = "all";
  private renderQueued = false;
  private tickTimer?: number;

  constructor(
    app: App,
    initialState: SyncProgressState,
    private onCloseCallback: () => void,
    private actions: { openFailures?: () => void } = {}
  ) {
    super(app);
    this.state = initialState;
  }

  onOpen() {
    this.modalEl.addClass("dvs-modal", "dvs-progress-modal");
    this.renderNow();
    // Keeps the elapsed time / estimate fresh even when no file event arrives.
    this.tickTimer = window.setInterval(() => {
      if (this.state.active) this.render(this.state);
    }, 1000);
  }

  onClose() {
    if (this.tickTimer !== undefined) window.clearInterval(this.tickTimer);
    this.contentEl.empty();
    this.onCloseCallback();
  }

  /** Re-renders at most once per animation frame, so fast syncs do not flood the UI. */
  render(state: SyncProgressState) {
    this.state = state;
    if (this.renderQueued) return;
    this.renderQueued = true;
    window.requestAnimationFrame(() => {
      this.renderQueued = false;
      this.renderNow();
    });
  }

  private renderNow() {
    const state = this.state;
    const { contentEl } = this;
    const scrollTop = contentEl.querySelector(".dvs-activity-list")?.scrollTop ?? 0;
    contentEl.empty();
    this.titleEl.setText(state.active ? t("inProgress", { operation: state.operation }) : !state.startedAt ? t("syncProgress") : state.error ? t("stopped", { operation: state.operation }) : t("finished", { operation: state.operation }));

    if (!state.startedAt) {
      intro(contentEl, t("noSyncHasRunSinceObsidian"));
      this.renderFooter(contentEl);
      return;
    }

    this.renderHeader(contentEl, state);
    this.renderStages(contentEl, state);
    this.renderCounters(contentEl, state);
    this.renderActivity(contentEl, state);
    const list = contentEl.querySelector(".dvs-activity-list");
    if (list) list.scrollTop = scrollTop;
    this.renderFooter(contentEl);
  }

  private renderHeader(container: HTMLElement, state: SyncProgressState) {
    const header = container.createDiv("dvs-progress-header");
    const percent = progressPercent(state);
    const indeterminate = isIndeterminate(state);
    const top = header.createDiv("dvs-progress-top");
    const statusIcon = top.createSpan("dvs-progress-status-icon");
    if (state.active) {
      statusIcon.addClass("dvs-spin");
      setIcon(statusIcon, "refresh-cw");
    } else if (state.error) {
      statusIcon.addClass("dvs-error-text");
      setIcon(statusIcon, "alert-circle");
    } else {
      statusIcon.addClass("dvs-success-text");
      setIcon(statusIcon, "check-circle");
    }
    top.createSpan({
      cls: "dvs-progress-headline",
      text: state.active ? state.stageDetail || t("working") : state.error ? t("stopped2", { error: state.error }) : finishedHeadline(state)
    });
    if (!indeterminate) top.createSpan({ cls: "dvs-progress-percent", text: `${percent}%` });

    const bar = header.createDiv({ cls: "dvs-progress-bar", attr: { role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100" } });
    if (indeterminate) {
      bar.addClass("is-indeterminate");
    } else {
      bar.setAttribute("aria-valuenow", String(percent));
    }
    if (state.error) bar.addClass("is-error");
    else if (!state.active) bar.addClass("is-done");
    const fill = bar.createDiv("dvs-progress-bar-fill");
    fill.setCssProps({ "--dvs-progress": `${indeterminate ? 100 : percent}%` });

    const meta = header.createDiv("dvs-progress-meta");
    if (state.total > 0) meta.createSpan({ text: t("ofDone", { completed: state.completed, total: state.total }) });
    else if (state.stage === "scanning" && state.stageTotal > 0) meta.createSpan({ text: t("ofFilesChecked", { stageCompleted: state.stageCompleted, stageTotal: state.stageTotal }) });
    const startedAt = state.startedAt ?? Date.now();
    const elapsed = (state.active ? Date.now() : state.finishedAt ?? Date.now()) - startedAt;
    meta.createSpan({ text: state.active ? t("runningFor", { time: formatDuration(elapsed) }) : t("took", { time: formatDuration(elapsed) }) });
    const remaining = estimateRemainingMs(state);
    if (remaining !== undefined) meta.createSpan({ text: t("aboutLeft", { time: formatDuration(remaining) }) });
  }

  private renderStages(container: HTMLElement, state: SyncProgressState) {
    const list = container.createEl("ol", { cls: "dvs-stage-list" });
    const currentIndex = state.stages.indexOf(state.stage);
    state.stages.forEach((stage, index) => {
      const done = !state.active ? (!state.error || index < currentIndex) : index < currentIndex;
      const current = index === currentIndex && state.active;
      const failed = !state.active && !!state.error && index === currentIndex;
      const row = list.createEl("li", { cls: "dvs-stage" });
      row.toggleClass("is-done", done && !failed);
      row.toggleClass("is-current", current);
      row.toggleClass("is-failed", failed);
      const icon = row.createSpan("dvs-stage-icon");
      setIcon(icon, failed ? "x-circle" : done ? "check-circle-2" : current ? "loader" : "circle");
      if (current) icon.addClass("dvs-spin");
      const text = row.createDiv("dvs-stage-text");
      text.createDiv({ cls: "dvs-stage-name", text: STAGE_LABELS[stage] });
      if (current && state.stageTotal > 0 && (stage === "scanning" || stage === "transferring" || stage === "backup")) {
        text.createDiv({ cls: "dvs-stage-detail", text: `${state.stageCompleted} / ${state.stageTotal}` });
      }
    });
  }

  private renderCounters(container: HTMLElement, state: SyncProgressState) {
    const counts = state.counts;
    const chips: Array<[string, (count: number) => string, number]> = [
      ["upload", COUNT_LABELS.uploaded, counts.upload],
      ["download", COUNT_LABELS.downloaded, counts.download],
      ["trash-2", COUNT_LABELS.deleted, counts["delete-local"] + counts["delete-remote"]],
      ["pencil", COUNT_LABELS.renamed, counts.rename],
      ["git-merge", COUNT_LABELS.merged, counts.merge],
      ["archive", COUNT_LABELS.backedUp, counts.backup],
      ["alert-triangle", COUNT_LABELS.conflicts, counts.conflict],
      ["alert-circle", COUNT_LABELS.failed, counts.error]
    ];
    const row = container.createDiv("dvs-counters");
    for (const [icon, label, value] of chips) {
      if (value === 0) continue;
      const chip = row.createDiv("dvs-chip");
      if (icon === "alert-circle") chip.addClass("is-error");
      setIcon(chip.createSpan("dvs-chip-icon"), icon);
      chip.createSpan({ text: label(value) });
    }
    if (!row.hasChildNodes()) row.remove();
  }

  private renderActivity(container: HTMLElement, state: SyncProgressState) {
    const errors = state.items.filter((item) => item.status === "error").length;
    const activeCount = state.items.filter((item) => item.status === "active").length;
    const tabs = container.createDiv("dvs-tabs");
    const tab = (key: ProgressFilter, label: string) => {
      const button = tabs.createEl("button", { text: label, cls: "dvs-tab" });
      button.toggleClass("is-active", this.filter === key);
      button.addEventListener("click", () => {
        this.filter = key;
        this.renderNow();
      });
    };
    tab("all", t("all", { count: state.items.length }));
    tab("active", t("inProgress2", { activeCount }));
    tab("errors", t("errors", { errors }));

    const items = state.items.filter((item) => this.filter === "all" || (this.filter === "active" ? item.status === "active" : item.status === "error"));
    if (items.length === 0) {
      container.createDiv({
        cls: "dvs-empty",
        text: this.filter === "errors" ? t("noErrors") : this.filter === "active" ? t("nothingIsTransferringRightNow") : state.active ? t("filesWillAppearHereAsSoon") : t("noFilesNeededToBeTransferred")
      });
      return;
    }
    const list = container.createDiv("dvs-activity-list");
    for (const item of items) this.renderItem(list, item);
  }

  private renderItem(list: HTMLElement, item: SyncProgressItem) {
    const row = list.createDiv({ cls: `dvs-activity is-${item.status}` });
    const icon = row.createSpan("dvs-activity-icon");
    setIcon(icon, item.status === "error" ? "alert-circle" : kindIcon(item.kind));
    const body = row.createDiv("dvs-activity-body");
    const { folder, name } = splitPath(item.path);
    const pathEl = body.createDiv("dvs-activity-path");
    pathEl.createSpan({ cls: "dvs-activity-name", text: name });
    if (folder) pathEl.createSpan({ cls: "dvs-activity-folder", text: folder.replace(/\/$/, "") });
    if (item.detail) body.createDiv({ cls: "dvs-activity-detail", text: item.detail });
    const status = row.createSpan("dvs-activity-status");
    status.setText(item.status === "active" ? `${activeVerb(item.kind)}…` : item.status === "error" ? t("failed2") : item.status === "skipped" ? t("skipped2") : doneVerb(item.kind));
    const file = this.app.vault.getAbstractFileByPath(item.path);
    if (item.status !== "active" && file instanceof TFile) {
      row.addClass("is-clickable");
      row.setAttribute("aria-label", t("openFile", { path: item.path }));
      row.addEventListener("click", () => {
        this.close();
        void this.app.workspace.getLeaf(false).openFile(file);
      });
    }
  }

  private renderFooter(container: HTMLElement) {
    const footer = new Setting(container);
    if (this.actions.openFailures && this.state.counts.error > 0 && !this.state.active) {
      footer.addButton((button) => button.setButtonText(t("showFailedFiles")).onClick(() => {
        this.close();
        this.actions.openFailures?.();
      }));
    }
    footer.addButton((button) => button
      .setButtonText(this.state.active ? t("hideKeepsSyncing") : t("close"))
      .setCta()
      .onClick(() => this.close()));
  }
}

function finishedHeadline(state: SyncProgressState): string {
  const parts: string[] = [];
  const { counts } = state;
  if (counts.upload) parts.push(COUNT_LABELS.uploaded(counts.upload));
  if (counts.download) parts.push(COUNT_LABELS.downloaded(counts.download));
  const deleted = counts["delete-local"] + counts["delete-remote"];
  if (deleted) parts.push(COUNT_LABELS.deleted(deleted));
  if (counts.error) parts.push(COUNT_LABELS.failed(counts.error));
  const when = state.finishedAt ? ` · ${relativeTime(state.finishedAt)}` : "";
  return parts.length === 0 ? t("everythingIsUpToDate", { when }) : t("done", { list: parts.join(", "), when });
}

// ---------------------------------------------------------------------------
// Sync log & failed files
// ---------------------------------------------------------------------------

export class SyncLogModal extends Modal {
  private textArea?: HTMLTextAreaElement;
  private withNames = false;

  constructor(app: App, private loadReport: (withNames: boolean) => Promise<string>) {
    super(app);
  }

  onOpen() {
    this.modalEl.addClass("dvs-modal");
    this.titleEl.setText(t("syncLog"));
    const { contentEl } = this;
    contentEl.empty();
    intro(contentEl, t("aSnapshotOfTheCurrentSync"));
    this.textArea = contentEl.createEl("textarea", { cls: "dvs-log-textarea" });
    this.textArea.setAttr("readonly", "true");
    this.textArea.setAttr("spellcheck", "false");
    this.textArea.value = t("collecting");
    new Setting(contentEl)
      .setName(t("showNames"))
      .setDesc(t("forYourOwnEyesWithNames"))
      .addToggle((toggle) => toggle.setValue(false).onChange((value) => {
        this.withNames = value;
        void this.refresh();
      }));
    new Setting(contentEl)
      .addButton((button) => button.setButtonText(t("copy")).setCta().onClick(() => {
        if (this.textArea) void copyToClipboard(this.textArea.value, t("syncLogCopied"));
      }))
      .addButton((button) => button.setButtonText(t("refresh")).onClick(() => void this.refresh()))
      .addButton((button) => button.setButtonText(t("close")).onClick(() => this.close()));
    void this.refresh();
  }

  onClose() {
    this.contentEl.empty();
  }

  private async refresh() {
    if (!this.textArea) return;
    this.textArea.value = t("collecting");
    try {
      this.textArea.value = await this.loadReport(this.withNames);
    } catch (error) {
      this.textArea.value = t("couldNotBuildTheSyncLog", { error: explainError(error) });
    }
    this.textArea.setSelectionRange(0, 0);
    this.textArea.scrollTop = 0;
  }
}

export type SyncFailuresHandlers = {
  getFailures: () => SyncFailureEntry[];
  clearOne: (path: string) => Promise<void>;
  clearAll: () => Promise<void>;
  retry: () => void;
};

export class SyncFailuresModal extends Modal {
  constructor(app: App, private handlers: SyncFailuresHandlers) {
    super(app);
  }

  onOpen() {
    this.modalEl.addClass("dvs-modal");
    this.titleEl.setText(t("filesThatFailedToSync"));
    this.render();
  }

  onClose() {
    this.contentEl.empty();
  }

  private render() {
    const { contentEl } = this;
    contentEl.empty();
    const failures = [...this.handlers.getFailures()].sort((a, b) => b.lastFailedAt - a.lastFailedAt);
    if (failures.length === 0) {
      const empty = contentEl.createDiv("dvs-empty-state");
      setIcon(empty.createSpan("dvs-empty-icon"), "check-circle");
      empty.createDiv({ text: t("noSyncProblemsFilesThatFail") });
      new Setting(contentEl).addButton((button) => button.setButtonText(t("close")).onClick(() => this.close()));
      return;
    }
    intro(contentEl, t("couldNotBeSyncedTheyAre", { count: failures.length }));
    new Setting(contentEl)
      .addButton((button) => button.setButtonText(t("retryNow")).setCta().onClick(() => {
        this.handlers.retry();
        this.close();
      }))
      .addButton((button) => button.setButtonText(t("copyAllErrors")).onClick(() => void copyToClipboard(buildFailureReport(failures), t("allErrorsCopiedTheyContainThe"))))
      .addButton((button) => button.setButtonText(t("clearList")).setWarning().onClick(async () => {
        await this.handlers.clearAll();
        this.render();
      }));
    const list = contentEl.createDiv("dvs-failure-list");
    for (const failure of failures) {
      const item = list.createDiv("dvs-failure");
      const head = item.createDiv("dvs-failure-head");
      head.createDiv({ text: failure.path, cls: "dvs-failure-path" });
      const actions = head.createDiv("dvs-failure-actions");
      const copy = actions.createEl("button", { attr: { "aria-label": t("copyError") } });
      setIcon(copy, "copy");
      copy.addEventListener("click", () => void copyToClipboard(`${failure.path}\n${failure.error}`, t("errorCopiedItContainsTheName")));
      const remove = actions.createEl("button", { attr: { "aria-label": t("removeFromList") } });
      setIcon(remove, "x");
      remove.addEventListener("click", () => {
        void this.handlers.clearOne(failure.path).then(() => this.render());
      });
      const when = new Date(failure.lastFailedAt).toLocaleString();
      item.createDiv({
        cls: "dvs-failure-meta",
        text: failure.count > 1 ? t("failedTimesLast", { count: failure.count, when }) : t("failed3", { when })
      });
      item.createEl("pre", { cls: "dvs-failure-error", text: failure.error });
    }
  }
}

function buildFailureReport(failures: SyncFailureEntry[]): string {
  const lines = [
    "=== Drive Vault Sync — files that failed to sync ===",
    `Generated: ${new Date().toISOString()}`,
    `Count: ${failures.length}`,
    ""
  ];
  for (const failure of failures) {
    lines.push(`- ${failure.path}`);
    lines.push(`  operation: ${failure.operation}`);
    lines.push(`  failures: ${failure.count}`);
    lines.push(`  first: ${new Date(failure.firstFailedAt).toISOString()}`);
    lines.push(`  last: ${new Date(failure.lastFailedAt).toISOString()}`);
    lines.push(`  error: ${failure.error.replace(/\n/g, "\n         ")}`);
    lines.push("");
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Confirmations & choices
// ---------------------------------------------------------------------------

export function confirmResetIndex(app: App): Promise<boolean> {
  return decisionModal(app, false, (modal, finish) => {
    modal.titleEl.setText(t("forgetWhatWasSyncedOnThis"));
    intro(modal.contentEl, t("yourNotesAndTheGoogleDrive"));
    new Setting(modal.contentEl)
      .addButton((button) => button.setButtonText(t("resetSyncState")).setWarning().onClick(() => finish(true)))
      .addButton((button) => button.setButtonText(t("cancel")).onClick(() => finish(false)));
  });
}

export function confirmDangerAction(app: App, title: string, message: string, cta: string): Promise<boolean> {
  return decisionModal(app, false, (modal, finish) => {
    modal.titleEl.setText(title);
    const warning = modal.contentEl.createDiv("dvs-callout is-warning");
    setIcon(warning.createSpan("dvs-callout-icon"), "alert-triangle");
    warning.createDiv({ text: message });
    new Setting(modal.contentEl)
      .addButton((button) => button.setButtonText(cta).setWarning().onClick(() => finish(true)))
      .addButton((button) => button.setButtonText(t("cancel")).onClick(() => finish(false)));
  });
}

export type DisconnectChoice = "everywhere" | "device";

export function chooseDisconnect(app: App): Promise<DisconnectChoice | null> {
  return decisionModal<DisconnectChoice | null>(app, null, (modal, finish) => {
    modal.titleEl.setText(t("disconnectGoogleDrive2"));
    intro(modal.contentEl, t("syncingStopsOnThisDeviceYour"));
    new Setting(modal.contentEl)
      .setName(t("removeTheAccessAtGoogle"))
      .setDesc(t("theSignInStopsWorkingEverywhere"))
      .addButton((button) => button.setButtonText(t("removeAccess")).setWarning().onClick(() => finish("everywhere")));
    new Setting(modal.contentEl)
      .setName(t("onlyThisDevice"))
      .setDesc(t("theSignInIsDeletedHere"))
      .addButton((button) => button.setButtonText(t("disconnectHere")).onClick(() => finish("device")));
    new Setting(modal.contentEl).addButton((button) => button.setButtonText(t("cancel")).onClick(() => finish(null)));
  });
}

/** Last look before a sign-in code connects this vault to a Google account. */
export function confirmAuthImport(app: App, account: string, current?: string): Promise<boolean> {
  return decisionModal(app, false, (modal, finish) => {
    const replaces = current !== undefined && current !== account;
    modal.titleEl.setText(replaces ? t("switchToAnotherGoogleAccount") : t("connectThisGoogleAccount"));
    const warning = modal.contentEl.createDiv("dvs-callout is-warning");
    setIcon(warning.createSpan("dvs-callout-icon"), "shield-alert");
    const text = warning.createDiv();
    text.createEl("p", { text: t("thisCodeSignsInTo", { account }) });
    if (replaces) text.createEl("p", { text: t("nowConnected", { current }) });
    text.createEl("p", { text: t("yourNotesWillBeStoredIn") });
    new Setting(modal.contentEl)
      .addButton((button) => button.setButtonText(t("yesItIsMyAccount")).setWarning().onClick(() => finish(true)))
      .addButton((button) => button.setButtonText(t("cancel")).setCta().onClick(() => finish(false)));
  });
}

export function chooseInitialSyncDirection(app: App): Promise<InitialSyncDirection | null> {
  return decisionModal<InitialSyncDirection | null>(app, null, (modal, finish) => {
    modal.titleEl.setText(t("howShouldThisDeviceStartSyncing"));
    const step = 3;
    modal.contentEl.createDiv({ cls: "dvs-wizard-step", text: t("stepOf3", { step }) });
    intro(modal.contentEl, t("nothingIsChangedYetYouSee"));
    const choices = modal.contentEl.createDiv("dvs-choice-grid");
    const choice = (icon: string, title: string, description: string, onPick: () => void) => {
      const card = choices.createEl("button", { cls: "dvs-choice-card" });
      setIcon(card.createSpan("dvs-choice-icon"), icon);
      card.createDiv({ cls: "dvs-choice-title", text: title });
      card.createDiv({ cls: "dvs-choice-desc", text: description });
      card.addEventListener("click", onPick);
    };
    choice("cloud-download", t("downloadFromGoogleDrive"), t("theVaultAlreadySyncsOnAnother"), () => finish("cloud-to-local"));
    choice("cloud-upload", t("uploadThisVault"), t("thisIsYourFirstDeviceAnd"), () => finish("local-to-cloud"));
    new Setting(modal.contentEl).addButton((button) => button.setButtonText(t("decideLater")).onClick(() => finish(null)));
  });
}

export type FirstSyncSummary = {
  direction: InitialSyncDirection;
  account?: string;
  folder: string;
  download: number;
  replace: number;
  same: number;
  unstorable: number;
  upload: number;
  /** Local-only files the user did not want to keep. */
  trash: number;
  backups: boolean;
};

/** Everything the first sync will do, in numbers, before it does anything. */
export function confirmFirstSync(app: App, summary: FirstSyncSummary): Promise<boolean> {
  return decisionModal(app, false, (modal, finish) => {
    modal.titleEl.setText(t("checkBeforeTheFirstSync"));
    const table = modal.contentEl.createEl("dl", { cls: "dvs-summary" });
    const row = (name: string, value: string | number, note?: string) => {
      const line = table.createDiv("dvs-summary-row");
      line.createEl("dt", { text: name });
      const cell = line.createEl("dd", { text: String(value) });
      if (note) cell.createDiv({ cls: "dvs-muted", text: note });
    };
    row(t("googleAccount"), summary.account ?? t("couldNotBeChecked"));
    row(t("googleDriveFolder"), summary.folder);
    row(t("filesToUpload"), summary.upload);
    row(t("filesToDownload"), summary.download + summary.replace, summary.replace > 0
      ? t(summary.backups ? "someReplaceWithBackup" : "someReplaceWithoutBackup", { count: summary.replace })
      : undefined);
    row(t("filesToDelete"), summary.trash, summary.trash > 0 ? t("deletedHereGoToTrash") : undefined);
    if (summary.same > 0) row(t("alreadyTheSameFiles"), summary.same);
    if (summary.unstorable > 0) row(t("leftOut"), summary.unstorable, t("leftOutReason"));
    new Setting(modal.contentEl)
      .addButton((button) => button.setButtonText(t("startSyncing")).setCta().onClick(() => finish(true)))
      .addButton((button) => button.setButtonText(t("cancel")).onClick(() => finish(false)));
  });
}

export function chooseLocalFilesToKeep(app: App, paths: string[]): Promise<string[] | null> {
  return decisionModal<string[] | null>(app, null, (modal, finish) => {
    const selected = new Set<string>(paths);
    modal.titleEl.setText(t("keepFilesThatExistOnlyOn"));
    intro(modal.contentEl, t("onThisDeviceAreNotIn", { count: paths.length }));
    selectableList(modal.contentEl, paths, selected, (path) => path, (path) => path);
    new Setting(modal.contentEl)
      .addButton((button) => button.setButtonText(t("keepSelected")).setCta().onClick(() => finish(Array.from(selected))))
      .addButton((button) => button.setButtonText(t("moveAllToTrash")).setWarning().onClick(() => finish([])))
      .addButton((button) => button.setButtonText(t("cancel")).onClick(() => finish(null)));
  });
}

export function chooseRemoteCleanupCandidates(app: App, candidates: RemoteCleanupCandidate[]): Promise<RemoteCleanupCandidate[] | null> {
  return decisionModal<RemoteCleanupCandidate[] | null>(app, null, (modal, finish) => {
    const selected = new Set(candidates.map((candidate) => candidate.id));
    modal.titleEl.setText(t("cleanUpHiddenGoogleDriveDuplicates"));
    intro(modal.contentEl, t("theseFilesAreInTheSync"));
    selectableList(
      modal.contentEl,
      candidates,
      selected,
      (candidate) => candidate.id,
      (candidate) => candidate.path,
      (candidate) => [
        candidate.reason === "duplicate" ? t("duplicateOfASyncedFile") : t("notUsedByAnyDevice"),
        candidate.modifiedTime ? t("modified", { time: new Date(candidate.modifiedTime).toLocaleString() }) : undefined,
        candidate.size !== undefined ? formatBytes(candidate.size) : undefined
      ].filter(Boolean).join(" · ")
    );
    new Setting(modal.contentEl)
      .addButton((button) => button.setButtonText(t("moveSelectedToTrash")).setWarning().onClick(() => {
        finish(candidates.filter((candidate) => selected.has(candidate.id)));
      }))
      .addButton((button) => button.setButtonText(t("cancel")).onClick(() => finish(null)));
  });
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function showConflictNotice(count: number) {
  if (count > 0) new Notice(t("syncLeftForLaterRunSync", { count }));
}

export function showManualConflictModal(app: App, details: ManualConflictDetails): Promise<ManualConflictChoice> {
  return decisionModal<ManualConflictChoice>(app, "cancel", (modal, finish) => {
    const deviceName = details.deviceName === EXTERNAL_DEVICE_NAME ? t("anotherAppInGoogleDrive") : details.deviceName;
    modal.titleEl.setText(t("thisNoteChangedOnTwoDevices"));
    modal.contentEl.createDiv({ text: details.path, cls: "dvs-path-pill" });
    intro(modal.contentEl, t("bothThisDeviceAndEditedIt", { deviceName, time: details.modifiedAt ? t("theirVersionIsFrom", { time: new Date(details.modifiedAt).toLocaleString() }) : "" }));
    const diffEl = modal.contentEl.createDiv("dvs-diff");
    diffEl.addClass("dvs-hidden");
    let diffRendered = false;
    const actions = new Setting(modal.contentEl)
      .addButton((button) => button.setButtonText(t("keepMine")).setCta().onClick(() => finish("keep-local")))
      .addButton((button) => button.setButtonText(t("keepTheirs")).setWarning().onClick(() => finish("keep-remote")))
      .addButton((button) => button.setButtonText(t("keepBoth")).onClick(() => finish("keep-both")))
      .addButton((button) => button.setButtonText(t("showDifferences")).onClick(() => {
        const visible = !diffEl.hasClass("dvs-hidden");
        if (!visible && !diffRendered) {
          diffRendered = true;
          renderDiff(diffEl, details.remoteText, details.localText, true, t("theirVersionComparedWithYours"));
        }
        diffEl.toggleClass("dvs-hidden", visible);
        button.setButtonText(visible ? t("showDifferences") : t("hideDifferences"));
      }))
      .addButton((button) => button.setButtonText(t("decideLater")).onClick(() => finish("cancel")));
    actions.settingEl.addClass("dvs-conflict-actions");
  });
}

export function showRemoteDeleteConflictModal(app: App, path: string, deviceName: string, deletedAt: number | null): Promise<RemoteDeleteConflictChoice> {
  return decisionModal<RemoteDeleteConflictChoice>(app, "cancel", (modal, finish) => {
    modal.titleEl.setText(t("deletedElsewhereEditedHere"));
    modal.contentEl.createDiv({ text: path, cls: "dvs-path-pill" });
    intro(modal.contentEl, t("thisFileWasDeletedOnBut", { deviceName, time: deletedAt ? ` (${new Date(deletedAt).toLocaleString()})` : "" }));
    const actions = new Setting(modal.contentEl)
      .addButton((button) => button.setButtonText(t("keepMyVersion")).setCta().onClick(() => finish("keep-local")))
      .addButton((button) => button.setButtonText(t("deleteItHereToo")).setWarning().onClick(() => finish("delete-local")))
      .addButton((button) => button.setButtonText(t("decideLater")).onClick(() => finish("cancel")));
    actions.settingEl.addClass("dvs-conflict-actions");
  });
}

// ---------------------------------------------------------------------------
// Moving the Google sign-in to another device
// ---------------------------------------------------------------------------

export class AuthExportModal extends Modal {
  private password = "";
  private confirmPassword = "";
  private qrEl!: HTMLElement;
  private errorEl!: HTMLElement;
  private generateBtn!: HTMLButtonElement;

  constructor(app: App, private auth: StoredAuth) {
    super(app);
  }

  onOpen() {
    const { contentEl } = this;
    this.modalEl.addClass("dvs-modal");
    this.titleEl.setText(t("signInOnAnotherDevice"));
    contentEl.empty();
    intro(contentEl, t("scanThisQrCodeWithThe"));
    const warning = contentEl.createDiv("dvs-callout is-warning");
    setIcon(warning.createSpan("dvs-callout-icon"), "shield-alert");
    warning.createDiv({ text: t("theCodeContainsYourGoogleAccess") });

    new Setting(contentEl)
      .setName(t("password"))
      .setDesc(t("youEnterItOnceOnThe"))
      .addText((text) => {
        text.inputEl.type = "password";
        text.setPlaceholder(t("atLeastCharacters", { limit: MIN_TRANSFER_PASSWORD })).onChange((value) => { this.password = value; });
      });
    new Setting(contentEl)
      .setName(t("repeatPassword"))
      .addText((text) => {
        text.inputEl.type = "password";
        text.setPlaceholder(t("repeatThePassword")).onChange((value) => { this.confirmPassword = value; });
      });
    this.errorEl = contentEl.createEl("p", { cls: "dvs-error-text" });
    new Setting(contentEl).addButton((button) => {
      this.generateBtn = button.buttonEl;
      button.setButtonText(t("showQrCode")).setCta().onClick(() => void this.generate());
    });
    this.qrEl = contentEl.createDiv("dvs-qr-container");
  }

  private async generate() {
    this.errorEl.setText("");
    if (this.password.length < MIN_TRANSFER_PASSWORD) {
      this.errorEl.setText(t("useAPasswordOfAtLeast", { limit: MIN_TRANSFER_PASSWORD }));
      return;
    }
    if (this.password !== this.confirmPassword) {
      this.errorEl.setText(t("thePasswordsDoNotMatch"));
      return;
    }
    this.generateBtn.disabled = true;
    this.generateBtn.textContent = t("generating");
    try {
      const link = buildTransferUrl(await encryptAuth(this.auth, this.password));
      const qrDataUrl = await generateQRCodeDataUrl(link);
      this.qrEl.empty();
      this.qrEl.createEl("img", { attr: { alt: t("qrCodeForSigningInOn"), src: qrDataUrl }, cls: "dvs-qr" });
      this.qrEl.createEl("p", {
        text: t("scanItOnTheOtherDevice"),
        cls: "dvs-muted"
      });
      this.qrEl.createEl("p", {
        text: t("doesTheCameraOnlySearchThe"),
        cls: "dvs-muted"
      });
      this.qrEl.createEl("button", { text: t("copySignInLink"), cls: "mod-cta" }).addEventListener("click", () => void copySignInLink(link));
    } catch (error) {
      this.errorEl.setText(explainError(error));
    } finally {
      this.generateBtn.disabled = false;
      this.generateBtn.textContent = t("showQrCode");
    }
  }

  onClose() {
    this.contentEl.empty();
  }
}

async function copySignInLink(link: string) {
  try {
    await navigator.clipboard.writeText(link);
    new Notice(t("signInLinkCopiedSendThe"));
  } catch {
    new Notice(t("couldNotCopyTheLink"));
  }
}

export function showAuthImportModal(app: App, payload: EncryptedPayload): Promise<StoredAuth | null> {
  return decisionModal<StoredAuth | null>(app, null, (modal, finish) => {
    modal.titleEl.setText(t("signInWithACodeFrom"));
    intro(modal.contentEl, t("enterThePasswordYouChoseOn"));
    let password = "";
    const errorEl = modal.contentEl.createEl("p", { cls: "dvs-error-text" });
    let importBtn!: HTMLButtonElement;
    new Setting(modal.contentEl)
      .setName(t("password"))
      .addText((text) => {
        text.inputEl.type = "password";
        text.setPlaceholder(t("password")).onChange((value) => { password = value; });
        text.inputEl.addEventListener("keydown", (event) => { if (event.key === "Enter") importBtn.click(); });
      });
    new Setting(modal.contentEl)
      .addButton((button) => {
        importBtn = button.buttonEl;
        button.setButtonText(t("signIn")).setCta().onClick(async () => {
          errorEl.setText("");
          if (!password) {
            errorEl.setText(t("enterThePassword"));
            return;
          }
          importBtn.disabled = true;
          importBtn.textContent = t("checking");
          try {
            finish(await decryptAuth(payload, password));
          } catch (error) {
            errorEl.setText(explainError(error));
            importBtn.disabled = false;
            importBtn.textContent = t("signIn");
          }
        });
      })
      .addButton((button) => button.setButtonText(t("cancel")).onClick(() => finish(null)));
  });
}

// ---------------------------------------------------------------------------
// Backups
// ---------------------------------------------------------------------------

export type BackupRestoreChoice = { type: "all" } | { type: "file"; path: string };

export function showBackupRestoreModal(
  app: App,
  backup: BackupMeta,
  data: BackupData,
  downloadFile: (fileId: string) => Promise<ArrayBuffer>
): Promise<BackupRestoreChoice | null> {
  return decisionModal<BackupRestoreChoice | null>(app, null, (modal, finish) => {
    modal.titleEl.setText(backup.label ? t("backup", { label: backup.label }) : t("backup2"));
    modal.contentEl.createDiv({ text: `${new Date(backup.createdAt).toLocaleString()} · ${backup.deviceName}`, cls: "dvs-muted" });
    intro(modal.contentEl, backup.kind === "manual"
      ? t("aFullCopyOfFilesRestoring", { changedCount: backup.changedCount })
      : t("changedAndDeletedFilesWereSaved", { changedCount: backup.changedCount, deletedCount: backup.deletedCount }));
    const hasSnapshotFiles = data.snapshotFiles === true || backup.folderId !== undefined;
    if (!hasSnapshotFiles) {
      modal.contentEl.createEl("p", {
        text: t("thisIsAnOlderBackupFormat"),
        cls: "dvs-diff-meta"
      });
    }

    const changedPaths = Object.keys(data.changedFiles).sort();
    const deletedPaths = [...data.deletedPaths].sort();
    const allPaths = [...changedPaths, ...deletedPaths];
    const search = modal.contentEl.createEl("input", { type: "search", placeholder: t("filterFiles"), cls: "dvs-search" });
    const listEl = modal.contentEl.createDiv("dvs-file-list");

    const renderList = () => {
      listEl.empty();
      const query = search.value.toLowerCase();
      for (const path of allPaths.filter((item) => item.toLowerCase().includes(query))) {
        const isDeleted = deletedPaths.includes(path);
        const row = listEl.createDiv("dvs-backup-row");
        const header = row.createDiv("dvs-backup-row-header");
        header.createSpan({
          text: (isDeleted ? "✕ " : "~ ") + path,
          cls: isDeleted ? "dvs-path-deleted" : "dvs-path-changed"
        });
        if (!isDeleted && isLikelyTextPath(path)) {
          const toggle = header.createEl("button", { text: t("compare"), cls: "dvs-small-button" });
          const diffEl = row.createDiv("dvs-diff");
          diffEl.addClass("dvs-hidden");
          let loaded = false;
          toggle.addEventListener("click", () => {
            void (async () => {
              if (loaded) {
                const visible = !diffEl.hasClass("dvs-hidden");
                diffEl.toggleClass("dvs-hidden", visible);
                toggle.textContent = visible ? t("compare") : t("hide");
                return;
              }
              loaded = true;
              toggle.textContent = t("loading");
              toggle.disabled = true;
              try {
                const entry = data.changedFiles[path];
                const backupText = new TextDecoder().decode(await downloadFile(entry.driveFileId));
                const localFile = app.vault.getAbstractFileByPath(path);
                const localText = localFile instanceof TFile ? await app.vault.read(localFile) : undefined;
                diffEl.empty();
                renderDiff(diffEl, backupText, localText, hasSnapshotFiles);
              } catch (error) {
                diffEl.setText(explainError(error));
              }
              toggle.textContent = t("hide");
              toggle.disabled = false;
              diffEl.removeClass("dvs-hidden");
            })();
          });
        }
        if (!isDeleted) {
          const restoreFile = header.createEl("button", { text: t("restore"), cls: "dvs-small-button" });
          restoreFile.addEventListener("click", () => finish({ type: "file", path }));
        }
      }
    };
    search.addEventListener("input", renderList);
    renderList();

    new Setting(modal.contentEl)
      .addButton((button) => button.setButtonText(backup.kind === "manual" ? t("restoreAllFiles") : t("restoreAllChangedFiles")).setWarning().onClick(() => finish({ type: "all" })))
      .addButton((button) => button.setButtonText(t("cancel")).onClick(() => finish(null)));
  });
}

export function requestManualBackupName(app: App): Promise<string | null> {
  return decisionModal<string | null>(app, null, (modal, finish) => {
    let value = t("backup3", { time: new Date().toLocaleString() });
    modal.titleEl.setText(t("createAFullBackup"));
    intro(modal.contentEl, t("uploadsACompleteCopyOfThis"));
    new Setting(modal.contentEl)
      .setName(t("name"))
      .addText((text) => text.setValue(value).onChange((next) => { value = next; }));
    new Setting(modal.contentEl)
      .addButton((button) => button.setButtonText(t("createBackup")).setCta().onClick(() => {
        const trimmed = value.trim();
        if (trimmed) finish(trimmed);
      }))
      .addButton((button) => button.setButtonText(t("cancel")).onClick(() => finish(null)));
  });
}

function isLikelyTextPath(path: string): boolean {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return ["md", "txt", "json", "yaml", "yml", "csv", "css", "js", "ts", "html", "xml", "canvas"].includes(ext);
}

// ---------------------------------------------------------------------------
// Text diff
// ---------------------------------------------------------------------------

const MAX_DIFF_LINES = 300;

function renderDiff(container: HTMLElement, backupText: string, localText?: string, hasSnapshotFiles = true, caption?: string) {
  container.createEl("p", {
    text: caption ?? (localText === undefined ? t("theBackedUpVersionTheFile") : t("theBackedUpVersionComparedWith")),
    cls: "dvs-diff-meta"
  });
  const backupLines = backupText.split("\n");
  const localLines = localText?.split("\n") ?? [];
  const pre = container.createEl("pre", { cls: "dvs-diff-pre" });
  if (localText === undefined) {
    renderTextSnapshot(pre, backupLines);
    return;
  }
  if (backupText === localText) {
    pre.createSpan({
      text: hasSnapshotFiles ? t("noDifferences") : t("thisOlderBackupPointsToThe"),
      cls: "dvs-diff-meta"
    });
    return;
  }
  let count = 0;
  for (const op of diffLines(backupLines, localLines)) {
    if (count >= MAX_DIFF_LINES) {
      pre.createSpan({ text: t("comparisonTruncated"), cls: "dvs-diff-meta" });
      break;
    }
    const prefix = op.type === "remove" ? "- " : op.type === "add" ? "+ " : "  ";
    pre.createSpan({ text: `${prefix}${formatDiffLine(op.line)}\n`, cls: `dvs-diff-${op.type}` });
    count++;
  }
}

function renderTextSnapshot(pre: HTMLElement, lines: string[]) {
  for (let i = 0; i < Math.min(lines.length, MAX_DIFF_LINES); i++) {
    pre.createSpan({ text: `- ${formatDiffLine(lines[i])}\n`, cls: "dvs-diff-remove" });
  }
  if (lines.length > MAX_DIFF_LINES) pre.createSpan({ text: t("truncated"), cls: "dvs-diff-meta" });
}

/** Keeps real spaces on phones, where long lines have to wrap at word boundaries. */
function formatDiffLine(line: string): string {
  if (line.length === 0) return "␀";
  return line.replace(/\r/g, "␍").replace(/\t/g, "⇥").replace(/ /g, Platform.isPhone ? " " : "·");
}

type DiffOp = { type: "ctx" | "add" | "remove"; line: string };

function diffLines(a: string[], b: string[]): DiffOp[] {
  const lcs = computeLcs(a, b);
  const ops: DiffOp[] = [];
  let ai = 0, bi = 0, li = 0;
  while (ai < a.length || bi < b.length) {
    if (li < lcs.length && ai === lcs[li][0] && bi === lcs[li][1]) {
      ops.push({ type: "ctx", line: a[ai] });
      ai++; bi++; li++;
    } else if (bi < b.length && (li >= lcs.length || bi < lcs[li][1])) {
      ops.push({ type: "add", line: b[bi++] });
    } else {
      ops.push({ type: "remove", line: a[ai++] });
    }
  }
  return ops;
}

function computeLcs(a: string[], b: string[]): [number, number][] {
  const m = a.length, n = b.length;
  if (m === 0 || n === 0) return [];
  // Cap to avoid O(m·n) memory on huge files; the diff then shows full replace.
  if (m * n > 40000) return [];
  const dp: number[][] = Array.from({ length: m + 1 }, (): number[] => Array<number>(n + 1).fill(0));
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  }
  const result: [number, number][] = [];
  let i = m, j = n;
  while (i > 0 && j > 0) {
    if (a[i - 1] === b[j - 1]) { result.push([i - 1, j - 1]); i--; j--; }
    else if (dp[i - 1][j] > dp[i][j - 1]) i--;
    else j--;
  }
  return result.reverse();
}
