import { Platform } from "obsidian";
import { lineChanges } from "./merge";
import { t } from "./strings";
import { ManualConflictDetails } from "./types";

/** Comparing two versions of a note, line by line, for the user to look at. */

type DiffOp = { type: "ctx" | "add" | "remove"; line: string };

const MARKS: Record<DiffOp["type"], string> = { ctx: "  ", add: "+ ", remove: "- " };
const MAX_SHOWN_LINES = 300;
/** Unchanged lines shown around a change. */
const CONTEXT_LINES = 3;
const PREVIEW_LINES = 3;

/** Every line of both texts, in order: what `before` alone has is removed, what `after` alone has is added. */
export function diffLines(before: string[], after: string[]): DiffOp[] {
  const ops: DiffOp[] = [];
  const add = (type: DiffOp["type"], lines: string[]) => { for (const line of lines) ops.push({ type, line }); };
  let position = 0;
  for (const { start, end, lines } of lineChanges(before, after)) {
    add("ctx", before.slice(position, start));
    add("remove", before.slice(start, end));
    add("add", lines);
    position = end;
  }
  add("ctx", before.slice(position));
  return ops;
}

export function renderDiff(containerEl: HTMLElement, caption: string, before: string, after: string, whenEqual = t("noDifferences")) {
  const page = new DiffPage(containerEl, caption);
  if (before === after) {
    page.note(whenEqual);
    return;
  }
  const ops = diffLines(before.split("\n"), after.split("\n"));
  let skipping = false;
  for (const [index, op] of ops.entries()) {
    // Far from any change the text is the same: only its place is marked, so changes deep in a long note stay visible.
    if (!ops.slice(Math.max(0, index - CONTEXT_LINES), index + CONTEXT_LINES + 1).some(({ type }) => type !== "ctx")) {
      if (!skipping) page.note("⋯\n");
      skipping = true;
      continue;
    }
    skipping = false;
    if (!page.line(op)) {
      page.note(t("comparisonTruncated"));
      return;
    }
  }
}

/** A text with nothing to compare it with. */
export function renderWholeText(containerEl: HTMLElement, caption: string, text: string) {
  const page = new DiffPage(containerEl, caption);
  if (!text.split("\n").every((line) => page.line({ type: "remove", line }))) page.note(t("truncated"));
}

class DiffPage {
  private readonly textEl: HTMLElement;
  private shown = 0;

  constructor(containerEl: HTMLElement, caption: string) {
    containerEl.createEl("p", { cls: "dvs-diff-meta", text: caption });
    this.textEl = containerEl.createEl("pre", { cls: "dvs-diff-pre" });
  }

  note(text: string) {
    this.textEl.createSpan({ cls: "dvs-diff-meta", text });
  }

  /** False when the page is full. */
  line({ type, line }: DiffOp): boolean {
    if (this.shown >= MAX_SHOWN_LINES) return false;
    this.shown += 1;
    this.textEl.createSpan({ cls: `dvs-diff-${type}`, text: `${MARKS[type]}${visible(line)}\n` });
    return true;
  }
}

/** Shows what is easily overlooked. Phones keep real spaces: long lines have to wrap between words there. */
function visible(line: string): string {
  if (!line) return "␀";
  const text = line.replace(/\r/g, "␍").replace(/\t/g, "⇥");
  return Platform.isPhone ? text : text.replace(/ /g, "·");
}

/** The first changed lines of both versions, named by device, so most conflicts can be decided at a glance. */
export function renderConflictPreview(containerEl: HTMLElement, { localText, remoteText }: ManualConflictDetails, deviceName: string) {
  const ops = diffLines(remoteText.split("\n"), localText.split("\n"));
  const box = containerEl.createDiv("dvs-preview");
  for (const [name, wanted] of [[t("onlyHere"), "add"], [t("onlyThere", { deviceName }), "remove"]] as const) {
    const lines = ops.filter(({ type, line }) => type === wanted && line.trim()).map(({ line }) => line.trim());
    const side = box.createDiv("dvs-preview-side");
    side.createDiv({ cls: "dvs-preview-name", text: name });
    for (const text of lines.slice(0, PREVIEW_LINES)) side.createDiv({ cls: "dvs-preview-line", text });
    if (lines.length === 0) side.createDiv({ cls: "dvs-muted", text: t("nothingExtraHere") });
    if (lines.length > PREVIEW_LINES) side.createDiv({ cls: "dvs-muted", text: t("moreLines", { count: lines.length - PREVIEW_LINES }) });
  }
}
