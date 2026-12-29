import { requestUrl, RequestUrlParam, RequestUrlResponse } from "obsidian";
import { t } from "./strings";

const REQUEST_RETRY_COUNT = 3;
const REQUEST_RETRY_DELAY_MS = 1000;
const REQUEST_TIMEOUT_MS = 60000;
/** Large files get extra time: this is a slow mobile connection, in bytes per second. */
const SLOWEST_TRANSFER_RATE = 64 * 1024;

export type GoogleRequestLimits = {
  /** Bytes to send or receive; longer transfers get a longer timeout. */
  bytes?: number;
  /** False when repeating the request after a timeout could create something twice. */
  retryTimeout?: boolean;
};

export async function requestGoogleUrl(options: RequestUrlParam, limits: GoogleRequestLimits = {}): Promise<RequestUrlResponse> {
  const timeoutMs = REQUEST_TIMEOUT_MS + Math.ceil(((limits.bytes ?? 0) / SLOWEST_TRANSFER_RATE) * 1000);
  let lastError: unknown;
  for (let attempt = 0; attempt < REQUEST_RETRY_COUNT; attempt++) {
    if (attempt > 0) {
      await new Promise(resolve => window.setTimeout(resolve, REQUEST_RETRY_DELAY_MS * attempt));
    }
    try {
      return await withTimeout(requestUrl(options), timeoutMs);
    } catch (error) {
      lastError = error;
      const repeatable = isDnsResolutionError(error) || (limits.retryTimeout !== false && isTimeoutError(error));
      if (repeatable && attempt < REQUEST_RETRY_COUNT - 1) continue;
      throw error;
    }
  }
  throw lastError;
}

/**
 * requestUrl() has no abort/timeout support, so a stalled connection (e.g. a network blip mid-transfer)
 * can leave its promise pending forever, silently freezing the whole sync with no error and no progress.
 * Racing it against a timer bounds the wait; the underlying request may still finish in the background,
 * which is harmless since we stop relying on its result once we've moved on to a retry.
 */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    // No status on purpose: a timeout has already been retried here and must not be retried again by the queue.
    const timer = window.setTimeout(() => reject(new ConnectionError(t("googleDriveRequestTimedOutAfter", { seconds: Math.round(ms / 1000) }), true)), ms);
    promise.then(
      (value) => { window.clearTimeout(timer); resolve(value); },
      (error) => { window.clearTimeout(timer); reject(error instanceof Error ? error : new Error(String(error))); }
    );
  });
}

/**
 * What a failed Drive request means for the sync:
 * - "full": the account has no space left, further uploads are pointless;
 * - "auth": the sign-in is no longer accepted, every request will fail;
 * - "rate": too many requests, worth retrying later;
 * - "access": this one file or folder is off limits;
 * - "missing": the file no longer exists.
 */
export type GoogleErrorKind = "full" | "auth" | "rate" | "access" | "missing" | "other";

/** Google could not be reached or did not answer in time; the message may be in any language. */
export class ConnectionError extends Error {
  constructor(message: string, readonly timedOut = false) {
    super(message);
    this.name = "ConnectionError";
  }
}

export class GoogleApiError extends Error {
  constructor(message: string, readonly kind: GoogleErrorKind, readonly status: number, readonly reason?: string, readonly action?: string) {
    super(message);
    this.name = "GoogleApiError";
  }
}

const RATE_REASONS = new Set(["rateLimitExceeded", "userRateLimitExceeded", "sharingRateLimitExceeded", "backendError"]);

/** Turns a failed Drive response into an error a person can act on. */
export function googleApiError(response: Pick<RequestUrlResponse, "status" | "json">, action: string): GoogleApiError {
  const { status } = response;
  const reason = errorReason(response);
  if (reason === "storageQuotaExceeded" || status === 507) {
    return new GoogleApiError(t("googleDriveIsFullFreeUp"), "full", status, reason, action);
  }
  if (status === 401) return signInError(reason);
  if (reason === "accessNotConfigured" || reason === "SERVICE_DISABLED") {
    return new GoogleApiError(t("googleDriveIsNotSwitchedOn"), "access", status, reason, action);
  }
  if (status === 429 || (status === 403 && (reason === undefined || RATE_REASONS.has(reason)))) {
    return new GoogleApiError(t("googleDriveIsReceivingTooMany"), "rate", status, reason, action);
  }
  if (status === 403) {
    return new GoogleApiError(t("googleDriveDidNotAllowThis", { reason }), "access", status, reason, action);
  }
  if (status === 404) return new GoogleApiError(t("theFileIsNoLongerOn"), "missing", status, reason, action);
  return new GoogleApiError(t("googleDriveHasAProblemRight", { status }), "other", status, reason, action);
}

export function signInError(reason?: string): GoogleApiError {
  return new GoogleApiError(t("googleNoLongerAcceptsThisSign2"), "auth", 401, reason);
}

export function googleErrorKind(error: unknown): GoogleErrorKind | undefined {
  return error instanceof GoogleApiError ? error.kind : undefined;
}

function errorReason(response: Pick<RequestUrlResponse, "json">): string | undefined {
  try {
    // Obsidian parses `json` lazily and throws when the answer is not JSON.
    const body = response.json as { error?: { errors?: { reason?: string }[]; status?: string } } | undefined;
    return body?.error?.errors?.[0]?.reason ?? body?.error?.status;
  } catch {
    return undefined;
  }
}

export function formatRequestError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function isDnsResolutionError(error: unknown): boolean {
  return /UnknownHostException|Unable to resolve host|ERR_NAME_NOT_RESOLVED/i.test(formatRequestError(error));
}

export function isTimeoutError(error: unknown): boolean {
  return error instanceof ConnectionError && error.timedOut;
}

/** The connection itself failed; Google never answered. */
export function isNetworkError(error: unknown): boolean {
  if (error instanceof GoogleApiError) return false;
  return error instanceof ConnectionError || isDnsResolutionError(error)
    || /net::ERR_|offline|network|time(d )?out|failed to fetch|failed to connect|ECONN|ENOTFOUND|EAI_AGAIN|socket|connection (was )?(lost|reset|abort)/i.test(formatRequestError(error));
}
