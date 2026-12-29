import * as QRCode from "qrcode";
import { DRIVE_SCOPE, FULL_DRIVE_SCOPE, StoredAuth } from "./types";

/** Whoever photographs the code can try passwords on it for as long as they like, so every try must be slow. */
const PBKDF2_ITERATIONS = 600_000;
/** Codes made by versions up to 1.3.4 do not say how many iterations they use. */
const LEGACY_ITERATIONS = 200_000;
const MAX_ITERATIONS = 5_000_000;
export const MIN_TRANSFER_PASSWORD = 8;
const MAX_CODE_LENGTH = 20_000;
const SALT_BYTES = 16;
const IV_BYTES = 12;

export type EncryptedPayload = { v: 1 | 2; encrypted: true; iterations?: number; salt: string; iv: string; data: string };
/** Versions up to 1.3.4 could also make codes without a password (`encrypted: false`). */
export type AuthTransferPayload = EncryptedPayload | { v: 1; encrypted: false };

export function buildTransferUrl(payload: AuthTransferPayload): string {
  const json = JSON.stringify(payload);
  const b64 = btoa(json).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `obsidian://drive-vault-sync?payload=${b64}`;
}

/** Accepts the bare code, the whole sign-in link, or the link as copied by a camera app or messenger. */
export function decodeTransferPayload(raw: string): AuthTransferPayload {
  if (raw.length > MAX_CODE_LENGTH) throw new Error("Not a sign-in code.");
  let text = raw.trim();
  try {
    text = decodeURIComponent(text);
  } catch {
    // Not URL-encoded.
  }
  const link = text.match(/payload=([^&#]+)/);
  if (link) text = link[1];
  text = text.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  while (text.length % 4) text += "=";
  const payload = JSON.parse(atob(text)) as AuthTransferPayload | null;
  if (!payload || (payload.v !== 1 && payload.v !== 2) || typeof payload.encrypted !== "boolean") throw new Error("Not a sign-in code.");
  if (payload.encrypted && !isEncryptedPayload(payload)) throw new Error("Not a sign-in code.");
  return payload;
}

function isEncryptedPayload(payload: EncryptedPayload): boolean {
  const isHex = (value: unknown, byteCount: number) => typeof value === "string" && value.length === byteCount * 2 && /^[0-9a-f]+$/.test(value);
  const { iterations } = payload;
  const plausible = payload.v === 1
    ? iterations === undefined
    : typeof iterations === "number" && Number.isInteger(iterations) && iterations >= LEGACY_ITERATIONS && iterations <= MAX_ITERATIONS;
  return plausible && isHex(payload.salt, SALT_BYTES) && isHex(payload.iv, IV_BYTES)
    && typeof payload.data === "string" && /^[A-Za-z0-9+/]+=*$/.test(payload.data);
}

/** Only the known fields, and only when they look like a Google sign-in. The code can come from anyone. */
function parseAuth(text: string): StoredAuth {
  const invalid = () => new Error("This is not a valid Google sign-in. Create a new code on the other device.");
  let raw: Record<string, unknown> | null;
  try {
    raw = JSON.parse(text) as Record<string, unknown> | null;
  } catch {
    throw invalid();
  }
  if (!raw || typeof raw !== "object") throw invalid();
  const token = (key: string): string => {
    const value = raw[key];
    if (typeof value !== "string" || !/^[\x21-\x7e]{1,4096}$/.test(value)) throw invalid();
    return value;
  };
  const optional = (key: string) => (raw[key] === undefined ? undefined : token(key));
  const { scope, expires_at } = raw;
  if (typeof scope !== "string" || !scope.split(/\s+/).some((item) => item === DRIVE_SCOPE || item === FULL_DRIVE_SCOPE)) throw invalid();
  if (typeof expires_at !== "number" || !Number.isFinite(expires_at)) throw invalid();
  const clientId = optional("client_id");
  if (clientId !== undefined && !/^[\w-]+\.apps\.googleusercontent\.com$/.test(clientId)) throw invalid();
  const auth: StoredAuth = { access_token: token("access_token"), refresh_token: token("refresh_token"), expires_at, scope };
  const extra = { token_type: optional("token_type"), client_id: clientId, client_secret: optional("client_secret") };
  for (const [key, value] of Object.entries(extra)) if (value !== undefined) Object.assign(auth, { [key]: value });
  return auth;
}

export async function encryptAuth(auth: StoredAuth, password: string): Promise<EncryptedPayload> {
  if (password.length < MIN_TRANSFER_PASSWORD) throw new Error(`Use a password of at least ${MIN_TRANSFER_PASSWORD} characters.`);
  const enc = new TextEncoder();
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const keyMaterial = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt"]
  );
  const plaintext = enc.encode(JSON.stringify(auth));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext);
  return {
    v: 2,
    encrypted: true,
    iterations: PBKDF2_ITERATIONS,
    salt: bufToHex(salt),
    iv: bufToHex(iv),
    data: bufToBase64(new Uint8Array(ciphertext))
  };
}

export async function decryptAuth(
  payload: EncryptedPayload,
  password: string
): Promise<StoredAuth> {
  const enc = new TextEncoder();
  const salt = hexToBuf(payload.salt);
  const iv = hexToBuf(payload.iv);
  const data = base64ToBuf(payload.data);
  const keyMaterial = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: payload.iterations ?? LEGACY_ITERATIONS, hash: "SHA-256" },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"]
  );
  let plaintext: ArrayBuffer;
  try {
    plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, data);
  } catch {
    throw new Error("Wrong password or corrupted QR data.");
  }
  return parseAuth(new TextDecoder().decode(plaintext));
}

export async function generateQRCodeDataUrl(text: string): Promise<string> {
  return QRCode.toDataURL(text, { margin: 2, width: 480 });
}

function bufToHex(buf: Uint8Array): string {
  return Array.from(buf)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function hexToBuf(hex: string): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    result[i / 2] = parseInt(hex.slice(i, i + 2), 16);
  }
  return result;
}

function bufToBase64(buf: Uint8Array): string {
  let binary = "";
  for (const byte of buf) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBuf(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const result = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) result[i] = binary.charCodeAt(i);
  return result;
}
