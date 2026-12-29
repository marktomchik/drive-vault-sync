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

test("a new installation never imports, tidies up or trashes files in Google Drive by itself", async () => {
  const plugin = Object.create(Plugin.prototype);
  plugin.app = { vault: { configDir: ".obsidian" } };
  plugin.manifest = { id: "drive-vault-sync" };
  plugin.readVaultDataFile = async () => null;
  await plugin.loadSettings();
  for (const settings of [DEFAULT_SETTINGS, plugin.settings]) {
    assert.equal(settings.externalImportMode, "off");
    assert.equal(settings.externalTrashOriginals, false);
    assert.equal(settings.externalDedupe, false);
  }
});

test("an existing installation keeps the import settings it had, saved or not", async () => {
  const implicit = (await load({ deviceName: "PC" })).settings;
  assert.deepEqual([implicit.externalImportMode, implicit.externalTrashOriginals, implicit.externalDedupe], ["on", true, true]);
  const saved = (await load({ externalImportMode: "off", externalImportMigrated130: true, externalTrashOriginals: false, externalDedupe: false })).settings;
  assert.deepEqual([saved.externalImportMode, saved.externalTrashOriginals, saved.externalDedupe], ["off", false, false]);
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
