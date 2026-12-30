// "Sign in on another device": the link or QR text must survive cameras and messengers.
import assert from "node:assert/strict";
import test from "node:test";
import { loadSource } from "./source.mjs";

const { buildTransferUrl, decodeTransferPayload, encryptAuth, decryptAuth, MIN_TRANSFER_PASSWORD } = await loadSource({
  authTransfer: ["buildTransferUrl", "decodeTransferPayload", "encryptAuth", "decryptAuth", "MIN_TRANSFER_PASSWORD"]
});

const auth = { access_token: "the-access-token", refresh_token: "the-refresh-token", expires_at: 1, scope: "https://www.googleapis.com/auth/drive", client_id: "123-desk.apps.googleusercontent.com", client_secret: "the-client-secret" };
const plain = { v: 1, encrypted: false, auth };
const link = buildTransferUrl(plain);

test("the full obsidian:// link is accepted", () => {
  assert.deepEqual(decodeTransferPayload(link), plain);
});

test("the bare code works (protocol handler path)", () => {
  assert.deepEqual(decodeTransferPayload(link.split("payload=")[1]), plain);
});

test("spaces, line breaks and surrounding words are ignored", () => {
  const messy = `Search: ${link.slice(0, 40)}\n ${link.slice(40, 90)}  ${link.slice(90)}  `;
  assert.deepEqual(decodeTransferPayload(messy), plain);
});

test("a percent-encoded link is accepted", () => {
  assert.deepEqual(decodeTransferPayload(encodeURIComponent(link)), plain);
});

test("an encrypted payload round-trips through the link, only with the right password", async () => {
  const encrypted = await encryptAuth(auth, "password");
  const back = decodeTransferPayload(buildTransferUrl(encrypted));
  assert.equal(back.encrypted, true);
  assert.equal(back.data, encrypted.data);
  assert.ok(back.iterations >= 600_000);
  for (const secret of [auth.refresh_token, auth.client_secret, "access_token"]) assert.ok(!atob(back.data).includes(secret));
  assert.deepEqual(await decryptAuth(back, "password"), auth);
  await assert.rejects(async () => decryptAuth(back, "wrong"));
});

test("junk is rejected", () => {
  assert.throws(() => decodeTransferPayload("https://example.com"));
  assert.throws(() => decodeTransferPayload(""));
  assert.throws(() => decodeTransferPayload(`payload=${btoa(JSON.stringify({ hello: 1 }))}`));
});

test("a code is never made without a real password", async () => {
  assert.ok(MIN_TRANSFER_PASSWORD >= 8);
  for (const password of ["", "1234567"]) await assert.rejects(async () => encryptAuth(auth, password), /at least/);
});

test("a protected code from 1.3.4 still works", async () => {
  const hex = (data) => Buffer.from(data).toString("hex");
  const [salt, iv] = [crypto.getRandomValues(new Uint8Array(16)), crypto.getRandomValues(new Uint8Array(12))];
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode("pw"), "PBKDF2", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: 200_000, hash: "SHA-256" }, material, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify(auth)));
  const old = { v: 1, encrypted: true, salt: hex(salt), iv: hex(iv), data: Buffer.from(data).toString("base64") };
  assert.deepEqual(await decryptAuth(decodeTransferPayload(buildTransferUrl(old)), "pw"), auth);
});

test("a code with a damaged or made-up content is rejected before it is used", async () => {
  const good = await encryptAuth(auth, "password");
  for (const change of [{ salt: "zz" }, { iv: "" }, { data: 5 }, { iterations: 1e12 }, { iterations: 1 }, { iterations: "600000" }]) {
    assert.throws(() => decodeTransferPayload(buildTransferUrl({ ...good, ...change })), undefined, JSON.stringify(change));
  }
  for (const change of [{ access_token: undefined }, { refresh_token: undefined }, { refresh_token: 5 }, { expires_at: "soon" }, { scope: "openid" }, { client_id: "evil" }, { client_secret: {} }, { access_token: "a\r\nX: y" }]) {
    const code = await encryptAuth({ ...auth, ...change }, "password");
    await assert.rejects(async () => decryptAuth(code, "password"), /not a valid/, JSON.stringify(change));
  }
  const extra = await encryptAuth({ ...auth, surprise: "x" }, "password");
  assert.deepEqual(await decryptAuth(extra, "password"), auth);
});
