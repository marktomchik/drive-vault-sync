import { GoogleApiError } from "./googleRequest";
import { sleep } from "./utils";

const MAX_RETRIES = 5;
const FIRST_BREAK_MS = 750;
const LONGEST_BREAK_MS = 30_000;

/**
 * Lets only a few requests to Google run side by side and repeats those that failed for a passing reason.
 * When Google asks to slow down, every request waits: the others would be refused too and make the break longer.
 */
export class RequestQueue {
  private busy = 0;
  private waiting: (() => void)[] = [];
  private pausedUntil = 0;

  constructor(private limit: number) {}

  setConcurrency(limit: number): void {
    this.limit = Math.max(1, limit);
    while (this.busy < this.limit && this.waiting.length > 0) {
      this.busy += 1;
      this.waiting.shift()?.();
    }
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.busy < this.limit) this.busy += 1;
    else await new Promise<void>((resolve) => { this.waiting.push(resolve); });
    try {
      return await this.repeatWhileTemporary(task);
    } finally {
      this.leave();
    }
  }

  /** The place goes straight to the next request in line, unless the limit was lowered meanwhile. */
  private leave(): void {
    const next = this.busy <= this.limit ? this.waiting.shift() : undefined;
    if (next) next();
    else this.busy -= 1;
  }

  private async repeatWhileTemporary<T>(task: () => Promise<T>): Promise<T> {
    for (let failed = 0; ; failed += 1) {
      const pause = this.pausedUntil - Date.now();
      if (pause > 0) await sleep(pause);
      try {
        return await task();
      } catch (error) {
        const problem = temporaryProblem(error);
        if (!problem || failed === MAX_RETRIES) throw error;
        const breakMs = Math.min(LONGEST_BREAK_MS, FIRST_BREAK_MS * 2 ** failed) + Math.random() * 350;
        if (problem === "too-many") this.pausedUntil = Math.max(this.pausedUntil, Date.now() + breakMs);
        else await sleep(breakMs);
      }
    }
  }
}

/** A full Drive, a revoked sign-in or a forbidden file stays that way, so those are not repeated. */
function temporaryProblem(error: unknown): "too-many" | "server" | undefined {
  if (!(error instanceof GoogleApiError)) return undefined;
  if (error.kind === "rate") return "too-many";
  return error.status >= 500 && error.kind !== "full" ? "server" : undefined;
}
