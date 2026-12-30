import { AuthorizationCode, requestInBrowser } from "./browserSignIn";
import { explainError } from "./errors";
import { ConnectionError, isDnsResolutionError, isNetworkError, requestGoogleUrl } from "./googleRequest";
import { DRIVE_SCOPE, FULL_DRIVE_SCOPE, StoredAuth } from "./types";
import { sleep } from "./utils";
import { t } from "./strings";

const SIGN_IN_SERVICE = "oauth2.googleapis.com";
export const SIGN_IN_PAGE_HOST = "accounts.google.com";
export const DEVICE_CODE_URL = `https://${SIGN_IN_SERVICE}/device/code`;
export const TOKEN_URL = `https://${SIGN_IN_SERVICE}/token`;
const REVOKE_URL = `https://${SIGN_IN_SERVICE}/revoke`;
const SIGN_IN_PAGE = `https://${SIGN_IN_PAGE_HOST}/o/oauth2/v2/auth`;
const DRIVE_HOST = "www.googleapis.com";
const ACCOUNT_URL = `https://${DRIVE_HOST}/drive/v3/about?fields=user(displayName,emailAddress)`;

/** A token this close to its end may expire while a request is on its way. */
const RENEW_BEFORE_MS = 60_000;
const RENEW_ATTEMPTS = 3;
const RENEW_PAUSE_MS = 2000;
/** Google will never accept this sign-in again; any other refusal may pass. */
const FINAL_REFUSALS = new Set(["invalid_grant", "invalid_client", "unauthorized_client", "invalid_scope"]);

/** An OAuth client from Google Cloud. */
export type OAuthClient = { id: string; secret: string };

export type AuthOptions = {
  /** "TVs and Limited Input devices": sign-in with a code, works everywhere. */
  codeClient: () => OAuthClient;
  /** "Desktop app": sign-in in the browser of a computer. */
  browserClient: () => OAuthClient;
  save: (auth: StoredAuth) => Promise<void>;
  /** Google no longer accepts the stored sign-in. */
  onRejected: () => Promise<void>;
  /** Awaited before a new sign-in replaces the current one, so the account never changes in the middle of a sync. */
  beforeReplace?: () => Promise<void>;
};

/** Handle of a sign-in that waits for the person. */
export type SignIn = {
  /** Google's page, with everything filled in when Google allows that. */
  url: string;
  cancel: () => void;
  done: Promise<StoredAuth>;
};

export type CodeSignIn = SignIn & { code: string; expiresInSeconds: number; pageHasCode: boolean };

type TokenAnswer = { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; token_type?: string };
type Refusal = { error?: string; error_description?: string };
type Answer<T> = { ok: boolean; status: number; body: T & Refusal };

type DeviceCode = {
  device_code: string;
  user_code: string;
  expires_in: number;
  interval?: number;
  // Google has used both spellings.
  verification_url?: string;
  verification_uri?: string;
  verification_url_complete?: string;
  verification_uri_complete?: string;
};

export function hasFullDriveScope(auth?: StoredAuth): boolean {
  return scopesOf(auth?.scope).includes(FULL_DRIVE_SCOPE);
}

const scopesOf = (scope = ""): string[] => scope.split(/\s+/);

/** Google's sign-in for this device: gets it, keeps the access token fresh, and gives it back. */
export class GoogleAuth {
  private auth?: StoredAuth;
  private renewal?: Promise<string>;

  constructor(private options: AuthOptions) {}

  setAuth(auth?: StoredAuth) {
    this.auth = auth;
  }

  getAuth(): StoredAuth | undefined {
    return this.auth;
  }

  // ---- Signing in -----------------------------------------------------------

  /** Shows a code that is entered on Google's page, on this or any other device. */
  async startDeviceFlow(): Promise<CodeSignIn> {
    const client = this.codeClient();
    const { ok, status, body } = await postForm<DeviceCode>(DEVICE_CODE_URL, { client_id: client.id, scope: DRIVE_SCOPE });
    if (!ok) throw refused(body, status);
    const ready = body.verification_url_complete ?? body.verification_uri_complete;
    const waiting = { cancelled: false };
    return {
      code: body.user_code,
      expiresInSeconds: body.expires_in,
      url: ready ?? body.verification_url ?? body.verification_uri ?? "",
      pageHasCode: ready !== undefined,
      cancel: () => { waiting.cancelled = true; },
      done: this.waitForCode(body, client, waiting)
    };
  }

  /**
   * Signs in through the system browser with a "Desktop app" client.
   * Only full access lets the plugin see files that other apps put into the vault folder.
   */
  async startBrowserFlow(fullAccess = false): Promise<SignIn> {
    const client = trimmed(this.options.browserClient());
    if (!client.id || !client.secret) throw new Error(t("enterTheClientIdAndClient2"));
    const { url, answer, cancel } = await requestInBrowser(SIGN_IN_PAGE, client.id, fullAccess ? FULL_DRIVE_SCOPE : DRIVE_SCOPE);
    return { url, cancel, done: answer.then((received) => this.exchangeCode(received, client)) };
  }

  private async waitForCode(device: DeviceCode, client: OAuthClient, waiting: { cancelled: boolean }): Promise<StoredAuth> {
    const deadline = Date.now() + device.expires_in * 1000;
    let pause = Math.max(1, device.interval ?? 5) * 1000;
    while (Date.now() < deadline) {
      await sleep(pause);
      if (waiting.cancelled) throw new Error(t("signInCancelledNothingWasChanged"));
      const { ok, status, body } = await requestToken(client, { grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: device.device_code });
      if (ok) return this.accept(body, client);
      if (body.error === "slow_down") pause += 5000;
      else if (body.error === "access_denied") throw new Error(t("accessWasNotAllowedOnGoogles"));
      else if (body.error === "expired_token") break;
      else if (body.error !== "authorization_pending") throw refused(body, status);
    }
    throw new Error(t("theCodeHasExpiredPressConnect"));
  }

  private async exchangeCode({ code, verifier, redirectUri }: AuthorizationCode, client: OAuthClient): Promise<StoredAuth> {
    const { ok, status, body } = await requestToken(client, { grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: redirectUri });
    if (!ok) throw refused(body, status);
    return this.accept(body, client);
  }

  /** A new sign-in replaces the old one only when it can do the job. */
  private async accept(answer: TokenAnswer, client: OAuthClient): Promise<StoredAuth> {
    const scopes = scopesOf(answer.scope);
    if (!scopes.includes(DRIVE_SCOPE) && !scopes.includes(FULL_DRIVE_SCOPE)) throw new Error(t("googleDidNotAllowAccessTo"));
    const auth: StoredAuth = {
      ...tokenFrom(answer),
      refresh_token: answer.refresh_token,
      scope: answer.scope,
      token_type: answer.token_type,
      client_id: client.id,
      client_secret: client.secret
    };
    await this.options.beforeReplace?.();
    this.auth = auth;
    await this.options.save(auth);
    return auth;
  }

  // ---- Using the sign-in ----------------------------------------------------

  async getValidAccessToken(): Promise<string> {
    if (!this.auth?.access_token) throw new Error(t("googleDriveIsNotConnectedOpen"));
    return this.auth.expires_at - Date.now() > RENEW_BEFORE_MS ? this.auth.access_token : this.renewAccessToken();
  }

  /** Asks Google for a new access token, once for everybody who needs it at the moment. */
  renewAccessToken(): Promise<string> {
    this.renewal ??= this.renew().finally(() => { this.renewal = undefined; });
    return this.renewal;
  }

  private async renew(): Promise<string> {
    const { auth } = this;
    if (!auth) throw new Error(t("googleDriveIsNotConnectedOpen"));
    if (!auth.refresh_token) {
      await this.options.onRejected();
      throw new Error(t("thisGoogleSignInIsNo"));
    }
    // Only the client that issued a sign-in can renew it; sign-ins from 1.0.x do not name theirs.
    const issuer = trimmed({ id: auth.client_id ?? "", secret: auth.client_secret ?? "" });
    const client = issuer.id && issuer.secret ? issuer : this.codeClient(issuer);
    let failure: { text: string; offline: boolean } = { text: "", offline: false };
    for (let attempt = 0; attempt < RENEW_ATTEMPTS; attempt += 1) {
      if (attempt > 0) await sleep(attempt * RENEW_PAUSE_MS);
      let answer: Answer<TokenAnswer>;
      try {
        answer = await requestToken(client, { grant_type: "refresh_token", refresh_token: auth.refresh_token });
      } catch (error) {
        failure = { text: explainError(error), offline: isNetworkError(error) };
        continue;
      }
      const { ok, status, body } = answer;
      if (ok) return this.keepRenewed(auth, body);
      if (FINAL_REFUSALS.has(body.error ?? "")) {
        if (this.auth === auth) await this.options.onRejected();
        throw refused(body, status);
      }
      failure = { text: refused(body, status).message, offline: false };
    }
    const message = t("googleDidNotConfirmTheSign", { lastError: failure.text });
    throw failure.offline ? new ConnectionError(message) : new Error(message);
  }

  private async keepRenewed(before: StoredAuth, answer: TokenAnswer): Promise<string> {
    // Meanwhile the person disconnected or signed in to another account: the answer belongs to the old one.
    if (this.auth !== before) return this.getValidAccessToken();
    const auth = { ...before, ...tokenFrom(answer), scope: answer.scope ?? before.scope, token_type: answer.token_type ?? before.token_type };
    this.auth = auth;
    await this.options.save(auth);
    return auth.access_token;
  }

  /** The e-mail address or name of the account, or undefined when Google did not tell. */
  async getAccountLabel(): Promise<string | undefined> {
    try {
      // Access to files alone does not open Google's profile service, but Drive itself knows its user.
      const headers = { Authorization: `Bearer ${await this.getValidAccessToken()}` };
      const response = await requestGoogleUrl({ url: ACCOUNT_URL, headers, throw: false });
      if (response.status !== 200) return undefined;
      const { user } = response.json as { user?: { emailAddress?: string; displayName?: string } };
      return user?.emailAddress ?? user?.displayName;
    } catch {
      return undefined;
    }
  }

  /**
   * Cancels the access at Google. It ends for every device that uses the same Google Cloud project.
   * False when Google could not confirm it.
   */
  async revoke(): Promise<boolean> {
    const token = this.auth?.refresh_token ?? this.auth?.access_token;
    if (!token) return true;
    try {
      const { ok, body } = await postForm(REVOKE_URL, { token });
      // Google does not know the token any more: there is nothing left to cancel.
      return ok || body.error === "invalid_token";
    } catch {
      return false;
    }
  }

  private codeClient(known: Partial<OAuthClient> = {}): OAuthClient {
    const configured = trimmed(this.options.codeClient());
    const client = { id: known.id || configured.id, secret: known.secret || configured.secret };
    if (!client.id) throw new Error(t("enterTheClientIdInThe"));
    if (!client.secret) throw new Error(t("enterTheClientSecretInThe"));
    return client;
  }
}

const trimmed = ({ id, secret }: OAuthClient): OAuthClient => ({ id: id.trim(), secret: secret.trim() });

function tokenFrom(answer: TokenAnswer): Pick<StoredAuth, "access_token" | "expires_at"> {
  return { access_token: answer.access_token ?? "", expires_at: Date.now() + Math.max(0, answer.expires_in ?? 3600) * 1000 };
}

/** An answer without a token is a refusal, whatever its status says. */
async function requestToken(client: OAuthClient, fields: Record<string, string>): Promise<Answer<TokenAnswer>> {
  const answer = await postForm<TokenAnswer>(TOKEN_URL, { client_id: client.id, client_secret: client.secret, ...fields });
  return { ...answer, ok: answer.ok && !!answer.body.access_token };
}

async function postForm<T = unknown>(url: string, fields: Record<string, string>): Promise<Answer<T>> {
  try {
    const response = await requestGoogleUrl({
      url,
      method: "POST",
      contentType: "application/x-www-form-urlencoded",
      body: new URLSearchParams(fields).toString(),
      throw: false
    });
    const { status } = response;
    return { ok: status >= 200 && status < 300, status, body: readJson(response) as T & Refusal };
  } catch (error) {
    throw isDnsResolutionError(error) ? new ConnectionError(t("thisDeviceCannotFindGoogleCheck", { host: SIGN_IN_SERVICE })) : error;
  }
}

/** Obsidian parses the answer on access, and an error page is not JSON. */
function readJson(response: { json: unknown }): unknown {
  try {
    return response.json ?? {};
  } catch {
    return {};
  }
}

/** Google's own texts are written for developers; these say what to press. */
function refused({ error = "", error_description: details = "" }: Refusal, status: number): Error {
  const known = `${error} ${details}`.toLowerCase();
  if (/client[ _]secret/.test(known)) return new Error(t("googleDidNotAcceptTheClient"));
  if (/(invalid|unauthorized|deleted)_client/.test(known)) return new Error(t("googleDoesNotAcceptThisKey"));
  if (known.includes("invalid_grant")) return new Error(t("thisGoogleSignInIsNo"));
  return new Error(t("googleRefusedTheSignInTry", { value: details || error || status }));
}
