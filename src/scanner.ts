import { TFile, Vault } from "obsidian";
import { LocalFileMeta } from "./types";
import { contentFor, ignoreMatcherFor, Pace, sha256Hex } from "./utils";
import { t } from "./strings";

/** More files at once do not read faster and take more memory. */
const FILES_AT_ONCE = 6;

/** What the last sync knew about a file. With the same time and size the content is the same, so it is not read again. */
export type ScanCacheEntry = { mtime: number; size: number; hash: string };

export type ScanOptions = {
  cache?: Record<string, ScanCacheEntry>;
  onProgress?: (scanned: number, total: number) => void;
  /** Called for new or changed files that are too large for this device; they are missing in the result. */
  onTooLarge?: (path: string) => void;
};

/** Reads the files of this vault. */
export class LocalVaultScanner {
  constructor(private vault: Vault, private ignoredPaths: () => string, private filesAtOnce = FILES_AT_ONCE, private maxBytes = Infinity) {}

  isTooLarge(bytes: number): boolean {
    return bytes > this.maxBytes;
  }

  /** Every file that is not excluded, with the hash of its content. */
  async scan({ cache = {}, onProgress, onTooLarge }: ScanOptions = {}): Promise<Record<string, LocalFileMeta>> {
    const isIgnored = ignoreMatcherFor(this.ignoredPaths());
    const result: Record<string, LocalFileMeta> = {};
    const changed: TFile[] = [];
    const pace = new Pace();
    const files: TFile[] = [];
    for (const file of this.vault.getFiles()) {
      if (pace.due()) await pace.rest();
      if (!isIgnored(file.path)) files.push(file);
    }
    let scanned = 0;
    // Only changed files have to wait for the disk; the others are settled right here.
    for (const file of files) {
      if (pace.due()) {
        onProgress?.(scanned, files.length);
        await pace.rest();
      }
      const { path, stat: { mtime, size } } = file;
      const known = cache[path];
      if (known?.mtime === mtime && known.size === size) result[path] = { path, hash: known.hash, size, mtime };
      else if (this.isTooLarge(size)) onTooLarge?.(path);
      else {
        changed.push(file);
        continue;
      }
      scanned += 1;
    }
    onProgress?.(scanned, files.length);
    const waiting = changed.values();
    const reader = async () => {
      for (const file of waiting) {
        result[file.path] = await this.describe(file);
        scanned += 1;
        onProgress?.(scanned, files.length);
        if (pace.due()) await pace.rest();
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.filesAtOnce, changed.length) }, reader));
    return result;
  }

  private async describe(file: TFile): Promise<LocalFileMeta> {
    // Taken before reading: if the file is saved meanwhile, the next scan sees another time and reads it again.
    const { mtime } = file.stat;
    // Always the raw bytes: reading as text can silently change what is not valid UTF-8.
    const content = await this.vault.readBinary(file);
    return { path: file.path, hash: await sha256Hex(content), size: content.byteLength, mtime };
  }

  /** Text only when it holds exactly the bytes on disk; otherwise the bytes themselves. */
  async read(path: string): Promise<string | ArrayBuffer> {
    const file = this.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) throw new Error(t("isNoLongerOnThisDevice", { path }));
    if (this.isTooLarge(file.stat.size)) throw new Error(t("theFileIsTooLargeFor"));
    return contentFor(path, await this.vault.readBinary(file));
  }
}
