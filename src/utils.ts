import { Platform, normalizePath } from "obsidian";
import { t } from "./strings";

const TEXT_EXTENSIONS = new Set("md txt json yaml yml csv tsv css js ts html xml svg canvas".split(" "));

/** Short form for the log: file content must not end up there, and writing the log must never fail. */
export function sanitizeLogValue(value: unknown): string {
  if (typeof value !== "string") {
    try {
      return JSON.stringify(value) ?? "";
    } catch {
      return typeof value;
    }
  }
  return value.length > 96 ? `${value.slice(0, 96)}...` : value;
}

export function normalizeVaultPath(path: string): string {
  return normalizePath(path).replace(/^\/+/, "");
}

const MAX_KNOWN_PATHS = 100_000;

/**
 * Prepares the list once; a large vault is checked against it thousands of times. Hidden folders are always excluded,
 * whatever the list says: the settings folder holds the Google sign-in.
 */
function ignoreMatcher(list: string): (path: string) => boolean {
  const patterns = list.split(/\r?\n/).filter((line) => line.trim()).map((line) => normalizeVaultPath(line.trim())).filter(Boolean);
  const matches = (path: string) => {
    if (path.startsWith(".") || path.includes("/.")) return true;
    const normalized = normalizeVaultPath(path);
    return patterns.some((clean) => normalized.startsWith(clean)
      && (clean.endsWith("/") || normalized.length === clean.length || normalized[clean.length] === "/"));
  };
  // One sync asks about every path several times.
  const known = new Map<string, boolean>();
  return (path) => {
    let answer = known.get(path);
    if (answer === undefined) {
      if (known.size >= MAX_KNOWN_PATHS) known.clear();
      answer = matches(path);
      known.set(path, answer);
    }
    return answer;
  };
}

let lastMatcher: { value: string; matches: (path: string) => boolean } | undefined;

/** The check for the “Excluded paths” setting, prepared again only when its text changes. */
export function ignoreMatcherFor(value: string): (path: string) => boolean {
  if (lastMatcher?.value !== value) lastMatcher = { value, matches: ignoreMatcher(value) };
  return lastMatcher.matches;
}

/** Lower case, without the dot; empty for names without one. */
export function getExtension(path: string): string {
  return /\.([^./]*)$/.exec(path)?.[1].toLowerCase() ?? "";
}

export function isLikelyText(path: string): boolean {
  return TEXT_EXTENSIONS.has(getExtension(path));
}

/**
 * The text of these bytes, or undefined when they are not plain UTF-8 and turning them into text and
 * back would change them. A byte order mark stays part of the text.
 */
export function decodeExact(bytes: ArrayBuffer | Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** Text files as text when that is lossless, everything else as bytes. */
export function contentFor(path: string, bytes: ArrayBuffer): string | ArrayBuffer {
  return isLikelyText(path) ? decodeExact(bytes) ?? bytes : bytes;
}

export function toBytes(data: string | ArrayBuffer): ArrayBuffer {
  return typeof data === "string" ? new TextEncoder().encode(data).buffer : data;
}

// eslint-disable-next-line no-control-regex -- control characters are exactly what is looked for
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/**
 * False for paths no Obsidian note can have: they would leave the vault or land in a hidden folder such as
 * `.obsidian/plugins`. The cloud index is only a file on Google Drive, so its paths are never trusted.
 */
export function isSafeVaultPath(path: unknown): path is string {
  if (typeof path !== "string" || path === "" || path.includes("\\") || CONTROL_CHARS.test(path)) return false;
  if (/^[a-z]:/i.test(path)) return false;
  return path.split("/").every((part) => part !== "" && !part.startsWith("."));
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

/** Why this device cannot store a file under this name, or undefined when it can. */
export function unstorableReason(path: string): string | undefined {
  if (!Platform.isWin && !Platform.isAndroidApp) return undefined;
  const system = Platform.isWin ? "Windows" : "Android";
  // Windows also opens hidden folders by a short name: “OBSIDI~1” can be `.obsidian`, where plugins live.
  if (Platform.isWin && /^[^./]{1,8}~\d+\//.test(path)) {
    return t("windowsCouldMistakeTheFolderFor", { value: path.split("/")[0] });
  }
  for (const part of path.split("/")) {
    const char = /[<>:"|?*]/.exec(part)?.[0];
    if (char) return t("doesNotAllowInFileNames", { system, char });
    if (Platform.isWin && (/[. ]$/.test(part) || WINDOWS_RESERVED.test(part))) {
      return t("windowsDoesNotAllowTheName", { part });
    }
  }
  return undefined;
}

const HEX = Array.from({ length: 256 }, (_unused, byte) => byte.toString(16).padStart(2, "0"));

export async function sha256Hex(data: string | ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", toBytes(data)));
  let hex = "";
  for (const byte of digest) hex += HEX[byte];
  return hex;
}

/** Size in UTF-8, counted without making a copy of the text. */
export function byteSize(data: string | ArrayBuffer): number {
  if (typeof data !== "string") return data.byteLength;
  let size = data.length;
  for (let index = 0; index < data.length; index += 1) {
    const code = data.charCodeAt(index);
    // Two bytes up to U+07FF, three above; the halves of a pair (an emoji) make four together.
    if (code > 0x7ff) size += code >= 0xd800 && code <= 0xdfff && isPair(data, index) ? 1 : 2;
    else if (code > 0x7f) size += 1;
  }
  return size;
}

/** False for half a pair, which is stored as a replacement character of three bytes. */
function isPair(text: string, index: number): boolean {
  const code = text.charCodeAt(index);
  const isHigh = (value: number) => value >= 0xd800 && value <= 0xdbff;
  const isLow = (value: number) => value >= 0xdc00 && value <= 0xdfff;
  return isHigh(code) ? isLow(text.charCodeAt(index + 1)) : isHigh(text.charCodeAt(index - 1));
}

export function parentFolder(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf("/")));
}

export function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/** Lets Obsidian draw and react between two parts of long work. Unlike a timer it is not slowed down in the background. */
function yieldToUi(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}

const MAX_WORK_MS = 12;

/** For long loops: `if (pace.due()) await pace.rest();` */
export class Pace {
  private since = performance.now();

  due(): boolean {
    return performance.now() - this.since >= MAX_WORK_MS;
  }

  async rest(): Promise<void> {
    await yieldToUi();
    this.since = performance.now();
  }

  /** Between two steps that cannot be divided. */
  async pause(): Promise<void> {
    if (this.due()) await this.rest();
  }
}

/** JSON.stringify for an object with thousands of entries, with pauses, so that saving does not freeze Obsidian. */
export async function stringifyEntries(entries: Record<string, unknown>, pace = new Pace()): Promise<string> {
  const parts: string[] = [];
  for (const key of Object.keys(entries)) {
    const value = JSON.stringify(entries[key]) as string | undefined;
    if (value !== undefined) parts.push(`${JSON.stringify(key)}:${value}`);
    if (pace.due()) await pace.rest();
  }
  return `{${parts.join(",")}}`;
}

/** Runs independent transfers side by side. The first failed one stops the rest; nothing is left running then. */
export class TaskPool {
  private running = new Set<Promise<void>>();
  private failure?: { error: unknown };

  constructor(private size: number) {}

  async add(task: () => Promise<void>): Promise<void> {
    while (this.running.size >= this.size) await Promise.race(this.running);
    if (this.failure) return this.idle();
    const run: Promise<void> = task()
      .catch((error: unknown) => { this.failure ??= { error }; })
      .finally(() => this.running.delete(run));
    this.running.add(run);
  }

  async idle(): Promise<void> {
    await Promise.all(this.running);
    if (this.failure) throw this.failure.error;
  }
}

export const unique = <T>(values: Iterable<T>): T[] => [...new Set(values)];
