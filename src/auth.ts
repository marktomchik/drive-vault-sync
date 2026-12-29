import type { Server } from "http";
import { Platform, Plugin, RequestUrlParam, RequestUrlResponse } from "obsidian";
import { explainError } from "./errors";
import { ConnectionError, formatRequestError, isDnsResolutionError, isNetworkError, requestGoogleUrl } from "./googleRequest";
import { DRIVE_SCOPE, FULL_DRIVE_SCOPE, PluginData, StoredAuth } from "./types";
import { sleep } from "./utils";
import { t } from "./strings";

const DEVICE_ENDPOINT = "https://oauth2.googleapis.com/device/code";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke";
const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const BROWSER_SIGN_IN_TIMEOUT_MS = 5 * 60 * 1000;
const DRIVE_ABOUT_ENDPOINT = "https://www.googleapis.com/drive/v3/about?fields=user";
const GOOGLE_ACCOUNTS_ENDPOINT = "https://accounts.google.com/.well-known/openid-configuration";

type DeviceResponse = {
  device_code: string;
  user_code: string;
  verification_url?: string;
  verification_uri?: string;
  verification_url_complete?: string;
  verification_uri_complete?: string;
  expires_in: number;
  interval?: number;
};

type TokenResponse = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  token_type?: string;
  error?: string;
  error_description?: string;
};

export type DeviceFlowSession = {
  device: DeviceResponse;
  cancel: () => void;
  done: Promise<StoredAuth>;
};

export type NetworkDiagnosticResult = {
  name: string;
  host: string;
  url: string;
  method: string;
  ok: boolean;
  reachable: boolean;
  expectedErrorResponse?: boolean;
  note?: string;
  status?: number;
  statusText?: string;
  responseError?: string;
  responseDescription?: string;
  responsePreview?: string;
  durationMs: number;
  error?: string;
};

type NetworkDiagnosticTest = {
  name: string;
  host: string;
  request: RequestUrlParam;
  expectedError?: string;
  note?: string;
};

export async function runGoogleNetworkDiagnostics(clientId: string, clientSecret: string): Promise<NetworkDiagnosticResult[]> {
  const tests: NetworkDiagnosticTest[] = [
    {
      name: t("oauthDeviceEndpoint"),
      host: "oauth2.googleapis.com",
      request: {
        url: DEVICE_ENDPOINT,
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: clientId.trim() || "diagnostic-client-id", scope: DRIVE_SCOPE }).toString(),
        throw: false
      }
    },
    {
      name: t("oauthTokenEndpoint"),
      host: "oauth2.googleapis.com",
      request: {
        url: TOKEN_ENDPOINT,
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: clientId.trim() || "diagnostic-client-id",
          client_secret: clientSecret.trim() || "diagnostic-client-secret",
          refresh_token: "diagnostic-refresh-token",
          grant_type: "refresh_token"
        }).toString(),
        throw: false
      },
      expectedError: "invalid_grant",
      note: t("expectedForThisDiagnosticRequestBecause")
    },
    {
      name: t("driveApiEndpoint"),
      host: "www.googleapis.com",
      request: {
        url: DRIVE_ABOUT_ENDPOINT,
        method: "GET",
        throw: false
      }
    },
    {
      name: t("googleAccountsEndpoint"),
      host: "accounts.google.com",
      request: {
        url: GOOGLE_ACCOUNTS_ENDPOINT,
        method: "GET",
        throw: false
      }
    }
  ];

  const results: NetworkDiagnosticResult[] = [];
  for (const test of tests) {
    const startedAt = Date.now();
    try {
      const response = await requestGoogleUrl(test.request);
      const body = readDiagnosticBody(response);
      const parsed = parseDiagnosticBody(body);
      const expectedErrorResponse = test.expectedError !== undefined && parsed.error === test.expectedError;
      results.push({
        name: test.name,
        host: test.host,
        url: String(test.request.url),
        method: test.request.method ?? "GET",
        ok: response.status >= 200 && response.status < 300,
        reachable: true,
        expectedErrorResponse,
        note: expectedErrorResponse ? test.note : undefined,
        status: response.status,
        statusText: response.status >= 200 && response.status < 300 ? "HTTP success" : "HTTP error response",
        responseError: parsed.error,
        responseDescription: parsed.error_description ?? parsed.message,
        responsePreview: parsed.preview,
        durationMs: Date.now() - startedAt
      });
    } catch (error) {
      results.push({
        name: test.name,
        host: test.host,
        url: String(test.request.url),
        method: test.request.method ?? "GET",
        ok: false,
        reachable: false,
        durationMs: Date.now() - startedAt,
        error: formatRequestError(error)
      });
    }
  }
  return results;
}

/** Handle of a running browser sign-in. */
export type BrowserFlowSession = {
  authUrl: string;
  cancel: () => void;
  done: Promise<StoredAuth>;
};

type NodeHttp = { createServer(): Server };

export function hasFullDriveScope(auth?: StoredAuth): boolean {
  return (auth?.scope ?? "").split(/\s+/).includes(FULL_DRIVE_SCOPE);
}

/** Browser sign-in needs a local web server for Google's redirect, so it exists only on desktop. */
export function canUseBrowserFlow(): boolean {
  return Platform.isDesktopApp && nodeHttp() !== undefined;
}

function nodeHttp(): NodeHttp | undefined {
  try {
    const nodeRequire = (window as unknown as { require?: (id: string) => unknown }).require;
    return nodeRequire ? (nodeRequire("http") as NodeHttp) : undefined;
  } catch {
    return undefined;
  }
}

/** The query of a request for exactly `/`, or undefined when the address makes no sense. */
function redirectParams(address: string | undefined, base: string): URLSearchParams | undefined {
  if (!address?.startsWith("/?")) return undefined;
  try {
    return new URL(address, base).searchParams;
  } catch {
    return undefined;
  }
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomBase64Url(byteCount: number): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(byteCount)));
}

async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

const signedInPage = () => `<!doctype html><html><head><meta charset="utf-8"><title>Drive Vault Sync</title></head>
<body style="font-family:system-ui,sans-serif;text-align:center;padding:48px">
<h2>${t("signedIn")}</h2><p>${t("youCanCloseThisTabAnd")}</p></body></html>`;
const signInFailedPage = () => `<!doctype html><html><head><meta charset="utf-8"><title>Drive Vault Sync</title></head>
<body style="font-family:system-ui,sans-serif;text-align:center;padding:48px">
<h2>${t("signInDidNotFinish")}</h2><p>${t("returnToObsidianAndTryAgain")}</p></body></html>`;

const FATAL_TOKEN_ERRORS = new Set(["invalid_grant", "invalid_client", "unauthorized_client", "invalid_scope"]);
const REFRESH_ATTEMPTS = 3;
const REFRESH_RETRY_DELAY_MS = 2000;

export class GoogleAuth {
  private auth?: StoredAuth;
  private refreshing?: Promise<void>;
  /** Awaited before a new sign-in replaces the current one, so the account never changes in the middle of a sync. */
  beforeReplace?: () => Promise<void>;

  constructor(
    private plugin: Plugin,
    private getClientId: () => string,
    private getClientSecret: () => string,
    private getDesktopClientId: () => string,
    private getDesktopClientSecret: () => string,
    private savePluginData: (data: Partial<PluginData>) => Promise<void>,
    private markDisconnected: () => Promise<void>
  ) {}

  setAuth(auth?: StoredAuth) {
    this.auth = auth;
  }

  getAuth(): StoredAuth | undefined {
    return this.auth;
  }

  async startDeviceFlow(): Promise<DeviceFlowSession> {
    const clientId = this.requireClientId();
    this.requireClientSecret();
    const response = await this.requestGoogle({
      url: DEVICE_ENDPOINT,
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientId, scope: DRIVE_SCOPE }).toString(),
      throw: false
    }, "oauth2.googleapis.com");
    if (response.status < 200 || response.status >= 300) {
      throw new Error(this.formatTokenError(readTokenError(response), response.status));
    }
    const device = response.json as DeviceResponse;
    let cancelled = false;
    const done = this.pollForToken(device, () => cancelled);
    return {
      device,
      cancel: () => {
        cancelled = true;
      },
      done
    };
  }

  /**
   * Signs in through the system browser with a "Desktop app" OAuth client: a one-time local web
   * server receives Google's redirect, and PKCE plus `state` tie the answer to this request.
   * Only full access lets the plugin see files that other apps put into the vault folder.
   */
  async startBrowserFlow(fullAccess = false): Promise<BrowserFlowSession> {
    const clientId = this.getDesktopClientId().trim();
    const clientSecret = this.getDesktopClientSecret().trim();
    if (!clientId || !clientSecret) throw new Error(t("enterTheClientIdAndClient2"));
    const http = nodeHttp();
    if (!Platform.isDesktopApp || !http) throw new Error(t("browserSignInWorksOnlyIn"));
    const verifier = randomBase64Url(48);
    const challenge = await pkceChallenge(verifier);
    const state = randomBase64Url(24);
    const server = http.createServer();
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    server.on("error", (error) => fail(error));
    const address = server.address();
    const redirectUri = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;

    let settled = false;
    let fail: (error: Error) => void = () => {};
    const closeServer = () => {
      try {
        server.close();
      } catch {
        // Already closed.
      }
    };
    const done = new Promise<StoredAuth>((resolve, reject) => {
      fail = (error) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeout);
        closeServer();
        reject(error);
      };
      const timeout = window.setTimeout(() => fail(new Error(t("googleDidNotAnswerInTime"))), BROWSER_SIGN_IN_TIMEOUT_MS);
      server.on("request", (request, response) => {
        // Any page or program on this computer can call this address. Only an answer with our `state` is Google's;
        // everything else is turned away without ending the sign-in.
        const params = redirectParams(request.url, redirectUri);
        if (request.method !== "GET" || params?.get("state") !== state) {
          response.writeHead(404, { Connection: "close" });
          response.end();
          return;
        }
        const code = params.get("code");
        const error = params.get("error");
        const ok = !error && !!code;
        response.writeHead(ok ? 200 : 400, { "Content-Type": "text/html; charset=utf-8", Connection: "close" });
        response.end(ok ? signedInPage() : signInFailedPage());
        if (settled) return;
        if (error === "access_denied") return fail(new Error(t("accessWasNotAllowedOnGoogles")));
        if (error || !code) return fail(new Error(error ? t("googleRefusedTheSignInCheck", { part: error.slice(0, 100) }) : t("googleSentAnIncompleteAnswerPress")));
        settled = true;
        window.clearTimeout(timeout);
        closeServer();
        this.exchangeAuthorizationCode(code, verifier, redirectUri, clientId, clientSecret).then(resolve, reject);
      });
    });
    const query = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: fullAccess ? FULL_DRIVE_SCOPE : DRIVE_SCOPE,
      access_type: "offline",
      prompt: "consent",
      code_challenge: challenge,
      code_challenge_method: "S256",
      state
    });
    return {
      authUrl: `${AUTH_ENDPOINT}?${query.toString()}`,
      cancel: () => fail(new Error(t("signInCancelledNothingWasChanged"))),
      done
    };
  }

  private async exchangeAuthorizationCode(
    code: string,
    verifier: string,
    redirectUri: string,
    clientId: string,
    clientSecret: string
  ): Promise<StoredAuth> {
    const response = await this.requestGoogle({
      url: TOKEN_ENDPOINT,
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
        code_verifier: verifier
      }).toString(),
      throw: false
    }, "oauth2.googleapis.com");
    const body = (response.json ?? {}) as TokenResponse;
    if (response.status < 200 || response.status >= 300 || !body.access_token) {
      throw new Error(this.formatTokenError(body, response.status));
    }
    return this.storeNewSignIn(body, body.access_token, clientId, clientSecret);
  }

  async getValidAccessToken(): Promise<string> {
    if (!this.auth?.access_token) throw new Error(t("googleDriveIsNotConnectedOpen"));
    if (this.auth.expires_at - Date.now() > 60000) return this.auth.access_token;
    await this.refresh();
    if (!this.auth?.access_token) throw new Error(t("googleDriveIsNotConnectedOpen"));
    return this.auth.access_token;
  }

  /** Asks Google for a new access token even though the current one has not expired yet (Google rejected it). */
  async renewAccessToken(): Promise<string> {
    await this.refresh();
    if (!this.auth?.access_token) throw new Error(t("googleDriveIsNotConnectedOpen"));
    return this.auth.access_token;
  }

  private async storeNewSignIn(body: TokenResponse, accessToken: string, clientId: string, clientSecret: string): Promise<StoredAuth> {
    const scopes = (body.scope ?? "").split(/\s+/);
    if (!scopes.includes(DRIVE_SCOPE) && !scopes.includes(FULL_DRIVE_SCOPE)) {
      throw new Error(t("googleDidNotAllowAccessTo"));
    }
    const auth: StoredAuth = {
      access_token: accessToken,
      refresh_token: body.refresh_token,
      expires_at: Date.now() + Math.max(0, body.expires_in ?? 3600) * 1000,
      scope: body.scope,
      token_type: body.token_type,
      client_id: clientId,
      client_secret: clientSecret
    };
    await this.beforeReplace?.();
    this.auth = auth;
    await this.savePluginData({ auth });
    return auth;
  }

  /**
   * Cancels the access at Google. It ends for every device that uses the same Google Cloud project.
   * False when Google could not confirm it.
   */
  async revoke(): Promise<boolean> {
    const token = this.auth?.refresh_token ?? this.auth?.access_token;
    if (!token) return true;
    try {
      const response = await requestGoogleUrl({
        url: REVOKE_ENDPOINT,
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token }).toString(),
        throw: false
      });
      if (response.status >= 200 && response.status < 300) return true;
      // Google no longer knows the token: there is nothing left to cancel.
      return (response.json as TokenResponse | undefined)?.error === "invalid_token";
    } catch {
      return false;
    }
  }

  async getAccountLabel(): Promise<string | undefined> {
    try {
      const token = await this.getValidAccessToken();
      // The drive.file scope cannot read the OpenID userinfo endpoint, but Drive's `about` works.
      const response = await this.requestGoogle({
        url: "https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress)",
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
        throw: false
      }, "www.googleapis.com");
      if (response.status >= 200 && response.status < 300) {
        const body = response.json as { user?: { emailAddress?: string; displayName?: string } };
        return body.user?.emailAddress ?? body.user?.displayName;
      }
    } catch {
      return undefined;
    }
    return undefined;
  }

  private async pollForToken(device: DeviceResponse, isCancelled: () => boolean): Promise<StoredAuth> {
    const clientId = this.requireClientId();
    const clientSecret = this.requireClientSecret();
    let intervalMs = Math.max(1, device.interval ?? 5) * 1000;
    const expiresAt = Date.now() + device.expires_in * 1000;
    while (Date.now() < expiresAt) {
      if (isCancelled()) throw new Error(t("signInCancelledNothingWasChanged"));
      await sleep(intervalMs);
      if (isCancelled()) throw new Error(t("signInCancelledNothingWasChanged"));
      const response = await this.requestGoogle({
        url: TOKEN_ENDPOINT,
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          device_code: device.device_code,
          grant_type: "urn:ietf:params:oauth:grant-type:device_code"
        }).toString(),
        throw: false
      }, "oauth2.googleapis.com");
      const body = response.json as TokenResponse;
      if (response.status >= 200 && response.status < 300 && body.access_token) {
        return this.storeNewSignIn(body, body.access_token, clientId, clientSecret);
      }
      if (body.error === "authorization_pending") continue;
      if (body.error === "slow_down") {
        intervalMs += 5000;
        continue;
      }
      if (body.error === "expired_token") throw new Error(t("theCodeHasExpiredPressConnect"));
      if (body.error === "access_denied") throw new Error(t("accessWasNotAllowedOnGoogles"));
      throw new Error(this.formatTokenError(body, response.status));
    }
    throw new Error(t("theCodeHasExpiredPressConnect"));
  }

  /** Single-flight refresh: concurrent callers share one token request instead of racing. */
  private async refresh(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = this.doRefresh().finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }

  private async doRefresh(): Promise<void> {
    if (!this.auth?.refresh_token) {
      await this.markDisconnected();
      throw new Error(t("thisGoogleSignInIsNo"));
    }
    // Tokens are refreshed with the client that issued them; older sign-ins did not store it.
    const clientId = this.auth.client_id?.trim() || this.requireClientId();
    const clientSecret = this.auth.client_secret?.trim() || this.requireClientSecret();
    let lastError = "";
    let offline = false;
    for (let attempt = 0; attempt < REFRESH_ATTEMPTS; attempt++) {
      if (attempt > 0) await sleep(REFRESH_RETRY_DELAY_MS * attempt);
      let response: RequestUrlResponse;
      try {
        response = await this.requestGoogle({
          url: TOKEN_ENDPOINT,
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            client_id: clientId,
            client_secret: clientSecret,
            refresh_token: this.auth.refresh_token,
            grant_type: "refresh_token"
          }).toString(),
          throw: false
        }, "oauth2.googleapis.com");
      } catch (error) {
        // Transient network failure: keep the session and retry.
        lastError = explainError(error);
        offline = isNetworkError(error);
        continue;
      }
      const body = (response.json ?? {}) as TokenResponse;
      if (response.status >= 200 && response.status < 300 && body.access_token) {
        this.auth = {
          ...this.auth,
          access_token: body.access_token,
          expires_at: Date.now() + Math.max(0, body.expires_in ?? 3600) * 1000,
          scope: body.scope ?? this.auth.scope,
          token_type: body.token_type ?? this.auth.token_type
        };
        await this.savePluginData({ auth: this.auth });
        return;
      }
      if (body.error && FATAL_TOKEN_ERRORS.has(body.error)) {
        // Only definitive OAuth rejections disconnect the account.
        await this.markDisconnected();
        throw new Error(this.formatTokenError(body, response.status));
      }
      lastError = this.formatTokenError(body, response.status);
      offline = false;
    }
    const failure = t("googleDidNotConfirmTheSign", { lastError });
    throw offline ? new ConnectionError(failure) : new Error(failure);
  }

  private requireClientId(): string {
    const clientId = this.getClientId().trim();
    if (!clientId) throw new Error(t("enterTheClientIdInThe"));
    return clientId;
  }

  private requireClientSecret(): string {
    const clientSecret = this.getClientSecret().trim();
    if (!clientSecret) throw new Error(t("enterTheClientSecretInThe"));
    return clientSecret;
  }

  /** Google's own texts are written for developers; these say what to press. */
  private formatTokenError(body: TokenResponse, status: number): string {
    const details = `${body.error ?? ""} ${body.error_description ?? ""}`.toLowerCase();
    if (details.includes("client secret") || details.includes("client_secret")) {
      return t("googleDidNotAcceptTheClient");
    }
    if (/invalid_client|unauthorized_client|deleted_client/.test(details)) {
      return t("googleDoesNotAcceptThisKey");
    }
    if (details.includes("invalid_grant")) return t("thisGoogleSignInIsNo");
    return t("googleRefusedTheSignInTry", { value: body.error_description || body.error || status });
  }

  private async requestGoogle(options: RequestUrlParam, host: string): Promise<RequestUrlResponse> {
    try {
      return await requestGoogleUrl(options);
    } catch (error) {
      throw this.formatNetworkError(error, host);
    }
  }

  private formatNetworkError(error: unknown, host: string): Error {
    const message = formatRequestError(error);
    if (isDnsResolutionError(error)) {
      return new ConnectionError(t("thisDeviceCannotFindGoogleCheck", { host }));
    }
    return error instanceof Error ? error : new Error(message);
  }
}

/** An error page is not always JSON. */
function readTokenError(response: RequestUrlResponse): TokenResponse {
  try {
    return (response.json ?? {}) as TokenResponse;
  } catch {
    return {};
  }
}

function readDiagnosticBody(response: RequestUrlResponse): string {
  if (typeof response.text === "string") return response.text;
  try {
    if (response.json !== undefined) return JSON.stringify(response.json);
  } catch {
    return "";
  }
  return "";
}

function parseDiagnosticBody(body: string): { error?: string; error_description?: string; message?: string; preview?: string } {
  if (!body) return {};
  try {
    const parsed = JSON.parse(body) as {
      error?: string | { message?: string; status?: string };
      error_description?: string;
      message?: string;
    };
    const error = typeof parsed.error === "string" ? parsed.error : parsed.error?.status;
    const message = parsed.message ?? (typeof parsed.error === "object" ? parsed.error.message : undefined);
    return {
      error,
      error_description: parsed.error_description,
      message,
      preview: truncateDiagnosticText(body)
    };
  } catch {
    return { preview: truncateDiagnosticText(body.replace(/\s+/g, " ").trim()) };
  }
}

function truncateDiagnosticText(value: string): string | undefined {
  if (!value) return undefined;
  return value.length > 220 ? `${value.slice(0, 220)}...` : value;
}
