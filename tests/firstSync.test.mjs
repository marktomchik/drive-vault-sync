// What the first sync announces must be what it then does, and counting itself must not change anything.
import assert from "node:assert/strict";
import test from "node:test";
import { Cloud, device } from "./cloud.mjs";

const snapshot = (cloud) => JSON.stringify([...cloud.files.values()].filter((file) => !file.mimeType?.includes("folder")).map((file) => [file.name, file.trashed, file.revisions?.length]));

async function shared() {
  const cloud = new Cloud().use();
  const A = device(cloud, "A", { "same.md": "same", "different.md": "from A", "only cloud.md": "cloud" });
  await A.firstUpload();
  const B = device(cloud, "B", { "same.md": "same", "different.md": "from B", "local 1.md": "1", "local 2.md": "2" });
  return { cloud, A, B };
}

test("the download preview counts exactly what the download then does", async () => {
  const { cloud, B } = await shared();
  const before = snapshot(cloud);
  const preview = await B.engine.previewFirstSync("cloud-to-local");
  assert.equal(snapshot(cloud), before);
  assert.deepEqual(
    { cloudFiles: preview.cloudFiles, download: preview.download, replace: preview.replace, same: preview.same, localOnly: preview.localOnly },
    { cloudFiles: 3, download: 1, replace: 1, same: 1, localOnly: ["local 1.md", "local 2.md"] }
  );
  const summary = await B.engine.resetLocalFromCloud(["local 1.md"], ["local 2.md"]);
  assert.equal(summary.downloads, preview.download + preview.replace);
  assert.equal(summary.uploads, 1);
  assert.equal(B.get("local 1.md"), "1");
  assert.equal(B.get("local 2.md"), undefined);
});

test("a note created after the preview is kept and uploaded, although nobody was asked about it", async () => {
  const { B } = await shared();
  const { localOnly } = await B.engine.previewFirstSync("cloud-to-local");
  B.put("written meanwhile.md", "new");
  await B.engine.resetLocalFromCloud([], localOnly);
  assert.equal(B.get("written meanwhile.md"), "new");
  assert.equal(B.get("local 1.md"), undefined);
});

test("the upload preview counts the files to send and reports a cloud copy that is already there", async () => {
  const cloud = new Cloud().use();
  const A = device(cloud, "A", { "a.md": "a", "b.md": "b" });
  const empty = await A.engine.previewFirstSync("local-to-cloud");
  assert.deepEqual([empty.cloudFiles, empty.upload], [0, 2]);
  await A.firstUpload();
  const B = device(cloud, "B", { "c.md": "c" });
  assert.equal((await B.engine.previewFirstSync("local-to-cloud")).cloudFiles, 2);
});
