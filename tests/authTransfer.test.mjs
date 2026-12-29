// "Sign in on another device": the link or QR text must survive cameras and messengers.
import assert from "node:assert/strict";
import test from "node:test";
import { loadSource } from "./source.mjs";

const { buildTransferUrl, decodeTransferPayload, encryptAuth, decryptAuth } = await loadSource({
  authTransfer: ["buildTransferUrl", "decodeTransferPayload", "encryptAuth", "decryptAuth"]
});

const auth = { access_token: "AT", refresh_token: "RT", expires_at: 1, scope: "https://www.googleapis.com/auth/drive", client_id: "desk", client_secret: "sec" };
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
  const encrypted = await encryptAuth(auth, "pw");
  const back = decodeTransferPayload(buildTransferUrl(encrypted));
  assert.equal(back.encrypted, true);
  assert.equal(back.data, encrypted.data);
  assert.deepEqual(await decryptAuth(back, "pw"), auth);
  await assert.rejects(async () => decryptAuth(back, "wrong"));
});

test("junk is rejected", () => {
  assert.throws(() => decodeTransferPayload("https://example.com"));
  assert.throws(() => decodeTransferPayload(""));
  assert.throws(() => decodeTransferPayload(`payload=${btoa(JSON.stringify({ hello: 1 }))}`));
});
