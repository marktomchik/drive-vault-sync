import { RequestUrlResponse } from "obsidian";
import type { DriveFile } from "./drive";
import { googleApiError, GoogleRequestLimits, requestGoogleUrl } from "./googleRequest";
import { RequestQueue } from "./queue";
import { t } from "./strings";
import { byteSize } from "./utils";

export type GoogleTokens = {
  getValidAccessToken(): Promise<string>;
  renewAccessToken(): Promise<string>;
};

type Params = Record<string, string | number | undefined>;
type ApiRequest = { url: string; method?: string; contentType?: string; body?: string | ArrayBuffer };

const FILES = "drive/v3/files";
const PART_BORDER = "drive_vault_sync_boundary";

/** Address of a file, or of the whole list when `path` is empty. */
export const driveUrl = (path: string[], params: Params) => address(FILES, path, params);
export const uploadUrl = (path: string[], params: Params) => address(`upload/${FILES}`, path, params);

function address(base: string, path: string[], params: Params): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) if (value !== undefined) query.set(name, `${value}`);
  return `https://www.googleapis.com/${[base, ...path.map(encodeURIComponent)].join("/")}?${query.toString()}`;
}

/** Every request to Google Drive goes through here: one place for the sign-in, retries and understandable errors. */
export class GoogleApi {
  constructor(private tokens: GoogleTokens, private queue: RequestQueue) {}

  /** @param action Names the request in the sync log. */
  send(action: string, { contentType, ...request }: ApiRequest, limits?: GoogleRequestLimits): Promise<RequestUrlResponse> {
    const sendWith = (token: string) => requestGoogleUrl({
      ...request,
      headers: { Authorization: `Bearer ${token}`, ...(contentType ? { "Content-Type": contentType } : {}) },
      throw: false
    }, limits);
    return this.queue.run(async () => {
      let answer = await sendWith(await this.tokens.getValidAccessToken());
      // The access may have been withdrawn early (or this device's clock is wrong): one fresh token settles it.
      if (answer.status === 401) answer = await sendWith(await this.tokens.renewAccessToken());
      if (answer.status < 200 || answer.status > 299) throw googleApiError(answer, action);
      return answer;
    });
  }

  /** Sends content to an existing file, or to a new one described by `create`, and checks that all of it arrived. */
  async upload(url: string, content: string | ArrayBuffer, options: { mimeType: string; hash?: string; create?: Record<string, unknown> }): Promise<DriveFile> {
    const { mimeType, hash, create } = options;
    const request: ApiRequest = create
      ? { url, method: "POST", contentType: `multipart/related; boundary=${PART_BORDER}`, body: await twoParts(JSON.stringify(create), content, mimeType) }
      : { url, method: "PATCH", contentType: mimeType, body: content };
    // Repeating a request that creates a file could create it twice.
    const answer = await this.send("upload", request, { bytes: byteSize(content), retryTimeout: !create });
    const file = answer.json as DriveFile;
    if (hash && file.sha256Checksum && file.sha256Checksum !== hash) throw new Error(t("theFileArrivedOnGoogleDrive"));
    return file;
  }
}

/** Description and content of a new file in one request body. */
function twoParts(description: string, content: string | ArrayBuffer, mimeType: string): Promise<ArrayBuffer> {
  const part = (type: string) => `--${PART_BORDER}\r\nContent-Type: ${type}\r\n\r\n`;
  return new Blob([part("application/json; charset=UTF-8"), description, "\r\n", part(mimeType), content, `\r\n--${PART_BORDER}--`]).arrayBuffer();
}
