// Builds the real code from src/ against the Obsidian stand-in, so tests check src/ and nothing else.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const shimPath = path.resolve("tests/obsidian-shim.mjs");
export const shim = await import(pathToFileURL(shimPath).href);
globalThis.window = globalThis;

/**
 * @param {Record<string, string[]>} modules e.g. { sync: ["SyncEngine"] } for src/sync.ts
 * @param {string} [dialogs] Module source that replaces src/modals.ts, so a test can answer the dialogs.
 * @param {string} [root] Folder that holds the src/ to build; this checkout by default.
 */
export async function loadSource(modules, dialogs, root = process.cwd()) {
  const directory = mkdtempSync(path.join(tmpdir(), "dvs-test-"));
  const outfile = path.join(directory, "source.mjs");
  try {
    await build({
      stdin: {
        contents: Object.entries(modules).map(([file, names]) => `export { ${names.join(", ")} } from "./src/${file}";`).join("\n"),
        resolveDir: root,
        loader: "ts"
      },
      outfile,
      bundle: true,
      platform: "node",
      format: "esm",
      plugins: [{
        name: "obsidian-shim",
        setup(pluginBuild) {
          if (dialogs) {
            pluginBuild.onResolve({ filter: /^\.\/modals$/ }, () => ({ path: "modals", namespace: "dialogs" }));
            pluginBuild.onLoad({ filter: /.*/, namespace: "dialogs" }, () => ({ contents: dialogs, loader: "js" }));
          }
          // External, so the test and the bundle share one copy (instanceof TFile must work across both).
          pluginBuild.onResolve({ filter: /^obsidian$/ }, () => ({ path: pathToFileURL(shimPath).href, external: true }));
          pluginBuild.onResolve({ filter: /^qrcode$/ }, () => ({ path: "qrcode", namespace: "stub" }));
          pluginBuild.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: "export async function toDataURL() { return ''; }", loader: "js" }));
        }
      }]
    });
    return await import(pathToFileURL(outfile).href);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export const bytes = (text) => new TextEncoder().encode(text).buffer;

export async function sha(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export const manifestOf = (files = {}) => ({ version: 1, vaultId: "v", updatedAt: 0, files });
