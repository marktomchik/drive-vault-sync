// What the plugin hands to the sync engine: its settings and the state it keeps between syncs.
import { loadSource } from "./source.mjs";

const { DEFAULT_SETTINGS } = await loadSource({ types: ["DEFAULT_SETTINGS"] });

/** `saved` is changed in place; `onSave` sees every change first. */
export function savedState(saved = {}, settings = {}, onSave = () => {}) {
  return {
    settings: () => ({ ...DEFAULT_SETTINGS, ...settings }),
    saved: () => saved,
    remember: async (change, when) => {
      onSave(change, when);
      Object.assign(saved, structuredClone(change));
    },
    getVaultId: () => "vault",
    device: () => ({ deviceId: "device-a", deviceName: "Laptop" }),
    appendLog: async () => undefined
  };
}
