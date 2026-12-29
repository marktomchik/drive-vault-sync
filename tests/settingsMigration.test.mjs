// Settings saved by earlier releases must load without losing anything.
import assert from "node:assert/strict";
import test from "node:test";
import { loadSource } from "./source.mjs";

const { DEFAULT_SETTINGS, default: Plugin } = await loadSource({ types: ["DEFAULT_SETTINGS"], main: ["default"] });
const LEGACY = ["pluginStagingFolder", "stagedPluginIds", "autoInstallStagedPlugins"];

async function load(settings, rest = {}) {
  const plugin = Object.create(Plugin.prototype);
  plugin.app = { vault: { configDir: ".obsidian" } };
  plugin.manifest = { id: "drive-vault-sync" };
  plugin.readVaultDataFile = async () => ({ settings, ...rest });
  await plugin.loadSettings();
  return plugin;
}

test("import defaults: on, with tidy-up, newest copy only and a 6-hour full check", () => {
  assert.equal(DEFAULT_SETTINGS.externalImportMode, "on");
  assert.equal(DEFAULT_SETTINGS.externalTrashOriginals, true);
  assert.equal(DEFAULT_SETTINGS.externalDedupe, true);
  assert.equal(DEFAULT_SETTINGS.externalFullScanHours, 6);
});

test("settings of the removed plugin-delivery feature are dropped, everything else is kept", async () => {
  for (const key of LEGACY) assert.ok(!(key in DEFAULT_SETTINGS), key);
  const { settings } = await load({ deviceName: "PC", clientId: "id", ignoredPaths: "x/", pluginStagingFolder: "Плагіни", stagedPluginIds: "a", autoInstallStagedPlugins: true });
  assert.equal(settings.deviceName, "PC");
  assert.equal(settings.clientId, "id");
  assert.match(settings.ignoredPaths, /^x\/$/m);
  for (const key of LEGACY) assert.ok(!(key in settings), key);
});

test("a saved \"off\" is switched on once; turning it off again afterwards is kept", async () => {
  const first = (await load({ deviceName: "PC", externalImportMode: "off" })).settings;
  assert.equal(first.externalImportMode, "on");
  assert.equal(first.externalImportMigrated130, true);
  assert.equal(first.deviceName, "PC");
  const later = (await load({ externalImportMode: "off", externalImportMigrated130: true })).settings;
  assert.equal(later.externalImportMode, "off");
});
