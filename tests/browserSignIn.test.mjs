// Browser sign-in: a real local web server, with Google's token endpoint replaced.
import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { loadSource, shim } from "./source.mjs";

const FULL = "https://www.googleapis.com/auth/drive";
const { GoogleAuth, canUseBrowserFlow, hasFullDriveScope } = await loadSource({ auth: ["GoogleAuth", "canUseBrowserFlow", "hasFullDriveScope"] });
globalThis.require = (id) => {
  if (id === "http") return http;
  throw new Error(`unexpected require ${id}`);
};

function createAuth({ desktopId = "desk-id", desktopSecret = "desk-secret" } = {}) {
  const saved = [];
  const auth = new GoogleAuth({}, () => "tv-id", () => "tv-secret", () => desktopId, () => desktopSecret, async (data) => { saved.push(data); }, async () => {});
  return { auth, saved };
}

function answerTokenRequests(answer) {
  const requests = [];
  shim.network.request = async (options) => {
    requests.push({ url: options.url, body: Object.fromEntries(new URLSearchParams(options.body)) });
    const json = answer(requests.at(-1));
    return { status: json.error ? 400 : 200, json, text: JSON.stringify(json), headers: {} };
  };
  return requests;
}

/** Plain GET without a kept-alive connection, so the local server can close at once. */
const get = (url) => new Promise((resolve, reject) => {
  http.get(url, { agent: false }, (response) => {
    response.resume();
    response.on("end", () => resolve(response.statusCode));
  }).on("error", reject);
});
const redirect = (session, query) => {
  const url = new URL(session.authUrl);
  const target = new URL(url.searchParams.get("redirect_uri"));
  target.search = new URLSearchParams({ state: url.searchParams.get("state"), ...query }).toString();
  return get(target);
};

test("signs in: PKCE challenge matches the verifier, tokens and the client are stored", async () => {
  const requests = answerTokenRequests(() => ({ access_token: "AT", refresh_token: "RT", expires_in: 3600, scope: FULL }));
  const { auth, saved } = createAuth();
  const session = await auth.startBrowserFlow();
  const url = new URL(session.authUrl);
  assert.equal(url.origin + url.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(url.searchParams.get("scope"), FULL);
  assert.equal(url.searchParams.get("client_id"), "desk-id");
  assert.match(url.searchParams.get("redirect_uri"), /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(await redirect(session, { code: "the-code" }), 200);
  const stored = await session.done;
  assert.equal(stored.client_id, "desk-id");
  assert.equal(stored.client_secret, "desk-secret");
  assert.equal(hasFullDriveScope(stored), true);
  assert.equal(saved.at(-1).auth.refresh_token, "RT");
  const { body } = requests[0];
  assert.equal(body.code, "the-code");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body.code_verifier));
  assert.equal(Buffer.from(digest).toString("base64url"), url.searchParams.get("code_challenge"));
});

test("the token is refreshed with the client it was issued to, not the one in the settings", async () => {
  const requests = answerTokenRequests(() => ({ access_token: "AT2", expires_in: 3600 }));
  const { auth } = createAuth();
  auth.setAuth({ access_token: "AT", refresh_token: "RT", expires_at: 1, scope: FULL, client_id: "other-id", client_secret: "other-secret" });
  assert.equal(await auth.getValidAccessToken(), "AT2");
  assert.equal(requests[0].body.client_id, "other-id");
  assert.equal(auth.getAuth().client_id, "other-id");
  auth.setAuth({ access_token: "AT", refresh_token: "RT", expires_at: 1, scope: "x" });
  await auth.getValidAccessToken();
  assert.equal(requests[1].body.client_id, "tv-id", "sign-ins from 1.0.x keep using the settings");
});

test("a denied or forged answer never signs in", async () => {
  const requests = answerTokenRequests(() => ({ access_token: "AT", refresh_token: "RT", expires_in: 3600, scope: FULL }));
  const { auth } = createAuth();
  for (const [query, message] of [[{ error: "access_denied" }, /denied/], [{ code: "c", state: "forged" }, /unexpected answer/]]) {
    const session = await auth.startBrowserFlow();
    const failed = assert.rejects(session.done, message);
    assert.equal(await redirect(session, query), 400);
    await failed;
  }
  assert.equal(requests.length, 0);
  assert.equal(auth.getAuth(), undefined);
});

test("other paths (favicon) do not end the sign-in; Cancel does", async () => {
  const { auth } = createAuth();
  const session = await auth.startBrowserFlow();
  const cancelled = assert.rejects(session.done);
  const base = new URL(session.authUrl).searchParams.get("redirect_uri");
  assert.equal(await get(`${base}/favicon.ico`), 404);
  session.cancel();
  await cancelled;
});

test("needs a computer and a Desktop app client", async () => {
  await assert.rejects(createAuth({ desktopSecret: "" }).auth.startBrowserFlow(), /Desktop app client/);
  shim.Platform.isDesktopApp = false;
  try {
    assert.equal(canUseBrowserFlow(), false);
    await assert.rejects(createAuth().auth.startBrowserFlow(), /only in the desktop app/);
  } finally {
    shim.Platform.isDesktopApp = true;
  }
});
