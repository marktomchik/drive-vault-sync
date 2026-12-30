// What the user is told about the state of the sync: never "everything is synced" while something waits.
import assert from "node:assert/strict";
import test from "node:test";
import { loadSource, shim } from "./source.mjs";

globalThis.activeDocument ??= { visibilityState: "visible" };
globalThis.navigator ??= {}; // Node 20, used by the release build, has none
const { overallState, default: Plugin, Timers, ConnectionError } = await loadSource({ status: ["overallState"], main: ["default"], timers: ["Timers"], googleRequest: ["ConnectionError"] });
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
    dirtyPaths: new Set(), pendingEventPaths: new Set(), autoSyncAllowed: true, lastAt: {}, timers: new Timers(), log: () => {}, appendSyncLog: async () => {},
    savePluginDataNow: async (data) => { Object.assign(item.pluginData, data); }, provider: { marker: () => "m" }, updateStatusBar: () => {}, requestStatusRefresh: () => {},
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

test("a change another device saves during a sync is noticed by the next check", async () => {
  const { item, calls } = plugin([summary(), summary()]);
  let onDrive = "m2";
  item.provider = { marker: () => "m2" };
  item.drive = { getManifestMarker: async () => onDrive };
  await item.checkCloudForChanges();
  assert.equal(calls.syncs, 1);
  assert.equal(item.pluginData.lastRemoteManifestVersion, "m2");
  onDrive = "m3"; // saved after this sync had read the index, but before it finished
  await item.checkCloudForChanges();
  assert.equal(calls.syncs, 2);
});

test("nothing is asked from Google in the background or after the plugin was turned off", async () => {
  const { item, calls } = plugin([]);
  let requests = 0;
  item.drive = { getManifestMarker: async () => { requests += 1; return "other"; } };
  activeDocument.visibilityState = "hidden";
  await item.checkCloudForChanges();
  activeDocument.visibilityState = "visible";
  item.unloaded = true;
  await item.checkCloudForChanges();
  await item.syncNow();
  await item.runStartupSync();
  assert.equal(requests, 0);
  assert.equal(calls.syncs, 0);
});

test("edits and checks wait for the sync at startup, and what was edited meanwhile is sent after it", async () => {
  const { item, calls } = plugin([summary()], { autoSyncEnabled: true, syncDebounceSeconds: 2 });
  item.autoSyncAllowed = false;
  item.scheduleAutoSync();
  assert.equal(item.timers.isRunning("edits"), false, "too early");
  item.configureTimers = () => {};
  const running = item.runStartupSync();
  item.pendingEventPaths.add("Note.md");
  await running;
  assert.equal(calls.syncs, 1);
  assert.deepEqual([...item.dirtyPaths], ["Note.md"]);
  assert.equal(item.timers.isRunning("edits"), true);
  item.timers.stopAll();
});

test("what the sync wrote itself is not sent back as an edit", async () => {
  const { item } = plugin([summary()], { autoSyncEnabled: true, syncDebounceSeconds: 2 });
  item.syncEngine.consumeLocalWrites = () => new Set(["Downloaded.md"]);
  const running = item.syncNow();
  item.pendingEventPaths.add("Downloaded.md");
  await running;
  assert.equal(item.dirtyPaths.size, 0);
  assert.equal(item.timers.isRunning("edits"), false);
});

test("a timer started again replaces the first one, and a stopped one never runs", async () => {
  const timers = new Timers();
  const ran = [];
  timers.after("a", 5, () => ran.push("first"));
  timers.after("a", 10, () => ran.push("second"));
  timers.after("b", 5, () => ran.push("stopped"));
  assert.equal(timers.stop("b"), true);
  assert.equal(timers.stop("b"), false);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.deepEqual(ran, ["second"]);
  assert.equal(timers.isRunning("a"), false);
  timers.every("c", 5, () => ran.push("c"));
  timers.stopAll();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(ran, ["second"]);
});
