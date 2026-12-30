// Writing into the vault: a note lands exactly where the sync says, or the sync is told that it could not.
import assert from "node:assert/strict";
import test from "node:test";
import { loadSource, shim } from "./source.mjs";

const { byteSize, conflictPath, localBackupFolder, writeVaultFile } = await loadSource({
  utils: ["byteSize"], vaultFiles: ["conflictPath", "localBackupFolder", "writeVaultFile"]
});

function vaultWith(items = {}) {
  const log = [];
  const items_ = new Map(Object.entries(items));
  const note = (action) => async (target, content) => {
    const path = typeof target === "string" ? target : target.path;
    log.push([action, path]);
    if (action === "createFolder") items_.set(path, new shim.TFolder(path));
    else items_.set(path, Object.assign(new shim.TFile(path), { content }));
  };
  const vault = {
    log,
    items: items_,
    getAbstractFileByPath: (path) => items_.get(path) ?? null,
    adapter: { exists: async (path) => items_.has(path), mkdir: note("mkdir"), write: note("write"), writeBinary: note("writeBinary") }
  };
  for (const action of ["createFolder", "create", "createBinary", "modify", "modifyBinary"]) vault[action] = note(action);
  return vault;
}

test("missing folders are created from the outside in, existing files are replaced", async () => {
  const vault = vaultWith();
  await writeVaultFile(vault, "Projects/2026/Plan.md", "one");
  await writeVaultFile(vault, "Projects/2026/Plan.md", "two");
  await writeVaultFile(vault, "photo.png", new Uint8Array([1, 2]).buffer);
  assert.deepEqual(vault.log, [
    ["createFolder", "Projects"], ["createFolder", "Projects/2026"], ["create", "Projects/2026/Plan.md"],
    ["modify", "Projects/2026/Plan.md"], ["createBinary", "photo.png"]
  ]);
  assert.equal(vault.items.get("Projects/2026/Plan.md").content, "two");
});

test("a taken name is an error; nothing is written under another name", async () => {
  const folder = vaultWith({ "Daily.md": new shim.TFolder("Daily.md") });
  await assert.rejects(writeVaultFile(folder, "Daily.md", "text"), /folder/i);
  const file = vaultWith({ Notes: new shim.TFile("Notes") });
  await assert.rejects(writeVaultFile(file, "Notes/a.md", "text"), /Notes/);
  const otherCase = vaultWith();
  otherCase.create = async () => { throw new Error("File already exists."); };
  await assert.rejects(writeVaultFile(otherCase, "a.md", "text"), /same name/i);
  assert.deepEqual([folder.log, file.log, otherCase.log], [[], [], []]);
});

test("hidden folders go through the adapter; a byte order mark survives", async () => {
  const vault = vaultWith();
  await writeVaultFile(vault, ".sync/backups/x/before.md", "old");
  assert.deepEqual(vault.log, [["mkdir", ".sync"], ["mkdir", ".sync/backups"], ["mkdir", ".sync/backups/x"], ["write", ".sync/backups/x/before.md"]]);
  await writeVaultFile(vault, "bom.md", "\uFEFFtext");
  assert.deepEqual([...new Uint8Array(vault.items.get("bom.md").content)].slice(0, 3), [0xef, 0xbb, 0xbf]);
});

test("names of copies keep folder and extension, avoid taken and forbidden names", () => {
  const free = () => false;
  assert.match(conflictPath("Notes/My.plan.md", "Phone: “A/B”", free), /^Notes\/My\.plan conflict \d{4}-\d\d-\d\d \d{4} Phone- “A-B”\.md$/);
  assert.match(conflictPath("Makefile", "...", free), /^Makefile conflict \d{4}-\d\d-\d\d \d{4} device$/);
  assert.match(conflictPath("a.md", "PC", (path) => !path.includes("(3)")), / PC \(3\)\.md$/);
  assert.match(localBackupFolder("Notes/a.md"), /^\.sync\/backups\/[\d-]{19}\/a\.md-\w+$/);
  assert.notEqual(localBackupFolder("Notes/a.md").split("/").pop(), localBackupFolder("Other/a.md").split("/").pop());
});

test("sizes are counted in UTF-8", () => {
  for (const text of ["", "abc", "Щоденник", "€ 5", "🎉🎉", "\ud83c", "\udf89x", "\ud83c\ud83c\udf89\udf89"]) {
    assert.equal(byteSize(text), new TextEncoder().encode(text).byteLength, JSON.stringify(text));
  }
});
