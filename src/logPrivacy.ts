/** Makes a sync report safe to share: no sign-in data, addresses, device names, folders or note names. */

/** Texts written by the plugin itself, never by the user. Text under any other key is hidden. */
const TECHNICAL_KEYS = new Set(["reason", "status", "choice", "version", "localHash", "remoteHash", "baseHash", "marker", "previous", "operation", "action"]);
const PATH_KEYS = new Set(["path", "copyPath", "oldPath", "newPath"]);
const TEXT_KEYS = new Set(["error", "message", "stack"]);
const LOG_LINE = /^(\S+ \[\w+\] [\w-]+)(?: (.*))?$/;

export type KnownNames = {
  /** Vault paths that may appear in the report. */
  paths: string[];
  /** Device names, the account, folder names. */
  names: string[];
};

export function redactReport(text: string, known: KnownNames): string {
  const aliases = new Map<string, string>();
  // The same file gets the same number everywhere, so its story can still be followed.
  const alias = (path: string) => {
    let name = aliases.get(path);
    if (!name) {
      name = `[file ${aliases.size + 1}]${/\.[a-z0-9]{1,5}$/i.exec(path)?.[0] ?? ""}`;
      aliases.set(path, name);
    }
    return name;
  };
  // Longest first, so a name that contains another one is replaced as a whole.
  const byLength = (a: string, b: string) => b.length - a.length;
  const paths = [...new Set(known.paths)].filter((path) => path && text.includes(path)).sort(byLength);
  const names = [...new Set(known.names)].filter((name) => name.trim() && text.includes(name)).sort(byLength);

  const cleanText = (value: string): string => {
    let result = hideAccess(value);
    for (const path of paths) result = result.split(path).join(alias(path));
    for (const name of names) result = result.split(name).join("[name]");
    return result
      .replace(/“[^”]*”/g, "“[name]”")
      .replace(/«[^»]*»/g, "«[name]»")
      .replace(/(file not found: |create folder: |collision: |writing ")(?!\[file \d+\])[^\n]*/gi, "$1[name]")
      .replace(/(?:[a-z]:\\|file:\/\/|\/(?:Users|home|storage|var|private|data|mnt|Volumes)\/)[^"'\n)]*/gi, "[folder]")
      .replace(/[^\s"'()[\]]+\.(?:md|canvas|base|pdf|docx?|xlsx?|png|jpe?g|gif|webp|svg|mp3|m4a|mp4|txt|csv)\b/gi, "[name]");
  };
  const cleanValue = (value: unknown, key: string): unknown => {
    if (typeof value === "string") {
      if (PATH_KEYS.has(key)) return alias(value);
      if (TEXT_KEYS.has(key)) return cleanText(value);
      return TECHNICAL_KEYS.has(key) ? hideAccess(value).slice(0, 60) : "[hidden]";
    }
    if (Array.isArray(value)) return value.map((item) => cleanValue(item, key));
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, cleanValue(item, name)]));
    }
    return value;
  };

  return text.split("\n").map((line) => {
    const entry = LOG_LINE.exec(line);
    if (!entry) return cleanText(line);
    if (!entry[2]) return line;
    try {
      const details = JSON.parse(entry[2]) as unknown;
      if (typeof details === "object") return `${entry[1]} ${JSON.stringify(cleanValue(details, ""))}`;
    } catch {
      // Cut off or not structured: nothing can be told apart in it.
    }
    return `${entry[1]} [hidden]`;
  }).join("\n");
}

/** Tokens, client IDs and secrets, sign-in links and e-mail addresses. */
function hideAccess(value: string): string {
  return value
    .replace(/payload=[^\s"&]+/g, "payload=[hidden]")
    .replace(/\b(?:ya29\.|1\/\/|GOCSPX-|Bearer\s+)[\w.~+/=-]+/g, "[hidden]")
    .replace(/\b[\w-]+\.apps\.googleusercontent\.com/g, "[hidden]")
    .replace(/[^\s"'<>()[\]:,;]+@[^\s"'<>()[\]:,;]+\.[^\s"'<>()[\]:,;]+/g, "[address]");
}
