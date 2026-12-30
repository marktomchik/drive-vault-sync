import type { IncomingMessage, Server, ServerResponse } from "http";
import { Platform } from "obsidian";
import { t } from "./strings";

const PATIENCE_MS = 5 * 60 * 1000;

type NodeHttp = { createServer(): Server };

/** What Google's redirect brings back, and the secret that proves who asked for it. */
export type AuthorizationCode = { code: string; verifier: string; redirectUri: string };

export type BrowserRequest = {
  /** The address to open in the browser. */
  url: string;
  answer: Promise<AuthorizationCode>;
  cancel: () => void;
};

function nodeHttp(): NodeHttp | undefined {
  try {
    const { require } = window as unknown as { require?: (id: string) => unknown };
    return require?.("http") as NodeHttp | undefined;
  } catch {
    return undefined;
  }
}

/** Browser sign-in needs a local web server for Google's redirect, so it exists only on desktop. */
export function canUseBrowserFlow(): boolean {
  return Platform.isDesktopApp && nodeHttp() !== undefined;
}

/**
 * Asks for a sign-in in the system browser: a one-time local web server receives Google's redirect,
 * and PKCE plus `state` tie the answer to this request.
 */
export async function requestInBrowser(signInPage: string, clientId: string, scope: string): Promise<BrowserRequest> {
  const http = canUseBrowserFlow() ? nodeHttp() : undefined;
  if (!http) throw new Error(t("browserSignInWorksOnlyIn"));
  const verifier = randomText(48);
  const state = randomText(24);
  const challenge = base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  const server = http.createServer();
  const redirectUri = await listen(server);

  let cancel = () => {};
  const code = new Promise<string>((resolve, reject) => {
    const giveUp = (reason: string) => reject(new Error(reason));
    const timer = window.setTimeout(() => giveUp(t("googleDidNotAnswerInTime")), PATIENCE_MS);
    cancel = () => giveUp(t("signInCancelledNothingWasChanged"));
    server.on("error", reject);
    server.on("close", () => window.clearTimeout(timer));
    server.on("request", (request, response) => {
      // Any page or program on this computer can call this address. Only an answer with our `state` is Google's;
      // everything else is turned away without ending the sign-in.
      const params = redirectParams(request, redirectUri);
      if (params?.get("state") !== state) return reply(response, 404);
      const received = params.get("code");
      const error = params.get("error");
      if (received && !error) {
        reply(response, 200, page(t("signedIn"), t("youCanCloseThisTabAnd")));
        return resolve(received);
      }
      reply(response, 400, page(t("signInDidNotFinish"), t("returnToObsidianAndTryAgain")));
      if (error === "access_denied") return giveUp(t("accessWasNotAllowedOnGoogles"));
      giveUp(error ? t("googleRefusedTheSignInCheck", { part: error.slice(0, 100) }) : t("googleSentAnIncompleteAnswerPress"));
    });
  });
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope,
    access_type: "offline",
    prompt: "consent",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state
  });
  return {
    url: `${signInPage}?${query.toString()}`,
    answer: code.finally(() => server.close()).then((received) => ({ code: received, verifier, redirectUri })),
    cancel: () => cancel()
  };
}

/** Starts the server on a free port that only this computer can reach. */
function listen(server: Server): Promise<string> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      const address = server.address();
      resolve(`http://127.0.0.1:${address && typeof address === "object" ? address.port : 0}`);
    });
  });
}

/** The query of a request for exactly `/`, or undefined when it cannot be Google's redirect. */
function redirectParams({ method, url }: IncomingMessage, base: string): URLSearchParams | undefined {
  if (method !== "GET" || !url?.startsWith("/?")) return undefined;
  try {
    return new URL(url, base).searchParams;
  } catch {
    return undefined;
  }
}

function reply(response: ServerResponse, status: number, html = "") {
  response.writeHead(status, { "Content-Type": "text/html; charset=utf-8", Connection: "close" });
  response.end(html);
}

const page = (title: string, text: string) => `<!doctype html><html><head><meta charset="utf-8"><title>Drive Vault Sync</title></head>
<body style="font-family:system-ui,sans-serif;text-align:center;padding:48px"><h2>${title}</h2><p>${text}</p></body></html>`;

function randomText(byteCount: number): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(byteCount)));
}

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
