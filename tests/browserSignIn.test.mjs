// Browser sign-in: a real local web server, with Google's token endpoint replaced.
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import test from "node:test";
import { loadSource, shim } from "./source.mjs";

const FULL = "https://www.googleapis.com/auth/drive";
const LIMITED = "https://www.googleapis.com/auth/drive.file";
const { GoogleAuth, canUseBrowserFlow, hasFullDriveScope } = await loadSource({
  auth: ["GoogleAuth", "hasFullDriveScope"], browserSignIn: ["canUseBrowserFlow"]
});
globalThis.require = (id) => {
  if (id === "http") return http;
  throw new Error(`unexpected require ${id}`);
};

function createAuth({ desktopId = "desk-id", desktopSecret = "desk-secret", beforeReplace } = {}) {
  const saved = [];
  const rejected = [];
  const auth = new GoogleAuth({
    codeClient: () => ({ id: "tv-id", secret: "tv-secret" }),
    browserClient: () => ({ id: desktopId, secret: desktopSecret }),
    save: async (stored) => { saved.push(stored); },
    onRejected: async () => { rejected.push(auth.getAuth()); auth.setAuth(undefined); },
    beforeReplace
  });
  return { auth, saved, rejected };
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
  const url = new URL(session.url);
  const target = new URL(url.searchParams.get("redirect_uri"));
  target.search = new URLSearchParams({ state: url.searchParams.get("state"), ...query }).toString();
  return get(target);
};

test("signs in: PKCE challenge matches the verifier, tokens and the client are stored", async () => {
  const requests = answerTokenRequests(() => ({ access_token: "AT", refresh_token: "RT", expires_in: 3600, scope: FULL }));
  const { auth, saved } = createAuth();
  const session = await auth.startBrowserFlow(true);
  const url = new URL(session.url);
  assert.equal(url.origin + url.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(url.searchParams.get("scope"), FULL);
  assert.equal(url.searchParams.get("client_id"), "desk-id");
  assert.match(url.searchParams.get("redirect_uri"), /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(await redirect(session, { code: "the-code" }), 200);
  const stored = await session.done;
  assert.equal(stored.client_id, "desk-id");
  assert.equal(stored.client_secret, "desk-secret");
  assert.equal(hasFullDriveScope(stored), true);
  assert.equal(saved.at(-1).refresh_token, "RT");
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

test("only files of the plugin are asked for unless full access was chosen", async () => {
  answerTokenRequests(() => ({ access_token: "AT", refresh_token: "RT", expires_in: 3600, scope: LIMITED }));
  const { auth } = createAuth();
  const session = await auth.startBrowserFlow();
  assert.equal(new URL(session.url).searchParams.get("scope"), LIMITED);
  await redirect(session, { code: "c" });
  assert.equal(hasFullDriveScope(await session.done), false);
});

test("a sign-in without permission for Drive is refused with an explanation", async () => {
  answerTokenRequests(() => ({ access_token: "AT", refresh_token: "RT", expires_in: 3600, scope: "openid" }));
  const { auth, saved } = createAuth();
  const session = await auth.startBrowserFlow();
  const failed = assert.rejects(session.done, /did not allow access to Google Drive/);
  await redirect(session, { code: "c" });
  await failed;
  assert.equal(saved.length, 0);
});

test("a denied answer ends the sign-in", async () => {
  const requests = answerTokenRequests(() => ({ access_token: "AT" }));
  const { auth } = createAuth();
  const session = await auth.startBrowserFlow();
  const failed = assert.rejects(session.done, /not allowed.*Sign in again/);
  assert.equal(await redirect(session, { error: "access_denied" }), 400);
  await failed;
  assert.equal(requests.length, 0);
  assert.equal(auth.getAuth(), undefined);
});

test("requests that are not Google's answer neither sign in nor break the sign-in", async () => {
  const requests = answerTokenRequests(() => ({ access_token: "AT", refresh_token: "RT", expires_in: 3600, scope: LIMITED }));
  const { auth } = createAuth();
  const session = await auth.startBrowserFlow();
  session.done.catch(() => undefined);
  const { hostname, port } = new URL(new URL(session.url).searchParams.get("redirect_uri"));
  const raw = (text) => new Promise((resolve) => {
    const socket = net.connect(Number(port), hostname, () => socket.write(text));
    socket.on("data", () => socket.destroy()).on("error", () => {}).on("close", resolve);
  });
  assert.equal(await get(`http://${hostname}:${port}/`), 404);
  assert.equal(await redirect(session, { code: "stolen", state: "forged" }), 404);
  assert.equal(await redirect(session, { error: "access_denied", state: "forged" }), 404);
  await raw("GET // HTTP/1.1\r\nHost: x\r\n\r\n");
  await raw("GET http://[ HTTP/1.1\r\nHost: x\r\n\r\n");
  await raw("not http at all\r\n\r\n");
  assert.equal(requests.length, 0);
  assert.equal(await redirect(session, { code: "real" }), 200);
  assert.equal((await session.done).access_token, "AT");
  assert.equal(requests[0].body.code, "real");
  await assert.rejects(get(`http://${hostname}:${port}/`), /ECONNREFUSED/, "the local server is closed afterwards");
});

test("a new sign-in is not stored before the plugin allows it", async () => {
  answerTokenRequests(() => ({ access_token: "AT", refresh_token: "RT", expires_in: 3600, scope: LIMITED }));
  let allow;
  const { auth, saved } = createAuth({ beforeReplace: () => new Promise((resolve) => { allow = resolve; }) });
  const session = await auth.startBrowserFlow();
  await redirect(session, { code: "c" });
  while (!allow) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(auth.getAuth(), undefined);
  allow();
  await session.done;
  assert.equal(saved.length, 1);
});

test("revoking tells Google to cancel the access and reports honestly when that failed", async () => {
  const { auth } = createAuth();
  const answers = [{ status: 200, json: {} }, { status: 400, json: { error: "invalid_token" } }, { status: 503, json: {} }];
  const requests = [];
  shim.network.request = async (options) => { requests.push(options); return answers[requests.length - 1]; };
  for (const expected of [true, true, false]) {
    auth.setAuth({ access_token: "AT", refresh_token: "RT", expires_at: 1 });
    assert.equal(await auth.revoke(), expected);
  }
  assert.equal(requests[0].url, "https://oauth2.googleapis.com/revoke");
  assert.equal(requests[0].body, "token=RT");
  shim.network.request = async () => { throw new Error("net::ERR_INTERNET_DISCONNECTED"); };
  assert.equal(await auth.revoke(), false);
});

test("other paths (favicon) do not end the sign-in; Cancel does", async () => {
  const { auth } = createAuth();
  const session = await auth.startBrowserFlow();
  const cancelled = assert.rejects(session.done);
  const base = new URL(session.url).searchParams.get("redirect_uri");
  assert.equal(await get(`${base}/favicon.ico`), 404);
  session.cancel();
  await cancelled;
});

test("needs a computer and a Desktop app client", async () => {
  await assert.rejects(createAuth({ desktopSecret: "" }).auth.startBrowserFlow(), /Client ID and Client secret/);
  shim.Platform.isDesktopApp = false;
  try {
    assert.equal(canUseBrowserFlow(), false);
    await assert.rejects(createAuth().auth.startBrowserFlow(), /only in the desktop app/);
  } finally {
    shim.Platform.isDesktopApp = true;
  }
});

test("many requests at once renew the access token only once", async () => {
  const requests = answerTokenRequests(() => ({ access_token: "NEW", expires_in: 3600 }));
  const { auth, saved } = createAuth();
  auth.setAuth({ access_token: "OLD", refresh_token: "RT", expires_at: 1, scope: LIMITED });
  assert.deepEqual(await Promise.all([auth.getValidAccessToken(), auth.getValidAccessToken(), auth.renewAccessToken()]), ["NEW", "NEW", "NEW"]);
  assert.equal(requests.length, 1);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].refresh_token, "RT");
});

test("only a final refusal ends the sign-in; an error page or a lost connection does not", async () => {
  const setTimeoutBefore = globalThis.setTimeout;
  globalThis.setTimeout = (run, ms, ...rest) => setTimeoutBefore(run, ms > 30_000 ? ms : 0, ...rest);
  try {
    const stored = { access_token: "OLD", refresh_token: "RT", expires_at: 1, scope: LIMITED };
    const { auth, rejected } = createAuth();
    auth.setAuth(stored);
    let calls = 0;
    shim.network.request = async () => { calls += 1; return { status: 502, get json() { return JSON.parse("<html>"); }, text: "<html>" }; };
    await assert.rejects(auth.getValidAccessToken());
    assert.equal(calls, 3);
    shim.network.request = async () => { throw new Error("net::ERR_INTERNET_DISCONNECTED"); };
    await assert.rejects(auth.getValidAccessToken(), { name: "ConnectionError" });
    assert.equal(auth.getAuth(), stored);
    assert.equal(rejected.length, 0);
    answerTokenRequests(() => ({ error: "invalid_grant" }));
    await assert.rejects(auth.getValidAccessToken());
    assert.deepEqual(rejected, [stored]);
  } finally {
    globalThis.setTimeout = setTimeoutBefore;
  }
});

test("a renewed token of the old account never replaces a new sign-in", async () => {
  let answer;
  shim.network.request = () => new Promise((resolve) => { answer = resolve; });
  const { auth, saved } = createAuth();
  auth.setAuth({ access_token: "OLD", refresh_token: "RT", expires_at: 1, scope: LIMITED });
  const token = auth.getValidAccessToken();
  while (!answer) await new Promise((resolve) => setTimeout(resolve, 1));
  const other = { access_token: "OTHER", refresh_token: "RT2", expires_at: Date.now() + 3_600_000, scope: LIMITED };
  auth.setAuth(other);
  answer({ status: 200, json: { access_token: "LATE", expires_in: 3600 }, text: "" });
  assert.equal(await token, "OTHER");
  assert.equal(auth.getAuth(), other);
  assert.equal(saved.length, 0);
});

test("sign-in with a code waits as long as Google asks and stops when cancelled", async () => {
  const setTimeoutBefore = globalThis.setTimeout;
  const pauses = [];
  globalThis.setTimeout = (run, ms, ...rest) => { if (ms < 30_000) pauses.push(ms); return setTimeoutBefore(run, ms > 30_000 ? ms : 0, ...rest); };
  try {
    const device = { device_code: "DC", user_code: "ABCD-EFGH", verification_url: "https://www.google.com/device", expires_in: 1800, interval: 5 };
    const answers = [device, { error: "authorization_pending" }, { error: "slow_down" }, { access_token: "AT", refresh_token: "RT", expires_in: 3600, scope: LIMITED }];
    const requests = answerTokenRequests(() => answers.shift());
    const { auth, saved } = createAuth();
    const session = await auth.startDeviceFlow();
    assert.equal(session.code, "ABCD-EFGH");
    assert.equal(session.pageHasCode, false);
    assert.equal(session.url, device.verification_url);
    assert.equal((await session.done).client_id, "tv-id");
    assert.deepEqual(pauses, [5000, 5000, 10_000]);
    assert.equal(requests.at(-1).body.device_code, "DC");
    assert.equal(saved.length, 1);

    answers.push(device, { error: "authorization_pending" });
    const second = await auth.startDeviceFlow();
    second.cancel();
    await assert.rejects(second.done, /cancelled/i);
    assert.equal(answers.length, 1, "nothing is asked after Cancel");
    assert.equal(saved.length, 1);
  } finally {
    globalThis.setTimeout = setTimeoutBefore;
  }
});
