import { Platform, TFile, TFolder, Vault, normalizePath } from "obsidian";
import { t } from "./strings";

const TEXT_EXTENSIONS = new Set([
  "md",
  "txt",
  "json",
  "yaml",
  "yml",
  "csv",
  "tsv",
  "css",
  "js",
  "ts",
  "html",
  "xml",
  "svg",
  "canvas"
]);

export function sanitizeLogValue(value: unknown): string {
  if (typeof value === "string") return value.length > 96 ? `${value.slice(0, 96)}...` : value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function createLogger(enabled: () => boolean) {
  return (message: string, details?: unknown) => {
    if (!enabled()) return;
    if (details === undefined) {
      console.debug(`[Drive Vault Sync] ${message}`);
    } else {
      console.debug(`[Drive Vault Sync] ${message}`, sanitizeLogValue(details));
    }
  };
}

export function normalizeVaultPath(path: string): string {
  return normalizePath(path).replace(/^\/+/, "");
}

/** Hidden folders are always excluded, whatever the user's list says: the settings folder holds the Google sign-in. */
export function isIgnored(path: string, ignoredPatterns: string[]): boolean {
  return ignoreMatcher(ignoredPatterns)(path);
}

const MAX_KNOWN_PATHS = 100_000;

/** Prepares the patterns once; a large vault is checked against them thousands of times. */
function ignoreMatcher(ignoredPatterns: string[]): (path: string) => boolean {
  const patterns = ignoredPatterns.map((pattern) => normalizeVaultPath(pattern.trim())).filter(Boolean);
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
  if (lastMatcher?.value !== value) lastMatcher = { value, matches: ignoreMatcher(ignoredPatternsFromSettings(value)) };
  return lastMatcher.matches;
}

export function ignoredPatternsFromSettings(value: string): string[] {
  return value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

export function getExtension(path: string): string {
  const last = path.split("/").pop() ?? "";
  const index = last.lastIndexOf(".");
  return index >= 0 ? last.slice(index + 1).toLowerCase() : "";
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

export async function sha256Hex(data: string | ArrayBuffer): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function byteSize(data: string | ArrayBuffer): number {
  return typeof data === "string" ? new TextEncoder().encode(data).byteLength : data.byteLength;
}

/** True for paths whose top-level segment starts with a dot (e.g. `.sync/...`). Obsidian's Vault API does not index these. */
export function isHiddenPath(path: string): boolean {
  return (normalizeVaultPath(path).split("/")[0] ?? "").startsWith(".");
}

async function ensureAdapterFolder(vault: Vault, path: string): Promise<void> {
  const parts = normalizeVaultPath(path).split("/").filter(Boolean);
  let current = "";
  for (const part of parts) {
    current = current ? `${current}/${part}` : part;
    try {
      if (!(await vault.adapter.exists(current))) await vault.adapter.mkdir(current);
    } catch {
      if (!(await vault.adapter.exists(current))) throw new Error(t("theFolderCouldNotBeCreated", { current }));
    }
  }
}

export async function ensureFolder(vault: Vault, path: string): Promise<void> {
  const normalized = normalizeVaultPath(path);
  if (!normalized) return;
  if (isHiddenPath(normalized)) {
    await ensureAdapterFolder(vault, normalized);
    return;
  }
  const parts = normalized.split("/");
  let current = "";
  for (const part of parts) {
    current = current ? `${current}/${part}` : part;
    const existing = vault.getAbstractFileByPath(current);
    if (existing instanceof TFolder) continue;
    if (existing) throw new Error(t("aFolderNamedIsNeededBut", { current }));
    try {
      await vault.createFolder(current);
    } catch (error) {
      if (vault.getAbstractFileByPath(current) instanceof TFolder) continue;
      throw error;
    }
  }
}

export function parentFolder(path: string): string {
  const index = path.lastIndexOf("/");
  return index < 0 ? "" : path.slice(0, index);
}

const MAX_WRITE_COLLISION_RETRIES = 5;

/**
 * Like writeVaultFile, but fails when the path is taken by something else (a folder, or a name that differs only in
 * upper/lower case) instead of putting the content elsewhere: the sync must know where a note really ended up.
 */
export async function writeVaultFileStrict(vault: Vault, path: string, data: string | ArrayBuffer): Promise<void> {
  const normalized = normalizeVaultPath(path);
  // Written as bytes, because a text write may drop the byte order mark.
  const content = typeof data === "string" && data.startsWith("\uFEFF") ? toBytes(data) : data;
  if (isHiddenPath(normalized)) return writeVaultFile(vault, normalized, content);
  const folder = parentFolder(normalized);
  if (folder) await ensureFolder(vault, folder);
  const existing = vault.getAbstractFileByPath(normalized);
  if (existing instanceof TFolder) throw new Error(t("aFolderHasTheSameName"));
  if (existing instanceof TFile) {
    if (typeof content === "string") await vault.modify(existing, content);
    else await vault.modifyBinary(existing, content);
    return;
  }
  try {
    if (typeof content === "string") await vault.create(normalized, content);
    else await vault.createBinary(normalized, content);
  } catch (error) {
    if (/already exists/i.test(error instanceof Error ? error.message : String(error))) {
      throw new Error(t("anotherFileHasTheSameName"));
    }
    throw error;
  }
}

export async function writeVaultFile(vault: Vault, path: string, data: string | ArrayBuffer, depth = 0): Promise<void> {
  const normalized = normalizeVaultPath(path);
  if (isHiddenPath(normalized)) {
    const hiddenFolder = parentFolder(normalized);
    if (hiddenFolder) await ensureAdapterFolder(vault, hiddenFolder);
    if (typeof data === "string") await vault.adapter.write(normalized, data);
    else await vault.adapter.writeBinary(normalized, data);
    return;
  }
  if (depth >= MAX_WRITE_COLLISION_RETRIES) {
    throw new Error(t("thereAreTooManyCopiesOf", { path }));
  }
  const folder = parentFolder(normalized);
  try {
    if (folder) await ensureFolder(vault, folder);
  } catch {
    await writeVaultFile(vault, safeCollisionPath(normalized), data, depth + 1);
    return;
  }
  const existing = vault.getAbstractFileByPath(normalized);
  if (existing instanceof TFile) {
    if (typeof data === "string") await vault.modify(existing, data);
    else await vault.modifyBinary(existing, data);
    return;
  }
  if (existing instanceof TFolder) {
    await writeVaultFile(vault, safeCollisionPath(normalized), data, depth + 1);
    return;
  }
  try {
    if (typeof data === "string") await vault.create(normalized, data);
    else await vault.createBinary(normalized, data);
  } catch (error) {
    const afterCreate = vault.getAbstractFileByPath(normalized);
    if (afterCreate instanceof TFile) {
      if (typeof data === "string") await vault.modify(afterCreate, data);
      else await vault.modifyBinary(afterCreate, data);
      return;
    }
    if (/already exists/i.test(error instanceof Error ? error.message : String(error))) {
      await writeVaultFile(vault, safeCollisionPath(normalized), data, depth + 1);
      return;
    }
    throw error;
  }
}

/** Name for a second version of a file; `isTaken` keeps it from landing on a copy made in the same minute. */
export function conflictPath(path: string, source: string, isTaken?: (path: string) => boolean): string {
  const label = source.replace(UNSAFE_FILENAME_CHARS, "-").replace(/^[. ]+|[. ]+$/g, "").slice(0, 60) || "device";
  let candidate = conflictPathFor(path, label);
  for (let count = 2; isTaken?.(candidate); count += 1) candidate = conflictPathFor(path, `${label} (${count})`);
  return candidate;
}

function conflictPathFor(path: string, source: string): string {
  const date = new Date();
  const stamp = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")} ${String(date.getHours()).padStart(2, "0")}${String(date.getMinutes()).padStart(2, "0")}`;
  const slash = path.lastIndexOf("/");
  const folder = slash >= 0 ? `${path.slice(0, slash + 1)}` : "";
  const name = slash >= 0 ? path.slice(slash + 1) : path;
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return `${folder}${name} conflict ${stamp} ${source}`;
  return `${folder}${name.slice(0, dot)} conflict ${stamp} ${source}${name.slice(dot)}`;
}

export function deletedCopyPath(path: string): string {
  return conflictPath(path, "deleted");
}

// eslint-disable-next-line no-control-regex -- control characters are exactly what is looked for
const UNSAFE_FILENAME_CHARS = /[\\/:*?"<>|\u0000-\u001f]/g;
const CONFLICT_SUFFIX = / \(conflict [0-9a-z]{4,8}\)/g;

/** Flat, short, collision-free path for a file that could not be written to its real location. */
export function safeCollisionPath(path: string): string {
  const date = new Date();
  const stamp = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}-${String(date.getHours()).padStart(2, "0")}-${String(date.getMinutes()).padStart(2, "0")}-${String(date.getSeconds()).padStart(2, "0")}`;
  const baseName = (normalizeVaultPath(path)
    .replace(/^\.sync\/(?:conflicts|backups)\/[^/]+\//, "")
    .split("/")
    .filter(Boolean)
    .pop() || "file")
    .replace(UNSAFE_FILENAME_CHARS, "_")
    .replace(CONFLICT_SUFFIX, "");
  const token = Math.random().toString(36).slice(2, 8);
  const dot = baseName.lastIndexOf(".");
  const name = dot > 0 ? `${baseName.slice(0, dot)} (conflict ${token})${baseName.slice(dot)}` : `${baseName} (conflict ${token})`;
  return `.sync/conflicts/${stamp}/${name}`;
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

export function encodeQuery(params: Record<string, string | number | boolean | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) search.set(key, String(value));
  }
  return search.toString();
}

export function unique<T>(values: Iterable<T>): T[] {
  return Array.from(new Set(values));
}
