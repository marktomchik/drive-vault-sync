// First sync with "Download from Google Drive": files that already match are not downloaded again.
import assert from "node:assert/strict";
import test from "node:test";
import { loadSource } from "./source.mjs";

const { SyncEngine } = await loadSource({ sync: ["SyncEngine"] });
const localFile = (hash) => ({ hash, size: 1, isText: true, extension: "md", mtime: 1 });

function createEngine(local, cloud) {
  const result = { writes: [], deletes: [], uploads: [], index: null };
  const files = {};
  for (const [path, hash] of Object.entries(cloud)) files[path] = { path, hash, driveFileId: `id-${path}`, revision: "r1", size: 1, deleted: false };
  const engine = new SyncEngine({
    scanner: { scan: async () => local, read: async (path) => `text of ${path}` },
    provider: { prepare: async () => ({ manifest: { files }, filesFolderId: "f" }), download: async (path) => ({ content: `cloud ${path}`, isText: true }), save: async () => ({ contested: [], changedByOthers: false }) },
    drive: { saveManifest: async () => {} },
    getBackupEnabled: () => false,
    setIndex: async (index) => { result.index = index; },
    getIndex: () => ({}),
    getLocalManifest: () => undefined,
    setLocalManifest: async () => {},
    getDeviceId: () => "dev",
    getDeviceName: () => "PC"
  });
  engine.log = async () => {};
  engine.writeLocal = async (path) => { result.writes.push(path); };
  engine.safeLocalDelete = async (path) => { result.deletes.push(path); };
  engine.uploadLocal = async (path) => { result.uploads.push(path); };
  engine.reportFailedTransfers = async () => {};
  engine.buildScanCache = () => ({});
  return { engine, result };
}

test("only missing and different files are downloaded", async () => {
  const { engine, result } = createEngine(
    { "a.md": localFile("H1"), "b.md": localFile("OLD"), "local-only.md": localFile("L") },
    { "a.md": "H1", "b.md": "NEW", "c.md": "H3" }
  );
  const summary = await engine.resetLocalFromCloud(["local-only.md"]);
  assert.deepEqual(result.writes.sort(), ["b.md", "c.md"]);
  assert.equal(summary.downloads, 2);
  assert.deepEqual(Object.keys(result.index).sort(), ["a.md", "b.md", "c.md"]);
  assert.equal(result.index["a.md"].lastSyncedHash, "H1");
  assert.equal(result.index["a.md"].lastSyncedRemoteId, "id-a.md");
  assert.deepEqual(result.deletes, []);
  assert.deepEqual(result.uploads, ["local-only.md"]);
});

test("an empty vault downloads everything", async () => {
  const { engine, result } = createEngine({}, { "a.md": "H1", "b.md": "H2" });
  assert.equal((await engine.resetLocalFromCloud([])).downloads, 2);
  assert.deepEqual(result.writes.sort(), ["a.md", "b.md"]);
});

test("a local file missing from the cloud and not kept is deleted", async () => {
  const { engine, result } = createEngine({ "x.md": localFile("X") }, { "a.md": "H1" });
  await engine.resetLocalFromCloud([]);
  assert.deepEqual(result.deletes, ["x.md"]);
});

test("if the local copy cannot be read, the file is downloaded instead", async () => {
  const { engine, result } = createEngine({ "a.md": localFile("H1") }, { "a.md": "H1" });
  engine.options.scanner.read = async () => { throw new Error("locked"); };
  assert.equal((await engine.resetLocalFromCloud([])).downloads, 1);
  assert.deepEqual(result.writes, ["a.md"]);
});
