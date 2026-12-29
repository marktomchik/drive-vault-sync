// What the user is told about the state of the sync: never "everything is synced" while something waits.
import assert from "node:assert/strict";
import test from "node:test";
import { loadSource, shim } from "./source.mjs";

const { overallState, default: Plugin, ConnectionError } = await loadSource({ status: ["overallState"], main: ["default"], googleRequest: ["ConnectionError"] });
const summary = (extra = {}) => ({ startedAt: 1, finishedAt: 2, uploads: 0, downloads: 0, localDeletes: 0, remoteDeletes: 0, conflicts: 0, errors: 0, ...extra });
const state = (status, failures = 0) => overallState({ connected: true, syncing: false, firstSyncDone: true, failures, status: { state: "idle", lastFinishedAt: 2, lastSummary: summary(), ...status } });

test("a postponed conflict, failed files and a lost connection are never shown as synced", () => {
  assert.equal(state({}), "synced");
  assert.equal(state({ lastSummary: summary({ conflicts: 1 }) }), "decisions");
  assert.equal(state({ lastSummary: summary({ errors: 2 }) }, 2), "failed");
  assert.equal(state({ lastSummary: summary({ errors: 2 }) }), "not-synced", "the list was cleared, the files are still not synced");
  assert.equal(state({ state: "error", offline: true }), "offline");
  assert.equal(state({ state: "error" }), "error");
});

test("the status saved by 1.3.4 is still understood", () => {
  assert.equal(state({ lastError: "net::ERR_INTERNET_DISCONNECTED", state: "error" }), "error");
  assert.equal(overallState({ connected: true, syncing: false, firstSyncDone: true, failures: 0, status: undefined }), "not-synced");
});

function plugin(answers, settings = {}) {
  shim.notices.length = 0;
  const item = Object.create(Plugin.prototype);
  const calls = { syncs: 0 };
  Object.assign(item, {
    settings: { cloudWatchEnabled: true, ...settings }, pluginData: { auth: {}, initialSyncCompleted: true, syncStatus: { state: "idle", lastSummary: summary() }, lastRemoteManifestVersion: "m" },
    dirtyPaths: new Set(), pendingEventPaths: new Set(), normalUploadUnlocked: true, log: () => {}, appendSyncLog: async () => {},
    savePluginData: async (data) => { Object.assign(item.pluginData, data); }, rememberCurrentRemoteMarkers: async () => {}, updateStatusBar: () => {}, requestStatusRefresh: () => {},
    hasNewExternalFiles: async () => false, drive: { getManifestMarker: async () => "m" },
    syncEngine: { isRunning: () => false, getProgress: () => ({ active: false }), consumeLocalWrites: () => new Set(), syncNow: async () => { calls.syncs += 1; const answer = answers.shift(); if (answer instanceof Error) throw answer; return answer; } }
  });
  return { item, calls };
}

test("without a connection the user is told once, and the sync is repeated as soon as Drive answers", async () => {
  const lost = () => new ConnectionError("net::ERR_INTERNET_DISCONNECTED");
  const { item, calls } = plugin([lost(), lost(), summary({ uploads: 1 })]);
  await item.syncNow();
  await item.syncNow();
  assert.equal(shim.notices.length, 1);
  assert.equal(item.pluginData.syncStatus.offline, true);
  assert.equal(item.pluginData.syncStatus.lastSummary.finishedAt, 2, "the last good sync is remembered");
  await item.checkCloudForChanges();
  assert.equal(calls.syncs, 3);
  assert.equal(item.pluginData.syncStatus.state, "idle");
  assert.equal(item.pluginData.syncStatus.offline, undefined);
  await item.checkCloudForChanges();
  assert.equal(calls.syncs, 3, "nothing to repeat any more");
});
