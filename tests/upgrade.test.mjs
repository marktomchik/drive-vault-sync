// Devices that ran 1.3.4 get the new version: same sign-in, same sync state, nothing transferred or asked again.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { Cloud, MANIFEST, device, loadRelease, resetUi, settle, shim, toText, ui } from "./cloud.mjs";

/** The restored source of release 1.3.4. */
const COMMIT = "4538bef";
const directory = mkdtempSync(path.join(tmpdir(), "dvs-old-"));
after(() => rmSync(directory, { recursive: true, force: true }));
let old;
try {
  const archive = execFileSync("git", ["archive", COMMIT, "src", "tsconfig.json"], { maxBuffer: 1e8, stdio: ["ignore", "pipe", "ignore"] });
  execFileSync("tar", ["-xf", "-"], { cwd: directory, input: archive });
  symlinkSync(path.resolve("node_modules"), path.join(directory, "node_modules"), "junction");
  old = await loadRelease(directory);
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
