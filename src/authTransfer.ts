import * as QRCode from "qrcode";
import { DRIVE_SCOPE, FULL_DRIVE_SCOPE, StoredAuth } from "./types";
import { t } from "./strings";

/**
 * "Sign in on another device": the sign-in, locked with a password, as a link or a QR code.
 * Whoever photographs the code can try passwords on it for as long as they like, so every try must be slow.
 */
const KEY_ROUNDS = 600_000;
/** Codes made by versions up to 1.3.4 do not say how many rounds they use. */
const LEGACY_KEY_ROUNDS = 200_000;
const MAX_KEY_ROUNDS = 5_000_000;
export const MIN_TRANSFER_PASSWORD = 8;
const MAX_CODE_LENGTH = 20_000;
const SALT_BYTES = 16;
const IV_BYTES = 12;
const LINK = "obsidian://drive-vault-sync?payload=";

export type EncryptedPayload = { v: 1 | 2; encrypted: true; iterations?: number; salt: string; iv: string; data: string };
/** Versions up to 1.3.4 could also make codes without a password (`encrypted: false`). */
export type AuthTransferPayload = EncryptedPayload | { v: 1; encrypted: false };

// ---- The link ----------------------------------------------------------------

export function buildTransferUrl(payload: AuthTransferPayload): string {
  return LINK + btoa(JSON.stringify(payload)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Accepts the bare code, the whole sign-in link, or the link as copied by a camera app or messenger. */
export function decodeTransferPayload(raw: string): AuthTransferPayload {
  const incomplete = () => new Error(t("thisIsNotACompleteSign"));
  if (raw.length > MAX_CODE_LENGTH) throw incomplete();
  let text = raw.trim();
  try {
    text = decodeURIComponent(text);
  } catch {
    // Not URL-encoded.
  }
  const code = (/payload=([^&#]+)/.exec(text)?.[1] ?? text).replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  const payload = JSON.parse(atob(code)) as Partial<EncryptedPayload> | null;
  if (payload?.v === 1 && (payload.encrypted as boolean | undefined) === false) return payload as unknown as AuthTransferPayload;
  if (!payload || !isEncryptedPayload(payload)) throw incomplete();
  return payload;
}

function isEncryptedPayload(payload: Partial<EncryptedPayload>): payload is EncryptedPayload {
  const { v, encrypted, iterations, salt, iv, data } = payload;
  const isHex = (value: unknown, byteCount: number) => typeof value === "string" && value.length === byteCount * 2 && /^[0-9a-f]+$/.test(value);
  const plausibleRounds = v === 2
    ? Number.isInteger(iterations) && Number(iterations) >= LEGACY_KEY_ROUNDS && Number(iterations) <= MAX_KEY_ROUNDS
    : v === 1 && iterations === undefined;
  return encrypted === true && plausibleRounds && isHex(salt, SALT_BYTES) && isHex(iv, IV_BYTES)
    && typeof data === "string" && /^[A-Za-z0-9+/]+=*$/.test(data);
}

/** Large enough for a phone camera to read from a screen. */
export function generateQRCodeDataUrl(text: string): Promise<string> {
  return QRCode.toDataURL(text, { margin: 2, width: 480 });
}

// ---- The lock ----------------------------------------------------------------

export async function encryptAuth(auth: StoredAuth, password: string): Promise<EncryptedPayload> {
  if (password.length < MIN_TRANSFER_PASSWORD) throw new Error(t("useAPasswordOfAtLeast", { limit: MIN_TRANSFER_PASSWORD }));
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const key = await keyFromPassword(password, salt, KEY_ROUNDS);
  const locked = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify(auth)));
  return { v: 2, encrypted: true, iterations: KEY_ROUNDS, salt: toHex(salt), iv: toHex(iv), data: toBase64(new Uint8Array(locked)) };
}

export async function decryptAuth({ salt, iv, data, iterations = LEGACY_KEY_ROUNDS }: EncryptedPayload, password: string): Promise<StoredAuth> {
  const key = await keyFromPassword(password, fromHex(salt), iterations);
  const locked = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
  let opened: ArrayBuffer;
  try {
    opened = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromHex(iv) }, key, locked);
  } catch {
    throw new Error(t("thePasswordDoesNotMatchThis"));
  }
  return parseAuth(new TextDecoder().decode(opened));
}

async function keyFromPassword(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<CryptoKey> {
  const secret = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, secret, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

const toHex = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
const fromHex = (hex: string): Uint8Array<ArrayBuffer> => Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));
/** Short enough (a sign-in is about 1 KB) to be passed as arguments. */
const toBase64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes));

// ---- What was inside -----------------------------------------------------------

/** Only the known fields, and only when they look like a Google sign-in. The code can come from anyone. */
function parseAuth(text: string): StoredAuth {
  const invalid = () => new Error(t("thisIsNotAValidGoogle"));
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
