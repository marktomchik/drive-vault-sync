export class TAbstractFile {}
export class TFile extends TAbstractFile {
  constructor(path, stat = { mtime: Date.now(), size: 0 }) {
    super();
    this.path = path;
    this.stat = stat;
  }
}
export class TFolder extends TAbstractFile {}

/** Stand-in for an open note: `text` is what the editor shows (saved or not). */
export class MarkdownView {
  constructor(file, text) {
    this.file = file;
    this.text = text;
  }
  getViewData() {
    return this.text;
  }
}

export function normalizePath(path) {
  // Like Obsidian: one kind of slash and space, and composed Unicode letters (NFC).
  return path.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\.\//, "").replace(/[\u00A0\u202F]/g, " ").normalize("NFC");
}

export const notices = [];
export class Notice {
  constructor(message) {
    notices.push(message);
  }
  setMessage() {}
  hide() {}
}

export class Modal {
  constructor(app) {
    this.app = app;
  }
  open() {}
  close() {}
}

/** Settings rows are not rendered in tests; every call just returns the row. */
export class Setting {
  constructor() {
    return new Proxy(this, { get: (_target, key) => (key === "then" ? undefined : () => new Setting()) });
  }
}

export class Plugin {
  constructor(app) {
    this.app = app;
  }
}

export class PluginSettingTab {}
export const moment = Object.assign(() => ({ format: () => "" }), { locale: () => "en" });
export const language = { current: "en" };
export const getLanguage = () => language.current;
export function setIcon() {}

/** Tests that need Google replace `network.request`; everything else stays offline. */
export const network = {
  request: async () => {
    throw new Error("Network is not available in tests");
  }
};
export async function requestUrl(options) {
  return network.request(options);
}

export const Platform = { isMobile: false, isPhone: false, isDesktopApp: true };
