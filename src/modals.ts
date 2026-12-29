import { App, ButtonComponent, Modal, Notice, Platform, Setting, TFile, setIcon } from "obsidian";
import { BrowserFlowSession, DeviceFlowSession } from "./auth";
import { EncryptedPayload, MIN_TRANSFER_PASSWORD, buildTransferUrl, decryptAuth, encryptAuth, generateQRCodeDataUrl } from "./authTransfer";
import { explainError } from "./errors";
import { isNetworkError } from "./googleRequest";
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

/** Red button. Obsidian has a method for it only since 1.13; before that the class does the same. */
export function destructive(button: ButtonComponent): ButtonComponent {
  const styled = button as unknown as { setDestructive?: () => void };
  if (typeof styled.setDestructive === "function") styled.setDestructive();
  else button.buttonEl.addClass("mod-warning");
  return button;
}

let nextId = 0;
function idOf(element: HTMLElement): string {
  return element.id ||= `dvs-id-${nextId += 1}`;
}

/** Names a field for screen readers with the text next to it. */
export function labelledBy(field: HTMLElement, label: HTMLElement): void {
  field.setAttribute("aria-labelledby", idOf(label));
}

function warningCallout(container: HTMLElement, icon = "alert-triangle"): HTMLElement {
  const callout = container.createDiv("dvs-callout is-warning");
  setIcon(callout.createSpan("dvs-callout-icon"), icon);
  return callout.createDiv();
}

/** One answer of a dialog: what it is called and what will happen. */
function choiceCard(container: HTMLElement, icon: string, title: string, description: string, onPick: () => void, kind: "main" | "danger" | "" = ""): void {
  const card = container.createEl("button", { cls: "dvs-choice-card" });
  if (kind) card.addClass(`is-${kind}`);
  setIcon(card.createSpan("dvs-choice-icon"), icon);
  const text = card.createSpan("dvs-choice-text");
  text.createSpan({ cls: "dvs-choice-title", text: title });
  text.createSpan({ cls: "dvs-choice-desc", text: description });
  card.addEventListener("click", onPick);
}

/** Drawing thousands of rows at once freezes a phone, so long lists grow on request. */
const ROWS_PER_PAGE = 200;

function renderInPages<T>(list: HTMLElement, items: T[], renderRow: (item: T) => void): void {
  list.empty();
  list.scrollTop = 0;
  let shown = 0;
  const addPage = () => {
    for (const item of items.slice(shown, shown + ROWS_PER_PAGE)) renderRow(item);
    shown = Math.min(items.length, shown + ROWS_PER_PAGE);
    if (shown >= items.length) return;
    const more = list.createEl("button", { cls: "dvs-more", text: t("showMore", { count: items.length - shown }) });
    more.addEventListener("click", () => {
      const last = more.previousElementSibling;
      more.remove();
      addPage();
      last?.nextElementSibling?.querySelector<HTMLElement>("input, button, [tabindex]")?.focus();
    });
  };
  addPage();
}

/** Renders a searchable list with "Select all / none" and one toggle per entry. */
function selectableList<T>(
  container: HTMLElement,
  items: T[],
  selected: Set<string>,
  keyOf: (item: T) => string,
  labelOf: (item: T) => string,
  descOf?: (item: T) => string,
  onChange: () => void = () => {}
): void {
  const toolbar = container.createDiv("dvs-list-toolbar");
  const search = toolbar.createEl("input", { type: "search", placeholder: t("filterFiles"), cls: "dvs-search" });
  const selectAll = toolbar.createEl("button", { text: t("selectAll") });
  const selectNone = toolbar.createEl("button", { text: t("selectNone") });
  const counter = container.createDiv({ cls: "dvs-list-counter", attr: { role: "status" } });
  const list = container.createDiv("dvs-file-list");
  const visible = () => {
    const query = search.value.toLowerCase();
    return items.filter((item) => labelOf(item).toLowerCase().includes(query));
  };
  const changed = () => {
    counter.setText(t("ofSelected", { count: selected.size, count2: items.length }));
    onChange();
  };
  const render = () => {
    changed();
    const found = visible();
    renderInPages(list, found, (item) => {
      const setting = new Setting(list).setName(labelOf(item));
      if (descOf) setting.setDesc(descOf(item));
      setting.addToggle((toggle) => {
        toggle.setValue(selected.has(keyOf(item))).onChange((value) => {
          if (value) selected.add(keyOf(item));
          else selected.delete(keyOf(item));
          changed();
        });
        labelledBy(toggle.toggleEl.querySelector("input") ?? toggle.toggleEl, setting.nameEl);
      });
    });
    if (found.length === 0) list.createDiv({ cls: "dvs-empty", text: t("nothingFound") });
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

/** The sign-in did not work: what happened and one way on, without the old code and instructions. */
function renderSignInFailure(modal: Modal, error: unknown, note: string, retryLabel: string, retry: (onStarted: () => void) => Promise<void>) {
  const { contentEl } = modal;
  if (!contentEl.isConnected) {
    new Notice(explainError(error));
    return;
  }
  contentEl.empty();
  const reason = isNetworkError(error) ? t("signInHasNoConnection") : explainError(error);
  const callout = warningCallout(contentEl);
  callout.setAttribute("role", "alert");
  callout.setText([t("signInNotFinished"), reason, note].filter(Boolean).join(" "));
  new Setting(contentEl)
    .addButton((button) => button.setButtonText(retryLabel).setCta().onClick(() => {
      button.setDisabled(true);
      void retry(() => modal.close()).catch((next) => renderSignInFailure(modal, next, note, retryLabel, retry));
    }))
    .addButton((button) => button.setButtonText(t("close")).onClick(() => modal.close()));
}

export class DeviceFlowModal extends Modal {
  private timerId?: number;
  private countdownEl!: HTMLElement;
  private readonly openedAt = Date.now();

  constructor(app: App, private session: DeviceFlowSession, private retry: (onStarted: () => void) => Promise<void>) {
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
    const statusEl = contentEl.createDiv("dvs-waiting");
    const spinner = statusEl.createSpan("dvs-spinner");
    setIcon(spinner, "loader");
    statusEl.createSpan({ text: t("waitingForGoogle") });

    new Setting(contentEl)
      .addButton((button) => button.setButtonText(t("openGoogleSignInPage")).setCta().onClick(() => window.open(verificationUrl, "_blank")))
      .addButton((button) => button.setButtonText(t("cancel")).onClick(() => {
        this.session.cancel();
        this.close();
      }));
    this.timerId = window.setInterval(() => this.renderCountdown(), 1000);
    this.renderCountdown();
    this.session.done.then(() => this.close()).catch((error) => {
      if (this.timerId !== undefined) window.clearInterval(this.timerId);
      if (contentEl.isConnected) renderSignInFailure(this, error, t("thisCodeNoLongerWorks"), t("getANewCode"), this.retry);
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
  constructor(app: App, private session: BrowserFlowSession, private retry: (onStarted: () => void) => Promise<void>) {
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
    const statusEl = contentEl.createDiv("dvs-waiting");
    const spinner = statusEl.createSpan("dvs-spinner");
    setIcon(spinner, "loader");
    statusEl.createSpan({ text: t("waitingForGoogle") });
    new Setting(contentEl)
      .addButton((button) => button.setButtonText(t("openTheSignInPageAgain")).setCta().onClick(() => window.open(this.session.authUrl, "_blank")))
      .addButton((button) => button.setButtonText(t("cancel")).onClick(() => {
        this.session.cancel();
        this.close();
      }));
    this.session.done.then(() => this.close()).catch((error) => {
      if (contentEl.isConnected) renderSignInFailure(this, error, "", t("tryAgain"), this.retry);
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
    this.titleEl.setText(t("deleteFilesQuestion", { count: this.deletions.length }));
    contentEl.empty();
    const localCount = this.deletions.filter((item) => item.direction === "local").length;
    const remoteCount = this.deletions.length - localCount;
    intro(contentEl, t("thisSyncWouldDeleteFilesOf", { percent: Number(this.percent.toFixed(1)) }));
    const summary = contentEl.createEl("ul", { cls: "dvs-bullets" });
    if (localCount > 0) summary.createEl("li", { text: t("onThisDeviceTheyGoTo", { localCount }) });
    if (remoteCount > 0) summary.createEl("li", { text: t("inGoogleDriveMarkedAsDeleted", { remoteCount }) });
    // Created here so that the list can update it; the footer comes after the list.
    let deleteButton: ButtonComponent | undefined;
    const updateDelete = () => deleteButton?.setButtonText(t("deleteSelected", { count: this.selected.size })).setDisabled(this.selected.size === 0);
    selectableList(
      contentEl,
      this.deletions,
      this.selected,
      deletionKey,
      (item) => item.path,
      (item) => item.direction === "local" ? t("deleteOnThisDevice") : t("deleteInGoogleDrive"),
      updateDelete
    );
    new Setting(contentEl)
      .addButton((button) => button.setButtonText(t("keepAllFiles")).setCta().onClick(() => this.settle([])))
      .addButton((button) => {
        deleteButton = destructive(button).onClick(() => {
          this.settle(this.deletions.filter((item) => this.selected.has(deletionKey(item))));
        });
        updateDelete();
      })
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

/** Rows drawn at most; a phone cannot scroll through thousands of them comfortably anyway. */
const MAX_PROGRESS_ROWS = 300;

type ProgressParts = {
  icon: HTMLElement; headline: HTMLElement; percent: HTMLElement; bar: HTMLElement; fill: HTMLElement; meta: HTMLElement;
  stages: HTMLElement; counters: HTMLElement; tabs: Map<ProgressFilter, HTMLElement>; list: HTMLElement; empty: HTMLElement; footer: HTMLElement;
  announcer: HTMLElement;
};

/** Built once; later only the parts that changed are touched, so the focus and the scroll position stay where they are. */
export class SyncProgressModal extends Modal {
  private state: SyncProgressState;
  /** Undefined until the user picks a tab: then a run that ended with errors opens on them. */
  private chosenFilter?: ProgressFilter;
  private renderQueued = false;
  private tickTimer?: number;
  private parts?: ProgressParts;
  private rows = new Map<SyncProgressItem, { el: HTMLElement; key: string }>();
  private drawn = new Map<string, string>();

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
    this.parts = undefined;
    this.rows.clear();
    this.drawn.clear();
    this.onCloseCallback();
  }

  /** Re-renders at most once per animation frame, so fast syncs do not flood the UI. */
  render(state: SyncProgressState) {
    this.state = state;
    if (this.renderQueued) return;
    this.renderQueued = true;
    window.requestAnimationFrame(() => {
      this.renderQueued = false;
      if (this.contentEl.isConnected) this.renderNow();
    });
  }

  /** Runs `draw` only when what it shows has changed. */
  private when(part: string, key: string, draw: () => void) {
    if (this.drawn.get(part) === key) return;
    this.drawn.set(part, key);
    draw();
  }

  private renderNow() {
    const state = this.state;
    const title = progressTitle(state);
    this.when("title", title, () => this.titleEl.setText(title));
    if (!state.startedAt) {
      this.when("idle", "", () => {
        intro(this.contentEl, t("noSyncHasRunSinceObsidian"));
        new Setting(this.contentEl).addButton((button) => button.setButtonText(t("close")).setCta().onClick(() => this.close()));
      });
      return;
    }
    const parts = this.parts ??= this.build();
    this.renderHeader(parts, state);
    this.renderStages(parts.stages, state);
    this.renderCounters(parts.counters, state);
    this.renderActivity(parts, state);
    this.renderFooter(parts.footer, state);
    const news = state.active ? STAGE_LABELS[state.stage] : `${title}. ${finishedText(state)}`;
    this.when("announcer", news, () => parts.announcer.setText(news));
  }

  private build(): ProgressParts {
    const { contentEl } = this;
    contentEl.empty();
    this.drawn.delete("idle");
    const header = contentEl.createDiv("dvs-progress-header");
    const top = header.createDiv("dvs-progress-top");
    const icon = top.createSpan("dvs-progress-status-icon");
    const headline = top.createSpan("dvs-progress-headline");
    const percent = top.createSpan("dvs-progress-percent");
    const bar = header.createDiv({ cls: "dvs-progress-bar", attr: { role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100" } });
    bar.setAttribute("aria-labelledby", idOf(this.titleEl));
    const fill = bar.createDiv("dvs-progress-bar-fill");
    const meta = header.createDiv("dvs-progress-meta");
    const stages = contentEl.createEl("ol", { cls: "dvs-stage-list" });
    const counters = contentEl.createDiv("dvs-counters");
    const tabsEl = contentEl.createDiv({ cls: "dvs-tabs", attr: { role: "tablist" } });
    const tabs = new Map<ProgressFilter, HTMLElement>();
    for (const key of ["all", "active", "errors"] as const) {
      const tab = tabsEl.createEl("button", { cls: "dvs-tab", attr: { role: "tab" } });
      tab.addEventListener("click", () => {
        this.chosenFilter = key;
        this.renderNow();
      });
      tabs.set(key, tab);
    }
    tabsEl.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
      const order = [...tabs.values()];
      const next = order[(order.findIndex((tab) => tab === event.target) + (event.key === "ArrowRight" ? 1 : order.length - 1)) % order.length];
      next.focus();
      next.click();
    });
    const list = contentEl.createDiv({ cls: "dvs-activity-list", attr: { role: "tabpanel" } });
    const empty = contentEl.createDiv("dvs-empty");
    const footer = contentEl.createDiv("dvs-progress-footer");
    const announcer = contentEl.createDiv({ cls: "dvs-sr-only", attr: { role: "status" } });
    return { icon, headline, percent, bar, fill, meta, stages, counters, tabs, list, empty, footer, announcer };
  }

  private renderHeader(parts: ProgressParts, state: SyncProgressState) {
    const percent = progressPercent(state);
    const indeterminate = isIndeterminate(state);
    const outcome = state.active ? "running" : state.error ? "stopped" : state.counts.error > 0 ? "partial" : "done";
    this.when("outcome", outcome, () => {
      parts.icon.className = `dvs-progress-status-icon ${{ running: "dvs-spin", stopped: "dvs-error-text", partial: "dvs-warning-text", done: "dvs-success-text" }[outcome]}`;
      setIcon(parts.icon, { running: "refresh-cw", stopped: "alert-circle", partial: "alert-triangle", done: "check-circle" }[outcome]);
      parts.headline.toggleClass("is-wrapping", outcome === "partial" || outcome === "stopped");
      parts.bar.toggleClass("is-error", outcome === "stopped");
      parts.bar.toggleClass("is-partial", outcome === "partial");
      parts.bar.toggleClass("is-done", outcome === "done");
    });
    parts.headline.setText(state.active ? state.stageDetail || t("working") : finishedText(state));
    parts.percent.setText(indeterminate || outcome === "partial" ? "" : `${percent}%`);
    parts.bar.toggleClass("is-indeterminate", indeterminate);
    if (indeterminate) parts.bar.removeAttribute("aria-valuenow");
    else parts.bar.setAttribute("aria-valuenow", String(percent));
    parts.fill.setCssProps({ "--dvs-progress": `${indeterminate ? 100 : percent}%` });

    const lines: string[] = [];
    if (state.total > 0 && outcome !== "partial") lines.push(t("ofDone", { completed: state.completed, total: state.total }));
    else if (state.active && state.stage === "scanning" && state.stageTotal > 0) lines.push(t("ofFilesChecked", { stageCompleted: state.stageCompleted, stageTotal: state.stageTotal }));
    const time = formatDuration((state.active ? Date.now() : state.finishedAt ?? Date.now()) - (state.startedAt ?? Date.now()));
    lines.push(state.active ? t("runningFor", { time }) : t("took", { time }));
    const remaining = estimateRemainingMs(state);
    if (remaining !== undefined) lines.push(t("aboutLeft", { time: formatDuration(remaining) }));
    this.when("meta", lines.join("|"), () => {
      parts.meta.empty();
      for (const line of lines) parts.meta.createSpan({ text: line });
    });
  }

  private renderStages(list: HTMLElement, state: SyncProgressState) {
    const partial = !state.active && !state.error && state.counts.error > 0;
    list.toggleClass("dvs-hidden", partial);
    const countable = state.stage === "scanning" || state.stage === "transferring" || state.stage === "backup";
    const detail = state.active && state.stageTotal > 0 && countable ? `${state.stageCompleted} / ${state.stageTotal}` : "";
    this.when("stages", [state.stages.join(), state.stage, state.active, !!state.error, detail].join("|"), () => {
      list.empty();
      const currentIndex = state.stages.indexOf(state.stage);
      state.stages.forEach((stage, index) => {
        const done = !state.active ? (!state.error || index < currentIndex) : index < currentIndex;
        const current = index === currentIndex && state.active;
        const failed = !state.active && !!state.error && index === currentIndex;
        const row = list.createEl("li", { cls: "dvs-stage" });
        row.toggleClass("is-done", done && !failed);
        row.toggleClass("is-current", current);
        row.toggleClass("is-failed", failed);
        if (current) row.setAttribute("aria-current", "step");
        const icon = row.createSpan("dvs-stage-icon");
        setIcon(icon, failed ? "x-circle" : done ? "check-circle-2" : current ? "loader" : "circle");
        if (current) icon.addClass("dvs-spin");
        const text = row.createDiv("dvs-stage-text");
        text.createDiv({ cls: "dvs-stage-name", text: STAGE_LABELS[stage] });
        if (current && detail) text.createDiv({ cls: "dvs-stage-detail", text: detail });
      });
    });
  }

  private renderCounters(row: HTMLElement, state: SyncProgressState) {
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
    this.when("counters", chips.map(([, , value]) => value).join(), () => {
      row.empty();
      for (const [icon, label, value] of chips) {
        if (value === 0) continue;
        const chip = row.createDiv("dvs-chip");
        if (icon === "alert-circle") chip.addClass("is-error");
        setIcon(chip.createSpan("dvs-chip-icon"), icon);
        chip.createSpan({ text: label(value) });
      }
      row.toggleClass("dvs-hidden", !row.hasChildNodes());
    });
  }

  private renderActivity(parts: ProgressParts, state: SyncProgressState) {
    const filter = this.chosenFilter ?? (!state.active && state.counts.error > 0 ? "errors" : "all");
    const errors = state.items.filter((item) => item.status === "error");
    const active = state.items.filter((item) => item.status === "active");
    const labels = {
      all: t("all", { count: state.items.length }),
      active: t("inProgress2", { activeCount: active.length }),
      errors: t("errors", { errors: errors.length })
    };
    for (const [key, tab] of parts.tabs) {
      this.when(`tab-${key}`, `${labels[key]}|${filter === key}`, () => {
        tab.setText(labels[key]);
        tab.toggleClass("is-active", filter === key);
        tab.setAttribute("aria-selected", String(filter === key));
        if (filter === key) parts.list.setAttribute("aria-labelledby", idOf(tab));
      });
    }

    const matching = filter === "all" ? state.items : filter === "active" ? active : errors;
    const items = matching.slice(0, MAX_PROGRESS_ROWS);
    const wanted = new Set(items);
    for (const [item, row] of this.rows) {
      if (wanted.has(item)) continue;
      row.el.remove();
      this.rows.delete(item);
    }
    items.forEach((item, index) => {
      const key = `${item.status}|${item.detail ?? ""}`;
      let row = this.rows.get(item);
      if (row?.key !== key) {
        row?.el.remove();
        row = { el: this.renderItem(parts.list, item), key };
        this.rows.set(item, row);
      }
      if (parts.list.children[index] !== row.el) parts.list.insertBefore(row.el, parts.list.children[index] ?? null);
    });
    const note = matching.length > items.length ? t("firstShown", { count: items.length })
      : items.length > 0 ? ""
      : filter === "errors" ? t("noErrors")
      : filter === "active" ? t("nothingIsTransferringRightNow")
      : state.active ? t("filesWillAppearHereAsSoon") : t("noFilesNeededToBeTransferred");
    parts.list.toggleClass("dvs-hidden", items.length === 0);
    parts.empty.setText(note);
    parts.empty.toggleClass("dvs-hidden", note === "");
  }

  private renderItem(list: HTMLElement, item: SyncProgressItem): HTMLElement {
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
      row.setAttribute("role", "button");
      row.setAttribute("tabindex", "0");
      const open = () => {
        this.close();
        void this.app.workspace.getLeaf(false).openFile(file);
      };
      row.addEventListener("click", open);
      row.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        open();
      });
    }
    return row;
  }

  private renderFooter(container: HTMLElement, state: SyncProgressState) {
    const openFailures = !state.active && state.counts.error > 0 ? this.actions.openFailures : undefined;
    this.when("footer", `${state.active}|${openFailures !== undefined}`, () => {
      const focused = container.contains(container.ownerDocument.activeElement);
      container.empty();
      const footer = new Setting(container);
      if (openFailures) {
        footer.addButton((button) => button.setButtonText(t("showFailedFiles")).setCta().onClick(() => {
          this.close();
          openFailures();
        }));
      }
      footer.addButton((button) => {
        button.setButtonText(state.active ? t("hideKeepsSyncing") : t("close")).onClick(() => this.close());
        if (!openFailures) button.setCta();
      });
      if (focused) container.querySelector("button")?.focus();
    });
  }
}

function progressTitle(state: SyncProgressState): string {
  const { operation } = state;
  if (state.active) return t("inProgress", { operation });
  if (!state.startedAt) return t("syncProgress");
  if (state.error) return t("stopped", { operation });
  const count = state.counts.error;
  if (count === 0) return t("finished", { operation });
  return operation === t("sync") ? t("syncedExcept", { count }) : t("finishedExcept", { operation, count });
}

function finishedText(state: SyncProgressState): string {
  if (state.error) return t("stopped2", { error: state.error });
  const errors = state.counts.error;
  if (errors === 0) return finishedHeadline(state);
  const { counts } = state;
  const done = counts.upload + counts.download + counts["delete-local"] + counts["delete-remote"] + counts.rename + counts.merge;
  const text = t("doneOf", { count: done, total: done + errors });
  return state.operation === t("sync") ? `${text} ${t("restIsTriedNextTime")}` : text;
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
    labelledBy(this.textArea, this.titleEl);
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
    const list = contentEl.createDiv("dvs-failure-list");
    renderInPages(list, failures, (failure) => {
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
    });
    new Setting(contentEl)
      .addButton((button) => button.setButtonText(t("retryNow")).setCta().onClick(() => {
        this.handlers.retry();
        this.close();
      }))
      .addButton((button) => button.setButtonText(t("copyAllErrors")).onClick(() => void copyToClipboard(buildFailureReport(failures), t("allErrorsCopiedTheyContainThe"))))
      .addButton((button) => button.setButtonText(t("clearList")).onClick(async () => {
        await this.handlers.clearAll();
        this.render();
      }));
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
      .addButton((button) => destructive(button).setButtonText(t("resetSyncState")).onClick(() => finish(true)))
      .addButton((button) => button.setButtonText(t("cancel")).onClick(() => finish(false)));
  });
}

export function confirmDangerAction(app: App, title: string, message: string, cta: string): Promise<boolean> {
  return decisionModal(app, false, (modal, finish) => {
    modal.titleEl.setText(title);
    warningCallout(modal.contentEl).setText(message);
    new Setting(modal.contentEl)
      .addButton((button) => destructive(button).setButtonText(cta).onClick(() => finish(true)))
      .addButton((button) => button.setButtonText(t("cancel")).onClick(() => finish(false)));
  });
}

export type DisconnectChoice = "everywhere" | "device";

export function chooseDisconnect(app: App): Promise<DisconnectChoice | null> {
  return decisionModal<DisconnectChoice | null>(app, null, (modal, finish) => {
    modal.titleEl.setText(t("disconnectGoogleDrive2"));
    intro(modal.contentEl, t("syncingStopsOnThisDeviceYour"));
    const choices = modal.contentEl.createDiv("dvs-choice-list");
    choiceCard(choices, "cloud-off", t("onlyThisDevice"), t("theSignInIsDeletedHere"), () => finish("device"), "main");
    choiceCard(choices, "shield-alert", t("allDevices"), t("theSignInStopsWorkingEverywhere"), () => finish("everywhere"), "danger");
    new Setting(modal.contentEl).addButton((button) => button.setButtonText(t("cancel")).onClick(() => finish(null)));
  });
}

/** Last look before a sign-in code connects this vault to a Google account. */
export function confirmAuthImport(app: App, account: string, current?: string): Promise<boolean> {
  return decisionModal(app, false, (modal, finish) => {
    const replaces = current !== undefined && current !== account;
    modal.titleEl.setText(replaces ? t("switchToAnotherGoogleAccount") : t("connectThisGoogleAccount"));
    const text = warningCallout(modal.contentEl, "shield-alert");
    text.createEl("p", { text: t("thisCodeSignsInTo", { account }) });
    if (replaces) text.createEl("p", { text: t("nowConnected", { current }) });
    text.createEl("p", { text: t("yourNotesWillBeStoredIn") });
    new Setting(modal.contentEl)
      .addButton((button) => {
        button.setButtonText(t("yesItIsMyAccount")).onClick(() => finish(true));
        if (replaces) destructive(button);
        else button.setCta();
      })
      .addButton((button) => button.setButtonText(t("cancel")).onClick(() => finish(false)));
  });
}

export function chooseInitialSyncDirection(app: App): Promise<InitialSyncDirection | null> {
  return decisionModal<InitialSyncDirection | null>(app, null, (modal, finish) => {
    modal.titleEl.setText(t("howShouldThisDeviceStartSyncing"));
    const step = 3;
    modal.contentEl.createDiv({ cls: "dvs-wizard-step", text: t("stepOf3", { step }) });
    intro(modal.contentEl, t("nothingIsChangedYetYouSee"));
    const choices = modal.contentEl.createDiv("dvs-choice-grid");
    choiceCard(choices, "cloud-download", t("downloadFromGoogleDrive"), t("theVaultAlreadySyncsOnAnother"), () => finish("cloud-to-local"));
    choiceCard(choices, "cloud-upload", t("uploadThisVault"), t("thisIsYourFirstDeviceAnd"), () => finish("local-to-cloud"));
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
      .addButton((button) => destructive(button).setButtonText(t("moveAllToTrash")).onClick(() => finish([])))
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
      .addButton((button) => destructive(button).setButtonText(t("moveSelectedToTrash")).onClick(() => {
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
    renderConflictPreview(modal.contentEl, details, deviceName);
    const diffButton = modal.contentEl.createEl("button", { text: t("showDifferences"), cls: "dvs-diff-toggle", attr: { "aria-expanded": "false" } });
    const diffEl = modal.contentEl.createDiv("dvs-diff dvs-hidden");
    diffButton.addEventListener("click", () => {
      const show = diffEl.hasClass("dvs-hidden");
      if (show && !diffEl.hasChildNodes()) renderDiff(diffEl, details.remoteText, details.localText, true, t("theirVersionComparedWithYours", { deviceName }));
      diffEl.toggleClass("dvs-hidden", !show);
      diffButton.setAttribute("aria-expanded", String(show));
      diffButton.setText(show ? t("hideDifferences") : t("showDifferences"));
    });
    const choices = modal.contentEl.createDiv("dvs-choice-list");
    choiceCard(choices, "copy", t("keepBoth"), t("keepBothWhy"), () => finish("keep-both"), "main");
    choiceCard(choices, "check-circle", t("keepMine"), t(details.backups ? "theirsGoesToBackup" : "theirsIsLost", { deviceName }), () => finish("keep-local"));
    choiceCard(choices, "download", t("keepTheirs", { deviceName }), t(details.backups ? "mineGoesToBackup" : "mineIsLost"), () => finish("keep-remote"));
    new Setting(modal.contentEl).addButton((button) => button.setButtonText(t("decideLater")).onClick(() => finish("cancel")));
  });
}

export function showRemoteDeleteConflictModal(app: App, path: string, deviceName: string, deletedAt: number | null, backups: boolean): Promise<RemoteDeleteConflictChoice> {
  return decisionModal<RemoteDeleteConflictChoice>(app, "cancel", (modal, finish) => {
    modal.titleEl.setText(t("deletedElsewhereEditedHere"));
    modal.contentEl.createDiv({ text: path, cls: "dvs-path-pill" });
    intro(modal.contentEl, t("thisFileWasDeletedOnBut", { deviceName, time: deletedAt ? ` (${new Date(deletedAt).toLocaleString()})` : "" }));
    const choices = modal.contentEl.createDiv("dvs-choice-list");
    choiceCard(choices, "check-circle", t("keepMyVersion"), t("keepMyVersionWhy"), () => finish("keep-local"), "main");
    choiceCard(choices, "trash-2", t("deleteItHereToo"), t(backups ? "goesToTrashAndBackup" : "goesToTrash"), () => finish("delete-local"), "danger");
    new Setting(modal.contentEl).addButton((button) => button.setButtonText(t("decideLater")).onClick(() => finish("cancel")));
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
    warningCallout(contentEl, "shield-alert").setText(t("theCodeContainsYourGoogleAccess"));

    const submitOnEnter = (field: HTMLElement) => field.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !this.generateBtn.disabled) void this.generate();
    });
    const passwordSetting = new Setting(contentEl)
      .setName(t("password"))
      .setDesc(t("youEnterItOnceOnThe"));
    passwordSetting.addText((text) => {
        text.inputEl.type = "password";
        labelledBy(text.inputEl, passwordSetting.nameEl);
        submitOnEnter(text.inputEl);
        text.setPlaceholder(t("atLeastCharacters", { limit: MIN_TRANSFER_PASSWORD })).onChange((value) => { this.password = value; });
      });
    const repeatSetting = new Setting(contentEl).setName(t("repeatPassword"));
    repeatSetting.addText((text) => {
        text.inputEl.type = "password";
        labelledBy(text.inputEl, repeatSetting.nameEl);
        submitOnEnter(text.inputEl);
        text.setPlaceholder(t("repeatThePassword")).onChange((value) => { this.confirmPassword = value; });
      });
    this.errorEl = contentEl.createEl("p", { cls: "dvs-error-text", attr: { role: "alert" } });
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
    const errorEl = modal.contentEl.createEl("p", { cls: "dvs-error-text", attr: { role: "alert" } });
    let importBtn!: HTMLButtonElement;
    const passwordSetting = new Setting(modal.contentEl).setName(t("password"));
    passwordSetting.addText((text) => {
        text.inputEl.type = "password";
        labelledBy(text.inputEl, passwordSetting.nameEl);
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
    const deletedPaths = new Set([...data.deletedPaths].sort());
    const allPaths = [...changedPaths, ...deletedPaths];
    const search = modal.contentEl.createEl("input", { type: "search", placeholder: t("filterFiles"), cls: "dvs-search" });
    const listEl = modal.contentEl.createDiv("dvs-file-list");

    const renderList = () => {
      const query = search.value.toLowerCase();
      const found = allPaths.filter((item) => item.toLowerCase().includes(query));
      renderInPages(listEl, found, (path) => {
        const isDeleted = deletedPaths.has(path);
        const row = listEl.createDiv("dvs-backup-row");
        const header = row.createDiv("dvs-backup-row-header");
        const name = header.createSpan({ text: path });
        if (isDeleted) name.createSpan({ cls: "dvs-tag", text: t("deletedTag") });
        else if (backup.kind !== "manual") name.createSpan({ cls: "dvs-tag", text: t("changedTag") });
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
      });
      if (found.length === 0) listEl.createDiv({ cls: "dvs-empty", text: t("nothingFound") });
    };
    search.addEventListener("input", renderList);
    renderList();

    new Setting(modal.contentEl)
      .addButton((button) => destructive(button).setButtonText(backup.kind === "manual" ? t("restoreAllFiles") : t("restoreAllChangedFiles")).onClick(() => finish({ type: "all" })))
      .addButton((button) => button.setButtonText(t("cancel")).onClick(() => finish(null)));
  });
}

export function requestManualBackupName(app: App): Promise<string | null> {
  return decisionModal<string | null>(app, null, (modal, finish) => {
    let value = t("backup3", { time: new Date().toLocaleString() });
    modal.titleEl.setText(t("createAFullBackup"));
    intro(modal.contentEl, t("uploadsACompleteCopyOfThis"));
    const create = () => {
      const trimmed = value.trim();
      if (trimmed) finish(trimmed);
    };
    const nameSetting = new Setting(modal.contentEl).setName(t("name"));
    nameSetting.addText((text) => {
      text.setValue(value).onChange((next) => { value = next; });
      labelledBy(text.inputEl, nameSetting.nameEl);
      text.inputEl.addEventListener("keydown", (event) => { if (event.key === "Enter") create(); });
    });
    new Setting(modal.contentEl)
      .addButton((button) => button.setButtonText(t("createBackup")).setCta().onClick(create))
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
  const ops = diffLines(backupLines, localLines);
  // Far from any change the text is the same: only its place is marked, so changes deep in a long note stay visible.
  const near = nearChanges(ops);
  for (let index = 0; index < ops.length; index += 1) {
    const op = ops[index];
    if (!near[index]) {
      if (index === 0 || near[index - 1]) pre.createSpan({ text: "⋯\n", cls: "dvs-diff-meta" });
      continue;
    }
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

const CONTEXT_LINES = 3;

function nearChanges(ops: DiffOp[]): boolean[] {
  const near = Array<boolean>(ops.length).fill(false);
  ops.forEach((op, index) => {
    if (op.type === "ctx") return;
    for (let i = Math.max(0, index - CONTEXT_LINES); i <= Math.min(ops.length - 1, index + CONTEXT_LINES); i += 1) near[i] = true;
  });
  return near;
}

const PREVIEW_LINES = 3;

/** The first changed lines of both versions, named by device, so most conflicts can be decided at a glance. */
function renderConflictPreview(container: HTMLElement, details: ManualConflictDetails, deviceName: string) {
  const ops = diffLines(details.remoteText.split("\n"), details.localText.split("\n"));
  const box = container.createDiv("dvs-preview");
  const side = (name: string, type: DiffOp["type"]) => {
    const lines = ops.filter((op) => op.type === type && op.line.trim() !== "").map((op) => op.line.trim());
    const block = box.createDiv("dvs-preview-side");
    block.createDiv({ cls: "dvs-preview-name", text: name });
    if (lines.length === 0) block.createDiv({ cls: "dvs-muted", text: t("nothingExtraHere") });
    for (const line of lines.slice(0, PREVIEW_LINES)) block.createDiv({ cls: "dvs-preview-line", text: line });
    if (lines.length > PREVIEW_LINES) block.createDiv({ cls: "dvs-muted", text: t("moreLines", { count: lines.length - PREVIEW_LINES }) });
  };
  side(t("onlyHere"), "add");
  side(t("onlyThere", { deviceName }), "remove");
}

/** Keeps real spaces on phones, where long lines have to wrap at word boundaries. */
function formatDiffLine(line: string): string {
  if (line.length === 0) return "␀";
  return line.replace(/\r/g, "␍").replace(/\t/g, "⇥").replace(/ /g, Platform.isPhone ? " " : "·");
}

type DiffOp = { type: "ctx" | "add" | "remove"; line: string };

export function diffLines(a: string[], b: string[]): DiffOp[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const same = (line: string): DiffOp => ({ type: "ctx", line });
  return [...a.slice(0, start).map(same), ...diffChangedPart(a.slice(start, endA), b.slice(start, endB)), ...a.slice(endA).map(same)];
}

function diffChangedPart(a: string[], b: string[]): DiffOp[] {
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
