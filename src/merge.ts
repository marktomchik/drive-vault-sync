export type MergeResult =
  | { status: "merged"; content: string }
  | { status: "conflict"; reason: string }
  | { status: "no-changes" };

/** Beyond this many changed lines a precise comparison gets slow, so both versions are kept instead. */
const MAX_EDIT_DISTANCE = 2000;

/** Base lines [start, end) were replaced with `lines`. */
export type Hunk = { start: number; end: number; lines: string[] };

/** Line-based three-way merge. Anything it cannot combine with certainty is reported as a conflict. */
export class MergeEngine {
  merge(path: string, base: string, local: string, remote: string): MergeResult {
    if (local === remote) return { status: "no-changes" };
    if (base === local) return { status: "merged", content: remote };
    if (base === remote) return { status: "merged", content: local };
    if (!path.toLowerCase().endsWith(".md")) {
      return { status: "conflict", reason: "Only Markdown files are eligible for automatic merge." };
    }

    // Splitting on "\n" keeps the end of the file as an element of its own, so a missing last line break survives.
    const baseLines = base.split("\n");
    const localHunks = compareLines(baseLines, local.split("\n"));
    const remoteHunks = compareLines(baseLines, remote.split("\n"));
    if (!localHunks || !remoteHunks) {
      return { status: "conflict", reason: "The versions differ too much to be combined." };
    }
    return combine(baseLines, localHunks, remoteHunks);
  }
}

export function mergeText(base: string, local: string, remote: string): { clean: boolean; text: string } {
  const result = new MergeEngine().merge("note.md", base, local, remote);
  if (result.status === "conflict") return { clean: false, text: "" };
  return { clean: true, text: result.status === "no-changes" ? local : result.content };
}

/** Where two texts differ, for showing it. Texts that are too far apart count as one big change. */
export function lineChanges(before: string[], after: string[]): Hunk[] {
  return compareLines(before, after) ?? [{ start: 0, end: before.length, lines: after }];
}

/** Lines replaced, added or removed; a replaced line counts once. */
export function countChangedLines(before: string, after: string): number {
  return lineChanges(before.split("\n"), after.split("\n")).reduce((sum, { start, end, lines }) => sum + Math.max(end - start, lines.length), 0);
}

function combine(base: string[], local: Hunk[], remote: Hunk[]): MergeResult {
  const output: string[] = [];
  let position = 0;
  let l = 0;
  let r = 0;
  const apply = (hunk: Hunk) => {
    output.push(...base.slice(position, hunk.start), ...hunk.lines);
    position = hunk.end;
  };
  while (l < local.length || r < remote.length) {
    const mine = local[l];
    const theirs = remote[r];
    if (!theirs || (mine && mine.end < theirs.start)) {
      apply(mine);
      l += 1;
      continue;
    }
    if (!mine || theirs.end < mine.start) {
      apply(theirs);
      r += 1;
      continue;
    }
    // The two changes overlap or touch each other.
    if (sameHunk(mine, theirs)) {
      apply(mine);
    } else if (mine.start === mine.end && theirs.start === theirs.end && mine.start === theirs.start) {
      apply({ start: mine.start, end: mine.end, lines: [...mine.lines, ...theirs.lines] });
    } else {
      return { status: "conflict", reason: "Both devices changed the same place." };
    }
    l += 1;
    r += 1;
  }
  output.push(...base.slice(position));
  return { status: "merged", content: output.join("\n") };
}

function sameHunk(a: Hunk, b: Hunk): boolean {
  return a.start === b.start && a.end === b.end && a.lines.length === b.lines.length
    && a.lines.every((line, index) => line === b.lines[index]);
}

/** Myers' O(ND) comparison; undefined when the texts are too far apart. */
function compareLines(before: string[], after: string[]): Hunk[] | undefined {
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head += 1;
  let tail = 0;
  while (
    tail < before.length - head && tail < after.length - head
    && before[before.length - 1 - tail] === after[after.length - 1 - tail]
  ) tail += 1;
  const n = before.length - head - tail;
  const m = after.length - head - tail;
  if (n === 0 && m === 0) return [];
  if (n === 0 || m === 0) return [{ start: head, end: head + n, lines: after.slice(head, head + m) }];

  const limit = Math.min(n + m, MAX_EDIT_DISTANCE);
  const offset = limit + 1;
  const furthest = new Int32Array(2 * limit + 3);
  const trace: Int32Array[] = [];
  let distance = -1;
  search:
  for (let d = 0; d <= limit; d += 1) {
    trace.push(furthest.slice(offset - d - 1, offset + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && furthest[offset + k - 1] < furthest[offset + k + 1])
        ? furthest[offset + k + 1]
        : furthest[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && before[head + x] === after[head + y]) {
        x += 1;
        y += 1;
      }
      furthest[offset + k] = x;
      if (x >= n && y >= m) {
        distance = d;
        break search;
      }
    }
  }
  if (distance < 0) return undefined;

  const hunks: Hunk[] = [];
  let x = n;
  let y = m;
  const record = (startX: number, endX: number, startY: number, endY: number) => {
    const previous = hunks[hunks.length - 1];
    const lines = after.slice(head + startY, head + endY);
    if (previous && previous.start === head + endX) {
      previous.start = head + startX;
      previous.lines = [...lines, ...previous.lines];
    } else {
      hunks.push({ start: head + startX, end: head + endX, lines });
    }
  };
  for (let d = distance; d > 0; d -= 1) {
    const row = trace[d];
    const at = (k: number) => row[k + d + 1];
    const k = x - y;
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const previousK = down ? k + 1 : k - 1;
    const previousX = at(previousK);
    const previousY = previousX - previousK;
    // Skip the unchanged run that followed this edit.
    const editEndX = down ? previousX : previousX + 1;
    const editEndY = down ? previousY + 1 : previousY;
    record(previousX, editEndX, previousY, editEndY);
    x = previousX;
    y = previousY;
  }
  return hunks.reverse();
}
