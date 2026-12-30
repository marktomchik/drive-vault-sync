import { RequestUrlParam } from "obsidian";
import { DEVICE_CODE_URL, SIGN_IN_PAGE_HOST, TOKEN_URL } from "./auth";
import { formatRequestError, requestGoogleUrl } from "./googleRequest";
import { DRIVE_SCOPE } from "./types";
import { t } from "./strings";

/** Whether one of Google's addresses answers this device. */
export type ConnectionCheck = {
  name: string;
  /** Any answer counts, also a refusal: it proves that the way to Google is open. */
  reachable: boolean;
  status?: number;
  durationMs: number;
  /** Why a refusal is normal here. */
  note?: string;
  /** What Google objected to, when that was not expected. */
  objection?: string;
  error?: string;
};

type Probe = { name: string; url: string; form?: Record<string, string>; expected?: { error: string; note: string } };

const PLACEHOLDER = "connection-test";

/** Calls every Google address the plugin needs, all at once. Nothing is signed in and nothing is changed. */
export async function checkConnection(clientId: string, clientSecret: string): Promise<ConnectionCheck[]> {
  const client_id = clientId.trim() || PLACEHOLDER;
  const probes: Probe[] = [
    { name: t("oauthDeviceEndpoint"), url: DEVICE_CODE_URL, form: { client_id, scope: DRIVE_SCOPE } },
    {
      name: t("oauthTokenEndpoint"),
      url: TOKEN_URL,
      form: { client_id, client_secret: clientSecret.trim() || PLACEHOLDER, refresh_token: PLACEHOLDER, grant_type: "refresh_token" },
      expected: { error: "invalid_grant", note: t("expectedForThisDiagnosticRequestBecause") }
    },
    { name: t("driveApiEndpoint"), url: "https://www.googleapis.com/drive/v3/about?fields=user" },
    { name: t("googleAccountsEndpoint"), url: `https://${SIGN_IN_PAGE_HOST}/.well-known/openid-configuration` }
  ];
  return Promise.all(probes.map(check));
}

async function check({ name, url, form, expected }: Probe): Promise<ConnectionCheck> {
  const request: RequestUrlParam = form
    ? { url, method: "POST", contentType: "application/x-www-form-urlencoded", body: new URLSearchParams(form).toString(), throw: false }
    : { url, method: "GET", throw: false };
  const startedAt = Date.now();
  const durationMs = () => Date.now() - startedAt;
  try {
    const { status, text } = await requestGoogleUrl(request);
    const result: ConnectionCheck = { name, reachable: true, status, durationMs: durationMs() };
    if (status >= 200 && status < 300) return result;
    const { code, message } = readRefusal(text);
    return expected && code === expected.error ? { ...result, note: expected.note } : { ...result, objection: message };
  } catch (error) {
    return { name, reachable: false, durationMs: durationMs(), error: formatRequestError(error) };
  }
}

/** Google's sign-in service and Drive describe a refusal in two different shapes. */
function readRefusal(text: string): { code?: string; message?: string } {
  try {
    const { error, error_description } = JSON.parse(text) as { error?: string | { message?: string }; error_description?: string };
    return typeof error === "string" ? { code: error, message: error_description } : { message: error?.message };
  } catch {
    return {};
  }
}
