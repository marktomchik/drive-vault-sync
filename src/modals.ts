import { App, ButtonComponent, Modal, Notice, Setting, TFile, setIcon } from "obsidian";
import { CodeSignIn, SignIn } from "./auth";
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
import { renderConflictPreview, renderDiff, renderWholeText } from "./textDiff";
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
import { isLikelyText } from "./utils";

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
function renderSignInFailure(modal: Modal, error: unknown, note: string, retryLabel: string, retry: Retry) {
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

type Retry = (onStarted: () => void) => Promise<void>;

/** Waits for Google together with the person: what to do, a spinner, the way to Google's page and the way out. */
abstract class SignInModal<S extends SignIn> extends Modal {
  constructor(app: App, protected session: S, private retry: Retry) {
    super(app);
  }

  protected abstract readonly view: { title: string; steps: string[]; openLabel: string; failureNote: string; retryLabel: string };

  /** What belongs between the steps and the spinner. */
  protected renderDetails(_container: HTMLElement) {}

  onOpen() {
    const { contentEl, session } = this;
    const { title, steps, openLabel, failureNote, retryLabel } = this.view;
    this.modalEl.addClass("dvs-modal");
    this.setTitle(title);
    const list = contentEl.createEl("ol", { cls: "dvs-steps" });
    for (const text of steps) list.createEl("li", { text });
    this.renderDetails(contentEl);
    const waiting = contentEl.createDiv("dvs-waiting");
    setIcon(waiting.createSpan("dvs-spinner"), "loader");
    waiting.createSpan({ text: t("waitingForGoogle") });
    new Setting(contentEl)
      .addButton((button) => button.setButtonText(openLabel).setCta().onClick(() => window.open(session.url, "_blank")))
      .addButton((button) => button.setButtonText(t("cancel")).onClick(() => this.close()));
    session.done.then(() => this.close(), (error) => {
      if (contentEl.isConnected) renderSignInFailure(this, error, failureNote, retryLabel, this.retry);
    });
  }

  onClose() {
    // However the window was closed: a sign-in nobody sees any more must not finish later.
    this.session.cancel();
    this.contentEl.empty();
  }
}

/** Sign-in with a code that is entered on Google's page, on this or any other device. */
export class DeviceFlowModal extends SignInModal<CodeSignIn> {
  protected readonly view = {
    title: t("connectGoogleDrive"),
    steps: [t("openTheGooglePageBelowAnd"), t("enterThisCodeWhenGoogleAsks")],
    openLabel: t("openGoogleSignInPage"),
    failureNote: t("thisCodeNoLongerWorks"),
    retryLabel: t("getANewCode")
  };

  protected renderDetails(container: HTMLElement) {
    const { code, expiresInSeconds } = this.session;
    const row = container.createDiv("dvs-user-code-row");
    row.createDiv({ cls: "dvs-user-code", text: code });
    row.createEl("button", { text: t("copyCode") }).addEventListener("click", () => void copyToClipboard(code, t("codeCopied")));
    container.createEl("p", { cls: "dvs-muted", text: t("thenAllowAccessThisWindowCloses") });

    const countdown = container.createEl("p", { cls: "dvs-muted" });
    const expiresAt = Date.now() + expiresInSeconds * 1000;
    const tick = () => {
      const left = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
      countdown.setText(t("theCodeExpiresIn", { time: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` }));
      if (left === 0 || !countdown.isConnected) window.clearInterval(timer);
    };
    const timer = window.setInterval(tick, 1000);
    tick();
  }
}

/** Sign-in in the browser of this computer ("Desktop app" client). */
export class BrowserFlowModal extends SignInModal<SignIn> {
  protected readonly view = {
    title: t("signInWithGoogle"),
    steps: [t("yourBrowserOpenedGooglesSignIn"), t("allowAccessToGoogleDriveIf"), t("whenThePageSaysSignedIn")],
    openLabel: t("openTheSignInPageAgain"),
    failureNote: "",
    retryLabel: t("tryAgain")
  };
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

/** Tells `answer` which deletions may go ahead; null cancels the whole sync. */
export class LargeDeletionModal {
  constructor(private app: App, private deletions: PlannedDeletion[], private percent: number, private answer: (approved: PlannedDeletion[] | null) => void) {}

  open() {
    void decisionModal<PlannedDeletion[] | null>(this.app, null, (modal, finish) => this.draw(modal, finish)).then(this.answer);
  }

  private draw({ titleEl, contentEl }: Modal, finish: (approved: PlannedDeletion[] | null) => void) {
    const { deletions } = this;
    const chosen = new Set<string>();
    const localCount = deletions.filter(({ direction }) => direction === "local").length;
    const remoteCount = deletions.length - localCount;
    titleEl.setText(t("deleteFilesQuestion", { count: deletions.length }));
    intro(contentEl, t("thisSyncWouldDeleteFilesOf", { percent: Number(this.percent.toFixed(1)) }));
    const summary = contentEl.createEl("ul", { cls: "dvs-bullets" });
    if (localCount > 0) summary.createEl("li", { text: t("onThisDeviceTheyGoTo", { localCount }) });
    if (remoteCount > 0) summary.createEl("li", { text: t("inGoogleDriveMarkedAsDeleted", { remoteCount }) });

    const where = ({ direction }: PlannedDeletion) => t(direction === "local" ? "deleteOnThisDevice" : "deleteInGoogleDrive");
    let deleteButton: ButtonComponent | undefined;
    const countChosen = () => deleteButton?.setButtonText(t("deleteSelected", { count: chosen.size })).setDisabled(chosen.size === 0);
    selectableList(contentEl, deletions, chosen, deletionKey, ({ path }) => path, where, countChosen);
    new Setting(contentEl)
      .addButton((button) => button.setButtonText(t("keepAllFiles")).setCta().onClick(() => finish([])))
      .addButton((button) => {
        deleteButton = destructive(button).onClick(() => finish(deletions.filter((item) => chosen.has(deletionKey(item)))));
        countChosen();
      })
      .addButton((button) => button.setButtonText(t("cancelSync")).onClick(() => finish(null)));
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
      if (show && !diffEl.hasChildNodes()) renderDiff(diffEl, t("theirVersionComparedWithYours", { deviceName }), details.remoteText, details.localText);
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

/** A password field with its name; Enter does the same as the button below. */
function passwordField(containerEl: HTMLElement, name: string, placeholder: string, onEnter: () => void, description?: string): () => string {
  const setting = new Setting(containerEl).setName(name);
  if (description) setting.setDesc(description);
  let password = "";
  setting.addText((text) => {
    const { inputEl } = text.setPlaceholder(placeholder).onChange((value) => { password = value; });
    inputEl.type = "password";
    labelledBy(inputEl, setting.nameEl);
    inputEl.addEventListener("keydown", ({ key }) => { if (key === "Enter") onEnter(); });
  });
  return () => password;
}

/** A button that works once at a time and shows what went wrong in `errorEl`. */
function submitButton(setting: Setting, errorEl: HTMLElement, label: string, busyLabel: string, run: () => Promise<void>): () => void {
  let submit = () => {};
  setting.addButton((button) => {
    let busy = false;
    const work = async () => {
      if (busy) return;
      busy = true;
      errorEl.setText("");
      button.setDisabled(true).setButtonText(busyLabel);
      try {
        await run();
      } catch (error) {
        errorEl.setText(explainError(error));
      } finally {
        busy = false;
        button.setDisabled(false).setButtonText(label);
      }
    };
    submit = () => void work();
    button.setButtonText(label).setCta().onClick(submit);
  });
  return submit;
}

const errorLine = (containerEl: HTMLElement) => containerEl.createEl("p", { cls: "dvs-error-text", attr: { role: "alert" } });

/** Shows the Google sign-in of this device, locked with a password, as a QR code and a link. */
export function showAuthExportModal(app: App, auth: StoredAuth): void {
  const modal = new Modal(app);
  const { contentEl } = modal;
  modal.modalEl.addClass("dvs-modal");
  modal.titleEl.setText(t("signInOnAnotherDevice"));
  modal.onClose = () => contentEl.empty();
  intro(contentEl, t("scanThisQrCodeWithThe"));
  warningCallout(contentEl, "shield-alert").setText(t("theCodeContainsYourGoogleAccess"));

  let submit = () => {};
  const password = passwordField(contentEl, t("password"), t("atLeastCharacters", { limit: MIN_TRANSFER_PASSWORD }), () => submit(), t("youEnterItOnceOnThe"));
  const repeated = passwordField(contentEl, t("repeatPassword"), t("repeatThePassword"), () => submit());
  const errorEl = errorLine(contentEl);
  const buttonRow = new Setting(contentEl);
  const codeEl = contentEl.createDiv("dvs-qr-container");
  submit = submitButton(buttonRow, errorEl, t("showQrCode"), t("generating"), async () => {
    if (password().length < MIN_TRANSFER_PASSWORD) throw new Error(t("useAPasswordOfAtLeast", { limit: MIN_TRANSFER_PASSWORD }));
    if (password() !== repeated()) throw new Error(t("thePasswordsDoNotMatch"));
    const link = buildTransferUrl(await encryptAuth(auth, password()));
    const src = await generateQRCodeDataUrl(link);
    codeEl.empty();
    codeEl.createEl("img", { cls: "dvs-qr", attr: { src, alt: t("qrCodeForSigningInOn") } });
    for (const text of [t("scanItOnTheOtherDevice"), t("doesTheCameraOnlySearchThe")]) codeEl.createEl("p", { cls: "dvs-muted", text });
    codeEl.createEl("button", { cls: "mod-cta", text: t("copySignInLink") }).addEventListener("click", () => void copySignInLink(link));
  });
  modal.open();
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
  return decisionModal<StoredAuth | null>(app, null, ({ titleEl, contentEl }, finish) => {
    titleEl.setText(t("signInWithACodeFrom"));
    intro(contentEl, t("enterThePasswordYouChoseOn"));
    const errorEl = errorLine(contentEl);
    let submit = () => {};
    const password = passwordField(contentEl, t("password"), t("password"), () => submit());
    const buttons = new Setting(contentEl);
    submit = submitButton(buttons, errorEl, t("signIn"), t("checking"), async () => {
      if (!password()) throw new Error(t("enterThePassword"));
      finish(await decryptAuth(payload, password()));
    });
    buttons.addButton((button) => button.setButtonText(t("cancel")).onClick(() => finish(null)));
  });
}

// ---------------------------------------------------------------------------
// Backups
// ---------------------------------------------------------------------------

export type BackupRestoreChoice = { type: "all" } | { type: "file"; path: string };

/** What a backup holds; the user restores one file or all of it. `download` fetches the saved version of a file. */
export function showBackupRestoreModal(app: App, backup: BackupMeta, data: BackupData, download: (fileId: string) => Promise<ArrayBuffer>): Promise<BackupRestoreChoice | null> {
  const { label, deviceName, changedCount, deletedCount } = backup;
  const full = backup.kind === "manual";
  // The first releases saved only which Drive file a note was, not the text it had then.
  const holdsText = data.snapshotFiles === true || backup.folderId !== undefined;
  const deleted = new Set([...data.deletedPaths].sort());
  const paths = [...Object.keys(data.changedFiles).sort(), ...deleted];

  return decisionModal<BackupRestoreChoice | null>(app, null, ({ titleEl, contentEl }, finish) => {
    titleEl.setText(label ? t("backup", { label }) : t("backup2"));
    contentEl.createDiv({ cls: "dvs-muted", text: `${new Date(backup.createdAt).toLocaleString()} · ${deviceName}` });
    intro(contentEl, full ? t("aFullCopyOfFilesRestoring", { changedCount }) : t("changedAndDeletedFilesWereSaved", { changedCount, deletedCount }));
    if (!holdsText) contentEl.createEl("p", { cls: "dvs-diff-meta", text: t("thisIsAnOlderBackupFormat") });

    const compare = async (path: string, diffEl: HTMLElement) => {
      const saved = new TextDecoder().decode(await download(data.changedFiles[path].driveFileId));
      const current = app.vault.getAbstractFileByPath(path);
      if (!(current instanceof TFile)) return renderWholeText(diffEl, t("theBackedUpVersionTheFile"), saved);
      renderDiff(diffEl, t("theBackedUpVersionComparedWith"), saved, await app.vault.read(current), holdsText ? undefined : t("thisOlderBackupPointsToThe"));
    };
    const search = contentEl.createEl("input", { cls: "dvs-search", type: "search", placeholder: t("filterFiles") });
    const listEl = contentEl.createDiv("dvs-file-list");
    const renderList = () => {
      const wanted = search.value.toLowerCase();
      const found = paths.filter((path) => path.toLowerCase().includes(wanted));
      renderInPages(listEl, found, (path) => {
        const rowEl = listEl.createDiv("dvs-backup-row");
        const headEl = rowEl.createDiv("dvs-backup-row-header");
        const nameEl = headEl.createSpan({ text: path });
        const gone = deleted.has(path);
        if (gone || !full) nameEl.createSpan({ cls: "dvs-tag", text: t(gone ? "deletedTag" : "changedTag") });
        if (gone) return;
        if (isLikelyText(path)) compareButton(headEl, rowEl, (diffEl) => compare(path, diffEl));
        headEl.createEl("button", { cls: "dvs-small-button", text: t("restore") }).addEventListener("click", () => finish({ type: "file", path }));
      });
      if (found.length === 0) listEl.createDiv({ cls: "dvs-empty", text: t("nothingFound") });
    };
    search.addEventListener("input", renderList);
    renderList();

    new Setting(contentEl)
      .addButton((button) => destructive(button).setButtonText(t(full ? "restoreAllFiles" : "restoreAllChangedFiles")).onClick(() => finish({ type: "all" })))
      .addButton((button) => button.setButtonText(t("cancel")).onClick(() => finish(null)));
  });
}

/** Opens and closes a comparison below its row; it is made when it is opened for the first time. */
function compareButton(headEl: HTMLElement, rowEl: HTMLElement, render: (diffEl: HTMLElement) => Promise<void>) {
  const button = headEl.createEl("button", { cls: "dvs-small-button", text: t("compare") });
  let diffEl: HTMLElement | undefined;
  const toggle = async () => {
    if (diffEl) {
      const hide = !diffEl.hasClass("dvs-hidden");
      diffEl.toggleClass("dvs-hidden", hide);
      button.setText(t(hide ? "compare" : "hide"));
      return;
    }
    button.disabled = true;
    button.setText(t("loading"));
    const madeEl = rowEl.createDiv("dvs-diff dvs-hidden");
    try {
      await render(madeEl);
    } catch (error) {
      madeEl.setText(explainError(error));
    }
    diffEl = madeEl;
    madeEl.removeClass("dvs-hidden");
    button.disabled = false;
    button.setText(t("hide"));
  };
  button.addEventListener("click", () => void toggle());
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
