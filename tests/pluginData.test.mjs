// data.json holds the sign-in, the settings and the sync state: damage to it must never reach the notes.
import assert from "node:assert/strict";
import test from "node:test";
import { loadSource, shim } from "./source.mjs";

const { default: Plugin } = await loadSource({ main: ["default"] });
const DATA = ".obsidian/plugins/drive-vault-sync/data.json";

async function start(files) {
  shim.notices.length = 0;
  const plugin = Object.create(Plugin.prototype);
  const adapter = {
    exists: async (path) => path in files,
    read: async (path) => files[path],
    write: async (path, text) => { files[path] = text; },
    remove: async (path) => { if (!(path in files)) throw new Error("ENOENT"); delete files[path]; },
    rename: async (from, to) => { files[to] = files[from]; delete files[from]; }
  };
  Object.assign(plugin, {
    app: { vault: { configDir: ".obsidian", adapter } }, manifest: { id: "drive-vault-sync", dir: ".obsidian/plugins/drive-vault-sync" },
    cachedRawData: null, dataLoadFailed: false, dataWriteChain: Promise.resolve(), log: () => {}, appendSyncLog: async () => {}
  });
  await plugin.loadSettings();
  await plugin.loadPluginData();
  return plugin;
}
const saved = (extra = {}) => JSON.stringify({
  auth: { refreshToken: "token" }, index: { "n.md": { path: "n.md", lastSyncedHash: "h", lastSyncedAt: 1, deleted: false } },
  vaultId: "vault", deviceId: "device", initialSyncCompleted: true, settings: { deviceName: "PC", clientId: "id" }, ...extra
});

test("data saved by 1.3.4 keeps the sign-in, the finished first sync, the settings and the index", async () => {
  const plugin = await start({ [DATA]: saved() });
  assert.deepEqual(plugin.getStoredAuth(), { refreshToken: "token" });
  assert.equal(plugin.isInitialSyncCompleted(), true);
  assert.equal(plugin.settings.clientId, "id");
  assert.equal(plugin.pluginData.index["n.md"].lastSyncedHash, "h");
  assert.equal(plugin.pluginData.vaultId, "vault");
  assert.equal(plugin.pluginData.deviceId, "device");
});

test("the link to the cloud copy and unfinished writes survive a restart", async () => {
  const files = { [DATA]: saved() };
  const plugin = await start(files);
  const extra = { cloudLink: { vaultId: "v", linkedAt: 1 }, pendingWrites: { "n.md": { from: "a", to: "b", remote: "b" } } };
  await plugin.savePluginDataNow(extra);
  assert.deepEqual(JSON.parse(files[DATA]).pendingWrites, extra.pendingWrites, "on disk as soon as the call returns");
  const again = await start(files);
  assert.deepEqual(again.pluginData.cloudLink, extra.cloudLink);
  assert.deepEqual(again.pluginData.pendingWrites, extra.pendingWrites);
});

test("a damaged data.json is replaced by the last good copy", async () => {
  for (const damaged of ["", "{\"auth\":", "null", "[]"]) {
    const plugin = await start({ [DATA]: damaged, [`${DATA}.bak`]: saved() });
    assert.deepEqual(plugin.getStoredAuth(), { refreshToken: "token" }, JSON.stringify(damaged));
  }
});

test("a save cut off before its last step continues with the newest state", async () => {
  const plugin = await start({ [`${DATA}.bak`]: saved({ deviceId: "older" }), [`${DATA}.tmp`]: saved({ deviceId: "newest" }) });
  assert.equal(plugin.pluginData.deviceId, "newest");
});

test("without any readable copy syncing stops and the file is not overwritten", async () => {
  const files = { [DATA]: "damaged", [`${DATA}.bak`]: "" };
  const plugin = await start(files);
  plugin.pluginData.auth = { refreshToken: "new" };
  plugin.pluginData.initialSyncCompleted = true;
  let synced = false;
  plugin.syncEngine = { isRunning: () => false, syncNow: async () => { synced = true; } };
  await plugin.syncNow(true);
  assert.equal(synced, false);
  await assert.rejects(async () => plugin.resetLocalFromCloud([]), /unreadable/);
  await plugin.savePluginDataNow({ vaultId: "x" });
  assert.equal(files[DATA], "damaged");
});
