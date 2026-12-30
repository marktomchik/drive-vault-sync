// Devices that ran 1.3.4 get the new version: same sign-in, same sync state, nothing transferred or asked again.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { loadSource } from "./source.mjs";
import { Cloud, MANIFEST, device, loadRelease, resetUi, settle, shim, toText, ui } from "./cloud.mjs";

/** The restored source of release 1.3.4. */
const COMMIT = "4538bef";
const directory = mkdtempSync(path.join(tmpdir(), "dvs-old-"));
after(() => rmSync(directory, { recursive: true, force: true }));
let old;
let OldPlugin;
try {
  const archive = execFileSync("git", ["archive", COMMIT, "src", "tsconfig.json"], { maxBuffer: 1e8, stdio: ["ignore", "pipe", "ignore"] });
  execFileSync("tar", ["-xf", "-"], { cwd: directory, input: archive });
  symlinkSync(path.resolve("node_modules"), path.join(directory, "node_modules"), "junction");
  old = await loadRelease(directory);
  OldPlugin = (await loadSource({ main: ["default"] }, undefined, directory)).default;
} catch (error) {
  // A shallow checkout has no history. Anything else is a real problem.
  if (!/git archive/.test(error.message)) throw error;
}
const options = { skip: old ? false : "the history with release 1.3.4 is not available" };

const FILES = {
  "Нотатка 😀.md": "перший рядок\nдругий\n",
  "bom.md": "\uFEFFwith a byte order mark\n",
  "crlf.md": "a\r\nb\r\n",
  "empty.md": "",
  "Folder/legacy.txt": new Uint8Array([0xcf, 0xf0, 0xe8, 0xe2, 0xb3, 0xf2]).buffer,
  "Folder/image.png": new Uint8Array([137, 80, 78, 71, 0, 255, 1]).buffer,
  "plain.md": "base\n"
};
/** 1.3.4 reads these as UTF-8 text and uploads them changed. */
const DAMAGED = ["bom.md", "Folder/legacy.txt"];
async function oldPair(files = FILES) {
  resetUi();
  shim.notices.length = 0;
  const cloud = new Cloud().use();
  const A = device(cloud, "A", files, { release: old });
  const B = device(cloud, "B", {}, { release: old });
  await A.engine.resetCloudFromLocal();
  await B.engine.resetLocalFromCloud([]);
  await settle(A, B);
  shim.notices.length = 0;
  return { cloud, A, B };
}
const contents = (item) => Object.fromEntries(item.list().map((name) => [name, Buffer.from(item.raw(name)).toString("hex")]));

test("the first sync after the update transfers nothing, asks nothing and leaves the cloud index alone", options, async () => {
  const { cloud, A, B } = await oldPair(Object.fromEntries(Object.entries(FILES).filter(([name]) => !DAMAGED.includes(name))));
  const before = [contents(A), contents(B)];
  const index = JSON.stringify(cloud.manifest().files);
  const newA = A.install();
  const newB = B.install();
  cloud.requests = [];
  for (const item of [newA, newB, newA]) {
    const summary = await item.sync();
    assert.deepEqual([summary.uploads, summary.downloads, summary.localDeletes, summary.remoteDeletes, summary.conflicts, summary.errors], [0, 0, 0, 0, 0, 0]);
  }
  assert.deepEqual([contents(newA), contents(newB)], before);
  assert.equal(JSON.stringify(cloud.manifest().files), index);
  assert.deepEqual(cloud.requests.filter((request) => request.kind === "create"), []);
  assert.deepEqual(ui.asked, []);
  assert.deepEqual(shim.notices, []);
  assert.ok(newA.state.link, "the vault is now tied to its cloud copy");
});

test("files 1.3.4 damaged in the cloud are repaired from the original, and it is never replaced by a damaged copy", options, async () => {
  const { cloud, A, B } = await oldPair();
  const original = Buffer.from(FILES["Folder/legacy.txt"]).toString("hex");
  const newA = A.install();
  assert.equal((await newA.sync()).uploads, 2);
  for (let round = 0; round < 3; round++) {
    await B.sync();
    await newA.sync();
    assert.equal(contents(newA)["Folder/legacy.txt"], original);
  }
  cloud.requests = [];
  await B.sync();
  await newA.sync();
  assert.deepEqual(cloud.requests.filter((request) => ["create", "update"].includes(request.kind) && request.name !== MANIFEST), [], "the two versions do not keep overwriting each other");
  assert.deepEqual(ui.asked, []);
});

test("edits made before the update are synced after it", options, async () => {
  const { A, B } = await oldPair();
  A.put("plain.md", "base\nfrom A\n");
  A.remove("crlf.md");
  B.put("plain.md", "from B\nbase\n");
  const [newA, newB] = [A.install(), B.install()];
  await settle(newA, newB);
  assert.equal(newA.get("plain.md"), "from B\nbase\nfrom A\n");
  assert.deepEqual(contents(newA), contents(newB));
  assert.equal(newB.get("crlf.md"), undefined);
});

test("an updated device and one still on 1.3.4 work together", options, async () => {
  const { cloud, A, B } = await oldPair();
  const newA = A.install();
  newA.put("plain.md", "from the new version\n");
  newA.put("Нова.md", "нова\n");
  newA.rename("empty.md", "Folder/renamed.md");
  await settle(newA, B);
  assert.equal(B.get("plain.md"), "from the new version\n");
  assert.equal(B.get("Нова.md"), "нова\n");
  assert.equal(B.get("Folder/renamed.md"), "");
  assert.equal(B.get("empty.md"), undefined);
  B.put("plain.md", "from the old version\n");
  B.remove("bom.md");
  await settle(B, newA);
  assert.equal(newA.get("plain.md"), "from the old version\n");
  assert.equal(newA.get("bom.md"), undefined);
  assert.deepEqual(newA.list(), B.list());
  assert.deepEqual(ui.asked, []);
  assert.equal(toText(cloud.head(cloud.files.get(cloud.manifest().files["plain.md"].driveFileId)).bytes), "from the old version\n");
});

test("\"replace the cloud copy\" pressed on 1.3.4 reaches an updated device without losing its own work", options, async () => {
  const { A, B } = await oldPair();
  A.put("plain.md", "replaced\n");
  A.remove("crlf.md");
  await A.engine.resetCloudFromLocal();
  const newB = B.install();
  newB.put("only-b.md", "work on B\n");
  await settle(newB, A);
  assert.equal(newB.get("plain.md"), "replaced\n");
  assert.equal(newB.get("crlf.md"), undefined);
  assert.equal(newB.get("only-b.md"), "work on B\n");
  assert.equal(A.get("only-b.md"), "work on B\n");
});

test("backups made by 1.3.4 can be restored", options, async () => {
  const { cloud, A } = await oldPair();
  await A.engine.createManualBackup("before");
  const newA = A.install();
  const before = contents(newA);
  newA.put("plain.md", "changed\n");
  newA.put("Folder/legacy.txt", "changed");
  newA.remove("Нотатка 😀.md");
  await newA.sync();
  const [backup] = cloud.manifest().manualBackups;
  await newA.engine.restoreFromBackup(backup.fileId);
  await newA.sync();
  const after = contents(newA);
  // 1.3.4 stored these already damaged, so only they cannot come back unchanged.
  for (const name of DAMAGED) {
    delete before[name];
    delete after[name];
  }
  assert.deepEqual(after, before);
});

test("going back to 1.3.4 keeps every note and goes on syncing", options, async () => {
  const { A, B } = await oldPair(Object.fromEntries(Object.entries(FILES).filter(([name]) => !DAMAGED.includes(name))));
  const [newA, newB] = [A.install(), B.install()];
  newA.put("plain.md", "base\nfrom the new version\n");
  newA.put("Папка/Нова.md", "нова\n");
  newB.remove("crlf.md");
  await settle(newA, newB);
  const [backA, backB] = [newA.install(old), newB.install(old)];
  const before = contents(backA);
  for (const item of [backA, backB]) {
    const summary = await item.sync();
    assert.deepEqual([summary.uploads, summary.downloads, summary.localDeletes, summary.remoteDeletes, summary.conflicts], [0, 0, 0, 0, 0]);
  }
  assert.deepEqual(contents(backA), before);
  assert.deepEqual(contents(backB), before);
  backA.put("plain.md", "base\nfrom the new version\nafter going back\n");
  backB.remove("empty.md");
  await settle(backA, backB);
  assert.equal(backB.get("plain.md"), "base\nfrom the new version\nafter going back\n");
  assert.equal(backA.get("empty.md"), undefined);
  assert.deepEqual(ui.asked, []);
  // And forward again.
  const [againA, againB] = [backA.install(), backB.install()];
  await settle(againA, againB);
  assert.deepEqual(contents(againA), contents(againB));
  assert.deepEqual(contents(againA), contents(backA));
});

test("the sign-in, settings and sync state in data.json survive the update and the way back", options, async () => {
  const { default: NewPlugin } = await loadSource({ main: ["default"] });
  const folder = ".obsidian/plugins/drive-vault-sync";
  const files = {
    [`${folder}/data.json`]: JSON.stringify({
      auth: { access_token: "a", refresh_token: "r", expires_at: 1, scope: "https://www.googleapis.com/auth/drive.file" },
      index: { "n.md": { path: "n.md", lastSyncedHash: "h", lastSyncedAt: 1, deleted: false, baseSnapshot: "text", lastSyncedRemoteId: "id" } },
      localManifest: { version: 1, deviceId: "device", updatedAt: 1, records: { "n.md": { path: "n.md", lastKnownLocalHash: "h" } } },
      vaultId: "vault", deviceId: "device", initialSyncCompleted: true, syncFailures: [], offlineQueue: [],
      settings: { deviceName: "PC", clientId: "id", clientSecret: "secret", remoteFolderName: "Mine", ignoredPaths: "Private/", externalImportMode: "on", externalImportMigrated130: true, externalTrashOriginals: true, conflictPolicy: "keep-both" }
    })
  };
  const start = async (Plugin) => {
    const plugin = Object.create(Plugin.prototype);
    const adapter = {
      exists: async (name) => name in files,
      read: async (name) => files[name],
      write: async (name, text) => { files[name] = text; },
      remove: async (name) => { delete files[name]; },
      rename: async (from, to) => { files[to] = files[from]; delete files[from]; }
    };
    Object.assign(plugin, {
      app: { vault: { configDir: ".obsidian", adapter } }, manifest: { id: "drive-vault-sync", dir: folder },
      cachedRawData: null, dataLoadFailed: false, dataWriteChain: Promise.resolve(), log: () => {}, appendSyncLog: async () => {}
    });
    await plugin.loadSettings();
    await plugin.loadPluginData();
    return plugin;
  };
  const kept = ({ pluginData, settings }) => structuredClone({
    auth: pluginData.auth, index: pluginData.index, records: pluginData.localManifest.records, vaultId: pluginData.vaultId, deviceId: pluginData.deviceId,
    done: pluginData.initialSyncCompleted, settings: Object.fromEntries(["deviceName", "clientId", "clientSecret", "remoteFolderName", "ignoredPaths", "externalImportMode", "externalTrashOriginals", "conflictPolicy"].map((key) => [key, settings[key]]))
  });
  const before = kept(await start(OldPlugin));
  for (const Plugin of [NewPlugin, OldPlugin, NewPlugin]) {
    const plugin = await start(Plugin);
    assert.deepEqual(kept(plugin), before);
    await plugin.savePluginData({});
  }
});
