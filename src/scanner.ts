import { t } from "./strings";
import { TFile, Vault } from "obsidian";
import { LocalFileMeta } from "./types";
import { contentFor, getExtension, ignoreMatcherFor, isLikelyText, Pace, sha256Hex } from "./utils";

const DEFAULT_SCAN_CONCURRENCY = 6;

/** Last known (mtime, size, hash) for a path — lets scan() skip re-reading/re-hashing content that hasn't changed. */
export type ScanCacheEntry = { mtime: number; size: number; hash: string };

export type ScanOptions = {
  cache?: Record<string, ScanCacheEntry>;
  onProgress?: (scanned: number, total: number) => void;
  /** Called for new or changed files that are too large for this device; they are missing in the result. */
  onTooLarge?: (path: string) => void;
};

export class LocalVaultScanner {
  constructor(private vault: Vault, private getIgnoredPaths: () => string, private concurrency = DEFAULT_SCAN_CONCURRENCY, private maxBytes = Infinity) {}

  async scan(options?: ScanOptions): Promise<Record<string, LocalFileMeta>> {
    const isIgnored = ignoreMatcherFor(this.getIgnoredPaths());
    const files: TFile[] = [];
    const pace = new Pace();
    for (const file of this.vault.getFiles()) {
      if (!isIgnored(file.path)) files.push(file);
      if (pace.due()) await pace.rest();
    }
    const result: Record<string, LocalFileMeta> = {};
    const total = files.length;
    let scanned = 0;
    options?.onProgress?.(0, total);
    let cursor = 0;
    const worker = async () => {
      while (cursor < files.length) {
        if (pace.due()) await pace.rest();
        // Another worker may have taken the last file meanwhile.
        const file = files[cursor++];
        if (!file) return;
        const known = this.fromCache(file, options?.cache?.[file.path]);
        if (!known && this.isTooLarge(file.stat.size)) options?.onTooLarge?.(file.path);
        else result[file.path] = known ?? await this.readFile(file);
        scanned += 1;
        options?.onProgress?.(scanned, total);
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.concurrency, files.length) }, worker));
    return result;
  }

  isTooLarge(bytes: number): boolean {
    return bytes > this.maxBytes;
  }

  /** Text only when it holds exactly the bytes on disk; otherwise the bytes themselves. */
  async read(path: string, forceBinary = false): Promise<string | ArrayBuffer> {
    const file = this.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) throw new Error(t("isNoLongerOnThisDevice", { path }));
    if (this.isTooLarge(file.stat.size)) throw new Error(t("theFileIsTooLargeFor"));
    const bytes = await this.vault.readBinary(file);
    return forceBinary ? bytes : contentFor(path, bytes);
  }

  async readText(path: string): Promise<string> {
    const file = this.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) throw new Error(t("isNoLongerOnThisDevice", { path }));
    return this.vault.read(file);
  }

  private fromCache(file: TFile, cached?: ScanCacheEntry): LocalFileMeta | undefined {
    if (!cached || cached.mtime !== file.stat.mtime || cached.size !== file.stat.size) return undefined;
    const { mtime, size, hash } = cached;
    return { path: file.path, hash, size, extension: getExtension(file.path), mtime, isText: isLikelyText(file.path) };
  }

  private async readFile(file: TFile): Promise<LocalFileMeta> {
    // Taken before reading: if the file is saved meanwhile, the next scan sees another time and reads it again.
    const { mtime } = file.stat;
    // Always the raw bytes: reading as text can silently change what is not valid UTF-8.
    const content = await this.vault.readBinary(file);
    return {
      path: file.path,
      hash: await sha256Hex(content),
      size: content.byteLength,
      extension: getExtension(file.path),
      mtime,
      isText: isLikelyText(file.path)
    };
  }
}
