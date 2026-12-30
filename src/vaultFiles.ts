import { TFile, TFolder, Vault } from "obsidian";
import { baseName, normalizeVaultPath, toBytes } from "./utils";
import { t } from "./strings";

/**
 * Creates or replaces a file. Fails when the name is taken by something else (a folder, or a file whose name differs
 * only in upper/lower case) and never puts the content elsewhere: the sync must know where a note really ended up.
 */
export async function writeVaultFile(vault: Vault, path: string, data: string | ArrayBuffer): Promise<void> {
  const target = normalizeVaultPath(path);
  await createFoldersFor(vault, target);
  if (isHidden(target)) {
    await (typeof data === "string" ? vault.adapter.write(target, data) : vault.adapter.writeBinary(target, data));
    return;
  }
  // Written as bytes, because a text write may drop the byte order mark.
  const content = typeof data === "string" && data.startsWith("\uFEFF") ? toBytes(data) : data;
  const present = vault.getAbstractFileByPath(target);
  if (present instanceof TFolder) throw new Error(t("aFolderHasTheSameName"));
  if (present instanceof TFile) {
    await (typeof content === "string" ? vault.modify(present, content) : vault.modifyBinary(present, content));
    return;
  }
  try {
    await (typeof content === "string" ? vault.create(target, content) : vault.createBinary(target, content));
  } catch (error) {
    throw /already exists/i.test(String(error)) ? new Error(t("anotherFileHasTheSameName")) : error;
  }
}

/** Creates the folders a file needs, from the outermost one inwards. */
export async function createFoldersFor(vault: Vault, path: string): Promise<void> {
  const target = normalizeVaultPath(path);
  const create = isHidden(target) ? createHiddenFolder : createFolder;
  for (let end = target.indexOf("/"); end > 0; end = target.indexOf("/", end + 1)) await create(vault, target.slice(0, end));
}

async function createFolder(vault: Vault, folder: string): Promise<void> {
  const present = vault.getAbstractFileByPath(folder);
  if (present instanceof TFolder) return;
  if (present) throw new Error(t("aFolderNamedIsNeededBut", { current: folder }));
  try {
    await vault.createFolder(folder);
  } catch (error) {
    // Something else may have created it a moment ago.
    if (!(vault.getAbstractFileByPath(folder) instanceof TFolder)) throw error;
  }
}

async function createHiddenFolder({ adapter }: Vault, folder: string): Promise<void> {
  if (await adapter.exists(folder)) return;
  try {
    await adapter.mkdir(folder);
  } catch {
    if (!await adapter.exists(folder)) throw new Error(t("theFolderCouldNotBeCreated", { current: folder }));
  }
}

/** Obsidian does not list folders such as `.sync`; they are reached only through the adapter. */
function isHidden(path: string): boolean {
  return path.startsWith(".");
}

/** Local date and time as 2026-12-31T23:59:59, for names of copies. */
export function localTime(date = new Date()): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 19);
}

// eslint-disable-next-line no-control-regex -- control characters are exactly what is looked for
const UNSAFE_IN_NAMES = /[\\/:*?"<>|\u0000-\u001f]/g;

/** Name for a second version of a file; `isTaken` keeps it from landing on a copy made in the same minute. */
export function conflictPath(path: string, source: string, isTaken: (path: string) => boolean): string {
  const folder = path.slice(0, path.length - baseName(path).length);
  const [, name, extension] = /^(.+?)(\.[^.]*)?$/.exec(baseName(path)) ?? ["", baseName(path), ""];
  const [day, time] = localTime().split("T");
  const label = source.replace(UNSAFE_IN_NAMES, "-").replace(/^[. ]+|[. ]+$/g, "").slice(0, 60) || "device";
  const copy = (count: number) => `${folder}${name} conflict ${day} ${time.slice(0, 5).replace(":", "")} ${label}${count > 1 ? ` (${count})` : ""}${extension ?? ""}`;
  let count = 1;
  while (isTaken(copy(count))) count += 1;
  return copy(count);
}

/** Folder for a safety copy kept on this device. One level only, so that long paths do not get even longer. */
export function localBackupFolder(path: string): string {
  const name = baseName(path).replace(UNSAFE_IN_NAMES, "_") || "file";
  return `.sync/backups/${localTime().replace(/[T:]/g, "-")}/${name}-${shortHash(path)}`;
}

/** Tells apart files of the same name from different folders. */
function shortHash(text: string): string {
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) hash = Math.imul(hash, 31) + text.charCodeAt(index) | 0;
  return (hash >>> 0).toString(36);
}
