// "Can a note get lost?" — the 14 data-integrity scenarios, played by several devices on one Drive.
import assert from "node:assert/strict";
import test from "node:test";
import { Cloud, MANIFEST, backupsHold, device, hashOf, notices, pair, resetUi, settle, shim, toBytes, toText, ui } from "./cloud.mjs";

const refuses = async (action, pattern) => {
  let message;
  try { await action(); } catch (error) { message = error.message; }
  assert.match(message ?? "(finished without an error)", pattern);
};
/** Everything a person could still read on these devices. */
const readable = (...devices) => devices.map((item) => item.texts().join("\n")).join("\n");
const same = (A, B) => assert.deepEqual(Object.fromEntries(B.list().map((path) => [path, B.get(path)])), Object.fromEntries(A.list().map((path) => [path, A.get(path)])));
async function withClock(offset, action) {
  const now = Date.now;
  Date.now = () => now() + offset;
  try { return await action(); } finally { Date.now = now; }
}
const once = (matches, action) => {
  let done = false;
  return async (request) => {
    if (done || !matches(request)) return undefined;
    done = true;
    return action(request);
  };
};

// 1 -------------------------------------------------------------------------
test("1. edits in different places of one note are combined on both devices", async () => {
  const { A, B } = await pair({ "n.md": "# List\n- [ ] one\n- [ ] two\n- [ ] three\n- [ ] four\n" });
  A.put("n.md", "# List\n- [x] one\n- [ ] two\n- [ ] three\n- [ ] four\n");
  B.put("n.md", "# List\n- [ ] one\n- [ ] two\n- [ ] three\n- [x] four\n");
  await settle(A, B);
  assert.equal(A.get("n.md"), "# List\n- [x] one\n- [ ] two\n- [ ] three\n- [x] four\n");
  same(A, B);
  assert.equal(ui.asked.length, 0);
});

test("1. lines added at the end on both devices are both kept", async () => {
  const { A, B } = await pair({ "n.md": "start" });
  A.put("n.md", "start\nfrom A");
  B.put("n.md", "start\nfrom B");
  await settle(A, B);
  same(A, B);
  assert.deepEqual(A.get("n.md").split("\n").sort(), ["from A", "from B", "start"]);
});

test("1. deleting a line on one device and editing elsewhere on the other moves nothing", async () => {
  const { A, B } = await pair({ "n.md": "a\n\nb\n\nc\nd\ne\n" });
  A.put("n.md", "A!\n\nb\n\nc\nd\ne\n");
  B.put("n.md", "a\n\nb\n\nd\ne\n");
  await settle(A, B);
  assert.equal(A.get("n.md"), "A!\n\nb\n\nd\ne\n");
  same(A, B);
});

test("1. the same line edited twice: postponing changes nothing, every answer keeps the other version", async () => {
  for (const answer of ["keep-both", "keep-local", "keep-remote"]) {
    const { cloud, A, B } = await pair({ "n.md": "base\n" });
    A.put("n.md", "EDIT-A\n");
    B.put("n.md", "EDIT-B\n");
    await A.sync();
    await B.sync();
    assert.equal(A.get("n.md"), "EDIT-A\n");
    assert.equal(B.get("n.md"), "EDIT-B\n");
    ui.conflict = () => answer;
    await settle(B, A);
    same(A, B);
    for (const text of ["EDIT-A\n", "EDIT-B\n"]) {
      assert.ok(A.texts().includes(text) || backupsHold(cloud, B, text), `${answer}: ${text.trim()} must stay available`);
    }
  }
});

test("1. two conflicts of one note within a minute keep separate copies", async () => {
  const { A, B } = await pair({ "n.md": "base\n" });
  ui.conflict = () => "keep-both";
  for (const round of ["1", "2"]) {
    A.put("n.md", `A${round}\n`);
    B.put("n.md", `B${round}\n`);
    await settle(A, B);
  }
  for (const text of ["B1", "B2", "A2"]) assert.match(readable(A), new RegExp(text));
  same(A, B);
});

// 2 -------------------------------------------------------------------------
for (const kind of ["info", "update"]) {
  test(`2. two devices saving the index at the same moment lose nothing (${kind})`, async () => {
    const { cloud, A, B } = await pair({ "n.md": "base\n", "x.md": "x\n", "y.md": "y\n" });
    ui.conflict = () => "keep-both";
    A.put("n.md", "EDIT-A\n");
    B.put("n.md", "EDIT-B\n");
    A.put("x.md", "x from A\n");
    B.put("y.md", "y from B\n");
    A.put("new-a.md", "new A\n");
    B.put("new-b.md", "new B\n");
    let uploaded = false;
    cloud.hook = once((request) => {
      if (request.device === "A" && request.kind === "create") uploaded = true;
      return uploaded && request.device === "A" && request.kind === kind && request.name === MANIFEST;
    }, () => B.sync().then(() => undefined));
    await A.sync();
    await settle(A, B);
    for (const text of ["EDIT-A", "EDIT-B", "x from A", "y from B", "new A", "new B"]) assert.match(readable(A), new RegExp(text));
    same(A, B);
  });
}

test("2. an older version that writes its stale index over ours does not undo our edit", async () => {
  const { cloud, A, B } = await pair({ "n.md": "base\n", "gone.md": "gone\n" });
  const stale = cloud.manifest();
  A.put("n.md", "EDIT-A\n");
  A.remove("gone.md");
  await A.sync();
  cloud.write(cloud.manifestFile(), JSON.stringify(stale));
  await settle(A, B);
  assert.equal(A.get("n.md"), "EDIT-A\n");
  assert.deepEqual(A.list(), ["n.md"]);
  same(A, B);
});

// 3 -------------------------------------------------------------------------
async function interrupted(sabotage) {
  const long = Array.from({ length: 40 }, (_, line) => `line ${line}`).join("\n");
  const run = await pair({ "a.md": "a\n", "b.md": `${long}\n`, "del.md": "del\n", "move.md": "move me\n" });
  const { A, B } = run;
  ui.conflict = () => "keep-both";
  B.put("b.md", `B TOP\n${long}\nB END\n`);
  B.put("from-b.md", "new from B\n");
  await B.sync();
  A.put("a.md", "EDIT-A\n");
  A.put("from-a.md", "new from A\n");
  A.remove("del.md");
  A.rename("move.md", "moved.md");
  const restore = sabotage(run);
  await A.sync().catch(() => undefined);
  restore();
  const during = [A.get("a.md"), A.get("from-a.md")];
  assert.deepEqual(during, ["EDIT-A\n", "new from A\n"], "own edits stay in place");
  await settle(B, A);
  same(A, B);
  assert.equal(B.get("a.md"), "EDIT-A\n");
  assert.equal(B.get("from-a.md"), "new from A\n");
  assert.equal(B.get("moved.md"), "move me\n");
  assert.equal(A.get("b.md"), `B TOP\n${long}\nB END\n`);
  assert.equal(A.get("from-b.md"), "new from B\n");
  assert.deepEqual(A.list(), ["a.md", "b.md", "from-a.md", "from-b.md", "moved.md"]);
}

for (const phase of ["hook", "after"]) {
  test(`3. the connection breaks at any request (${phase === "hook" ? "before" : "after"} Google handled it)`, async () => {
    for (let at = 1, reached = true; reached; at++) {
      reached = false;
      await interrupted(({ cloud }) => {
        let count = 0;
        cloud[phase] = (request) => {
          if (request.device === "A" && ++count >= at) {
            reached = true;
            throw new Error("net::ERR_NETWORK_CHANGED");
          }
        };
        return () => { cloud[phase] = undefined; };
      }).catch((error) => { error.message = `request ${at}: ${error.message}`; throw error; });
    }
  });
}

test("3. Obsidian closes while a note is being written, or before the state is saved", async () => {
  for (const [at, part] of [[1, 0], [1, 0.5], [1, 1], [2, 0], [2, 0.5], [2, 1]]) {
    await interrupted(({ A }) => {
      let count = 0;
      let dead = false;
      const { hook } = A;
      A.state.crash = (what, path, content) => {
        if (dead) throw new Error("closed");
        if (what !== "write" || path.startsWith(".") || ++count !== at) return;
        dead = true;
        if (part > 0) A.put(path, toText(toBytes(content).slice(0, Math.floor(toBytes(content).length * part))));
        else if (A.get(path) !== undefined) A.put(path, "");
        throw new Error("closed");
      };
      return () => { A.state.crash = hook; };
    }).catch((error) => { error.message = `write ${at}, ${part * 100}%: ${error.message}`; throw error; });
  }
  await interrupted(({ A }) => {
    A.state.crash = (what) => { if (what === "index") throw new Error("closed"); };
    return () => { A.state.crash = undefined; };
  });
});

test("3. an edit that failed to upload does not overwrite a newer cloud edit later", async () => {
  const { cloud, A, B } = await pair({ "n.md": "base\n" });
  ui.conflict = () => "keep-both";
  A.put("n.md", "EDIT-A\n");
  cloud.hook = (request) => { if (request.device === "A" && request.kind === "update") throw new Error("network changed"); };
  await A.sync().catch(() => undefined);
  cloud.hook = undefined;
  B.put("n.md", "EDIT-B\n");
  await B.sync();
  await settle(A, B);
  same(A, B);
  assert.match(readable(A), /EDIT-A/);
  assert.match(readable(A), /EDIT-B/);
});

test("3. a download that arrives damaged is never written into the note", async () => {
  const { cloud, A, B } = await pair({ "n.md": "base\n" });
  A.put("n.md", "a longer new version\n");
  await A.sync();
  cloud.hook = (request) => (request.kind === "download" && request.name === "n.md" ? { bytes: toBytes("a long") } : undefined);
  await B.sync().catch(() => undefined);
  cloud.hook = undefined;
  assert.ok(["base\n", "a longer new version\n"].includes(B.get("n.md")), B.get("n.md"));
  await settle(B, A);
  assert.equal(B.get("n.md"), "a longer new version\n");
  assert.equal(A.get("n.md"), "a longer new version\n");
});

test("3. a merged note cut off in the middle and then edited, moved or deleted comes back complete", async () => {
  for (const next of ["edit", "move", "delete", "nothing", "again"]) {
    const { A, B } = await pair({ "n.md": "a\nb\nc\n", "k.md": "k\n" });
    A.put("n.md", "from A\na\nb\nc\n");
    await A.sync();
    B.put("n.md", "a\nb\nc\nfrom B\n");
    const stop = () => {
      let dead = false;
      B.state.crash = (what, path, content) => {
        if (!dead && what === "write") B.put(path, toBytes(content).slice(0, 9));
        dead = true;
        throw new Error("closed");
      };
    };
    stop();
    await B.sync().catch(() => undefined);
    if (next === "again") { stop(); await B.sync().catch(() => undefined); }
    B.state.crash = undefined;
    if (next === "edit") B.put("n.md", `${B.get("n.md")}typed later\n`);
    if (next === "move") B.rename("n.md", "moved.md");
    if (next === "delete") B.remove("n.md");
    ui.conflict = () => "keep-both";
    await settle(B, A);
    same(A, B);
    for (const text of ["from A", "from B", ...(next === "edit" ? ["typed later"] : [])]) assert.match(readable(A), new RegExp(text), next);
  }
});

test("3. two devices send one note at the same moment and a third one moves it", async () => {
  const { cloud, A, B } = await pair({ "n.md": "base\n", "k.md": "k\n" });
  B.put("n.md", "from B\n");
  await B.sync();
  // Device A's upload arrived, but it was closed before saving the index.
  cloud.write([...cloud.files.values()].find((file) => file.id === cloud.manifest().files["n.md"].driveFileId), "from A\n");
  B.rename("n.md", "moved.md");
  await B.sync();
  await A.sync();
  assert.equal(A.get("moved.md"), "from B\n");
});

test("3. a note deleted here arrives again even if its file on Drive holds the version known from before", async () => {
  const { cloud, A, B } = await pair({ "n.md": "known\n", "k.md": "k\n" });
  A.remove("n.md");
  await A.sync();
  B.put("n.md", "written on B\n");
  ui.remoteDelete = () => "keep-local";
  await B.sync();
  // An upload of the known version was cut off before its index: the file's newest revision is not the indexed one.
  cloud.write(cloud.files.get(cloud.manifest().files["n.md"].driveFileId), "known\n");
  await A.sync();
  assert.equal(A.get("n.md"), "written on B\n");
});

// 4 -------------------------------------------------------------------------
test("4. a damaged, empty or missing cloud index stops the sync and explains why", async () => {
  const cases = {
    truncated: (text) => text.slice(0, text.length / 2),
    empty: () => "",
    "not json": () => "<html>502</html>",
    "wrong shape": () => '{"version":1,"files":[]}',
    "broken entry": () => '{"version":1,"files":{"n.md":{"path":"n.md","deleted":false}}}'
  };
  for (const [name, damage] of Object.entries(cases)) {
    const { cloud, A } = await pair({ "n.md": "n", "m.md": "m" });
    const damaged = damage(JSON.stringify(cloud.manifest()));
    cloud.write(cloud.manifestFile(), damaged);
    A.put("n.md", "edited");
    await refuses(() => A.sync(), /cloud index.*damaged/i);
    assert.deepEqual(A.list(), ["m.md", "n.md"], name);
    assert.equal(A.get("n.md"), "edited");
    assert.equal(toText(cloud.head(cloud.manifestFile()).bytes), damaged, "the damaged index is left for recovery");
    await refuses(() => A.download(), /cloud index.*damaged/i);
    assert.deepEqual(A.list(), ["m.md", "n.md"]);
  }
  const { cloud, A } = await pair({ "n.md": "n" });
  cloud.manifestFile().trashed = true;
  await refuses(() => A.sync(), /cloud index.*(missing|not found)/i);
  assert.deepEqual(A.list(), ["n.md"]);
});

// 5 -------------------------------------------------------------------------
test("5. deleted on one device, edited on the other: the edit survives unless the user says otherwise", async () => {
  const { cloud, A, B } = await pair({ "n.md": "base\n", "k.md": "k" });
  A.remove("n.md");
  await A.sync();
  B.put("n.md", "EDIT-B\n");
  await B.sync();
  assert.equal(B.get("n.md"), "EDIT-B\n");
  assert.deepEqual(ui.asked[0], ["remote-delete", "n.md"]);
  ui.remoteDelete = () => "delete-local";
  await settle(B, A);
  assert.equal(B.get("n.md"), undefined);
  assert.ok(backupsHold(cloud, B, "EDIT-B\n"));

  const other = await pair({ "n.md": "base\n", "k.md": "k" });
  other.B.put("n.md", "EDIT-B\n");
  await other.B.sync();
  other.A.remove("n.md");
  await settle(other.A, other.B);
  assert.equal(other.A.get("n.md"), "EDIT-B\n");
});

test("5. an emptied vault never empties the cloud without a question, however small", async () => {
  for (const count of [1, 2, 5, 30]) {
    const { cloud, A, B } = await pair(Object.fromEntries(Array.from({ length: count }, (_, i) => [`${i}.md`, `text ${i}`])));
    const names = B.list();
    for (const path of names) B.remove(path);
    await B.sync();
    assert.equal(ui.asked.length, 1, `${count} notes`);
    assert.deepEqual(cloud.live(), names);
    await settle(A, B);
    assert.deepEqual(A.list(), names);
    assert.deepEqual(B.list(), names, "\"Keep all files\" brings them back");
  }
});

test("5. an everyday deletion does not ask, and old tombstones do not hide a mass deletion", async () => {
  const { cloud, A, B } = await pair(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`${i}.md`, `text ${i}`])));
  for (let i = 0; i < 20; i++) { A.remove(`${i}.md`); if (i % 5 === 4) await A.sync(); }
  assert.equal(ui.asked.length, 0);
  assert.equal(cloud.live().length, 10);
  for (let i = 20; i < 26; i++) A.remove(`${i}.md`);
  ui.deletions = () => null;
  await A.sync();
  assert.equal(ui.asked.length, 1);
  assert.equal(cloud.live().length, 10);
  await B.sync();
});

test("5. a note that is on disk but missing from Obsidian's list is not deleted elsewhere", async () => {
  const { cloud, B } = await pair({ "a.md": "a", "b.md": "b", "c.md": "c", "d.md": "d" });
  const getFiles = B.vault.getFiles;
  B.vault.getFiles = () => getFiles().filter((file) => file.path !== "a.md");
  await B.sync();
  assert.deepEqual(cloud.live(), ["a.md", "b.md", "c.md", "d.md"]);
});

test("5. excluding a folder on one device deletes nothing anywhere", async () => {
  const { cloud, A, B } = await pair({ "n.md": "n", "Videos/a.mp4": "AAAA", "Videos/b.mp4": "BBBB" });
  B.state.ignored = "Videos/";
  await settle(B, A);
  assert.deepEqual(cloud.live(), ["Videos/a.mp4", "Videos/b.mp4", "n.md"]);
  same(A, B);
  B.state.ignored = "";
  await settle(B, A);
  assert.deepEqual(A.list(), ["Videos/a.mp4", "Videos/b.mp4", "n.md"]);
});

// 6 -------------------------------------------------------------------------
test("6. renaming notes and folders, also with identical and empty files inside", async () => {
  const { A, B } = await pair({ "Old/1.md": "", "Old/2.md": "", "Old/3.md": "same", "Old/4.md": "same", "Old/5.md": "five", "Old/6.md": "six", "Old/7.md": "seven", "n.md": "n" });
  for (const path of A.list().filter((item) => item.startsWith("Old/"))) A.rename(path, path.replace("Old/", "New/"));
  A.rename("n.md", "Нова назва.md");
  await settle(A, B);
  assert.equal(ui.asked.length, 0, "a renamed folder is not a mass deletion");
  same(A, B);
  assert.equal(B.get("New/5.md"), "five");
  assert.equal(B.list().length, 8);
});

test("6. a note moved to another folder and back later stays everywhere", async () => {
  const { A, B } = await pair({ "n.md": "text\n", "k.md": "k" });
  A.rename("n.md", "Other/n.md");
  await settle(A, B);
  A.rename("Other/n.md", "n.md");
  await settle(A, B);
  same(A, B);
  assert.equal(B.get("n.md"), "text\n");
});

test("6. renamed on one device while edited on the other keeps the edit", async () => {
  const { A, B } = await pair({ "n.md": "base\n", "k.md": "k" });
  ui.remoteDelete = () => "keep-local";
  A.rename("n.md", "renamed.md");
  B.put("n.md", "EDIT-B\n");
  await settle(A, B);
  same(A, B);
  assert.match(readable(A), /EDIT-B/);
  A.put("renamed.md", "second\n");
  B.put("n.md", "third\n");
  await settle(A, B);
  same(A, B);
  assert.equal(A.get("renamed.md"), "second\n", "both notes live on independently");
  assert.equal(A.get("n.md"), "third\n");
});

test("6. a case-only rename arrives on a device that ignores letter case", async () => {
  const { cloud, A, B } = await pair({ "Folder/note.md": "text", "k.md": "k" }, { caseInsensitive: true });
  A.rename("Folder/note.md", "Folder/Note.md");
  await settle(A, B);
  assert.deepEqual(B.list(), ["Folder/Note.md", "k.md"]);
  assert.deepEqual(cloud.live(), ["Folder/Note.md", "k.md"]);
  B.put("Folder/Note.md", "edited on B");
  B.rename("Folder/Note.md", "Folder/NOTE.md");
  await settle(B, A);
  assert.deepEqual(A.list(), ["Folder/NOTE.md", "k.md"]);
  assert.equal(A.get("Folder/NOTE.md"), "edited on B");
});

test("6. one note that cannot be renamed does not stop the others", async () => {
  const { cloud, A, B } = await pair({ "a.md": "a", "b.md": "b", "c.md": "c", "d.md": "d" });
  A.rename("a.md", "a2.md");
  A.put("b.md", "b2");
  cloud.hook = (request) => (request.kind === "patch" && request.name === "a.md" ? { status: 403, reason: "insufficientFilePermissions" } : undefined);
  await A.sync();
  cloud.hook = undefined;
  assert.equal(cloud.content("b.md"), "b2");
  await settle(A, B);
  same(A, B);
  assert.equal(B.get("a2.md"), "a");
});

// 7 -------------------------------------------------------------------------
test("7. Cyrillic, emoji, quotes, long and decomposed names arrive unchanged", async () => {
  const long = `${"довга-папка-".repeat(10)}/${"дуже довга назва ".repeat(11)}.md`;
  const names = ["1 Щоденник/VITA NOVA — ї є ґ.md", "🎉 party 👩‍👩‍👧.md", "it's \\\"q\\\" 100% #1 [x] & co.md".replace(/[\\"]/g, ""), "a/b/c/d/e/f/g.md", "no extension", "dots...many.v1.2.md", long];
  const { cloud, A, B } = await pair(Object.fromEntries(names.map((name) => [name, `text of ${name}`])));
  same(A, B);
  assert.equal(B.list().length, names.length);
  const plain = "Мій йогурт.md";
  cloud.setManifest((manifest) => {
    const { "no extension": entry } = manifest.files;
    manifest.files[plain.normalize("NFD")] = { ...entry, path: plain.normalize("NFD") };
  });
  await settle(A, B);
  assert.equal(A.get(plain), "text of no extension");
  assert.equal(cloud.live().filter((path) => path.normalize("NFC") === plain).length, 1, "no second copy with the other spelling");
  same(A, B);
});

test("7. two notes that differ only in letter case both survive a Windows device", async () => {
  const { cloud, A, B } = await pair({ "Note.md": "one", "note.md": "two", "k.md": "k" }, { caseInsensitive: true });
  await settle(B, A);
  assert.deepEqual(cloud.live(), ["Note.md", "k.md", "note.md"]);
  assert.deepEqual(A.list(), ["Note.md", "k.md", "note.md"]);
  assert.equal(B.state.failures.length, 1, "the user is told which note could not be stored");
});

test("7. names Windows cannot store are reported there and stay safe in the cloud", async () => {
  shim.Platform.isWin = true;
  try {
    const { cloud, A, B } = await pair({ "k.md": "k" });
    shim.Platform.isWin = false;
    A.put("What? 10:30.md", "question");
    A.put("Folder./x.md", "dot");
    A.put("con.md", "device name");
    await A.sync();
    shim.Platform.isWin = true;
    await B.sync();
    await B.sync();
    assert.deepEqual(B.list(), ["k.md"]);
    assert.deepEqual(B.failures().sort(), ["Folder./x.md", "What? 10:30.md", "con.md"]);
    assert.equal(cloud.live().length, 4);
  } finally {
    shim.Platform.isWin = false;
  }
});

test("7. a conflict copy gets a valid name whatever the device is called", async () => {
  const { A, B } = await pair({ "n.md": "base\n" }, { deviceName: "Mark: PC/2?" });
  ui.conflict = () => "keep-both";
  A.put("n.md", "A\n");
  B.put("n.md", "B\n");
  await settle(A, B);
  const copy = B.list().find((path) => path.includes("conflict"));
  assert.match(copy, /^n conflict [^\\/:*?"<>|]+\.md$/);
});

test("7. an index entry pointing outside the vault or into plugin code is never written", async () => {
  const { cloud, A, B } = await pair({ "n.md": "n" });
  const bad = ["../evil.js", "a/../../evil.js", "/abs.md", "C:/abs.md", "..\\evil.js", ".obsidian/plugins/x/main.js", ".OBSIDIAN/app.json", "a/.git/config", ""];
  cloud.setManifest((manifest) => {
    for (const path of bad) manifest.files[path] = { ...manifest.files["n.md"], path };
  });
  await A.sync();
  await B.sync();
  await B.download(["n.md"]);
  assert.deepEqual(B.state.hiddenWrites.filter((path) => !path.startsWith(".sync/")), []);
  assert.deepEqual(B.list(), ["n.md"]);
  assert.deepEqual(A.list(), ["n.md"]);
});

// 8 -------------------------------------------------------------------------
test("8. \"Upload\" by mistake on the second device does not touch the cloud copy", async () => {
  resetUi();
  const cloud = new Cloud().use();
  const A = device(cloud, "A", { "n.md": "precious", "m.md": "m" });
  const B = device(cloud, "B", { "Welcome.md": "hello" });
  await A.firstUpload();
  await refuses(() => B.firstUpload(), /already (holds|contains)/i);
  assert.deepEqual(cloud.live(), ["m.md", "n.md"]);
  await A.sync();
  assert.deepEqual(A.list(), ["m.md", "n.md"]);
  await B.download(["Welcome.md"]);
  await settle(A, B);
  assert.deepEqual(A.list(), ["Welcome.md", "m.md", "n.md"]);
  same(A, B);
});

test("8. notes written on a new device before its first regular sync survive", async () => {
  resetUi();
  const cloud = new Cloud().use();
  const A = device(cloud, "A", { "n.md": "one" });
  const B = device(cloud, "B");
  await A.firstUpload();
  cloud.setManifest((manifest) => { manifest.command = { id: "old-reset", type: "replace-local-from-cloud", createdAt: 1, createdByDeviceId: "x", createdByDeviceName: "Old PC" }; });
  await B.download();
  B.put("new.md", "my new note");
  B.put("n.md", "edited on B");
  await settle(B, A);
  assert.equal(B.get("new.md"), "my new note");
  assert.equal(A.get("n.md"), "edited on B");
  same(A, B);
});

test("8. \"Download\" keeps a copy of every different local version and stops if it cannot", async () => {
  resetUi();
  const cloud = new Cloud().use();
  const A = device(cloud, "A", { "n.md": "cloud", "same.md": "same" });
  const B = device(cloud, "B", { "n.md": "local version", "same.md": "same", "only-b.md": "only here" });
  await A.firstUpload();
  cloud.hook = (request) => (request.device === "B" && ["create", "update"].includes(request.kind) ? { status: 403, reason: "storageQuotaExceeded" } : undefined);
  await refuses(() => B.download(), /full/i);
  assert.equal(B.get("n.md"), "local version");
  assert.equal(B.get("only-b.md"), "only here");
  cloud.hook = undefined;
  await B.download();
  assert.deepEqual(B.list(), ["n.md", "same.md"]);
  assert.ok(backupsHold(cloud, B, "local version"));
  assert.ok(backupsHold(cloud, B, "only here"));
});

test("8. replacing the cloud: a failed backup or upload leaves the old copy in place", async () => {
  for (const failing of [(request) => request.kind === "create" && !request.name.endsWith(".md"), (request) => ["create", "update"].includes(request.kind) && request.name === "big.md"]) {
    const { cloud, A, B } = await pair({ "n.md": "base", "big.md": "big", "x.md": "x" });
    B.put("big.md", "BIGGER");
    B.remove("x.md");
    cloud.hook = (request) => (request.device === "B" && failing(request) ? { status: 403, reason: "insufficientFilePermissions" } : undefined);
    await refuses(() => B.replaceCloud(), /nothing was (changed|replaced)/i);
    cloud.hook = undefined;
    assert.deepEqual(cloud.live(), ["big.md", "n.md", "x.md"]);
    assert.equal(cloud.content("big.md"), "big");
    await A.sync();
    assert.deepEqual(A.list(), ["big.md", "n.md", "x.md"]);
  }
});

test("8. replacing the cloud on purpose keeps unsynced work of the other devices", async () => {
  const { cloud, A, B } = await pair({ "n.md": "base\n", "old.md": "old", "x.md": "x", "y.md": "y" });
  ui.deletions = (plan) => plan;
  B.remove("old.md");
  B.put("x.md", "x from B");
  A.put("unsynced.md", "never synced");
  A.put("n.md", "EDIT-A\n");
  await B.replaceCloud();
  await settle(A, B);
  assert.deepEqual(A.list(), ["n.md", "unsynced.md", "x.md", "y.md"]);
  assert.equal(A.get("n.md"), "EDIT-A\n");
  assert.equal(B.get("x.md"), "x from B");
  same(A, B);
  assert.ok(backupsHold(cloud, B, "old"));
});

test("8. forgetting the sync state neither duplicates nor asks about identical files", async () => {
  const { A, B } = await pair({ "n.md": "same", "p.png": "PNG", "m.md": "m" });
  B.state.index = {};
  B.state.records = undefined;
  const summary = await B.sync();
  assert.equal(ui.asked.length, 0);
  assert.equal(summary.uploads + summary.downloads, 0);
  same(A, B);
});

// 9 -------------------------------------------------------------------------
test("9. another vault in the same Drive folder is recognised and nothing is mixed", async () => {
  resetUi();
  const cloud = new Cloud().use();
  const work = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`work ${i}.md`, `w${i}`]));
  const home = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`home ${i}.md`, `h${i}`]));
  const A = device(cloud, "A", work, { vaultId: "vault-1" });
  const B = device(cloud, "B", home, { vaultId: "vault-2" });
  await A.firstUpload();
  await A.sync();
  await refuses(() => B.firstUpload(), /already (holds|contains)/i);
  assert.equal((await B.engine.previewFirstSync("cloud-to-local")).looksLikeAnotherVault, true);
  assert.equal((await A.engine.previewFirstSync("cloud-to-local")).looksLikeAnotherVault, false);
  assert.equal((await device(cloud, "C", { "Welcome.md": "hi" }).engine.previewFirstSync("cloud-to-local")).looksLikeAnotherVault, false);

  // An older version replaced the whole folder with the other vault.
  A.put("unsynced.md", "never synced");
  cloud.setManifest((manifest) => {
    const [entry] = Object.values(manifest.files);
    manifest.vaultId = "vault-2";
    manifest.files = Object.fromEntries(Object.entries(home).map(([path, text]) => [path, { ...entry, path, hash: hashOf(text) }]));
    manifest.command = { id: "reset", type: "replace-local-from-cloud", createdAt: 1, createdByDeviceId: "b", createdByDeviceName: "B" };
  });
  await refuses(() => A.sync(), /another vault/i);
  assert.equal(A.list().length, 9);
  assert.deepEqual(A.state.trashed, []);
});

test("9. a different Google account does not make the vault look deleted", async () => {
  const { A } = await pair({ "n.md": "n", "m.md": "m" });
  const other = new Cloud().use();
  await refuses(() => A.sync(), /cloud index.*(missing|not found)/i);
  assert.deepEqual(A.list(), ["m.md", "n.md"]);
  assert.equal([...other.files.values()].filter((file) => file.name.endsWith(".md")).length, 0, "nothing is uploaded to the wrong account");
  A.state.index = {};
  A.state.records = undefined;
  A.state.link = undefined;
  await A.sync();
  assert.deepEqual(other.live(), ["m.md", "n.md"]);
});

test("9. a shared folder with the same name is not used", async () => {
  resetUi();
  const cloud = new Cloud().use();
  cloud.add({ id: "shared", name: "ObsidianGoogleDriveSync", mimeType: "application/vnd.google-apps.folder", parents: ["elsewhere"], owner: "someone", createdTime: 1 });
  const A = device(cloud, "A", { "n.md": "secret" });
  await A.firstUpload();
  assert.notDeepEqual(cloud.manifestFile().parents, ["shared"]);
});

// 10 ------------------------------------------------------------------------
test("10. a clock that is years off changes neither merging nor what gets deleted", async () => {
  for (const offset of [-3 * 365 * 864e5, 3 * 365 * 864e5]) {
    const { A, B } = await pair({ "n.md": "a\n\nb\n\nc\n", "del.md": "d", "k.md": "k", "l.md": "l" });
    A.put("n.md", "a1\n\nb\n\nc\n");
    A.remove("del.md");
    await withClock(offset, () => A.sync());
    B.put("n.md", "a\n\nb\n\nc1\n");
    await B.sync();
    await withClock(offset, () => A.sync());
    await settle(B);
    assert.equal(A.get("n.md"), "a1\n\nb\n\nc1\n");
    same(A, B);
    assert.deepEqual(B.list(), ["k.md", "l.md", "n.md"]);
  }
});

test("10. a newer file from another app is imported, not trashed, although this device's clock is ahead", async () => {
  const { cloud, A } = await pair({ "n.md": "vault text", "k.md": "k" });
  A.put("n.md", "vault text 2");
  await withClock(36e5, () => A.sync());
  await new Promise((resolve) => setTimeout(resolve, 5));
  const external = cloud.add({ name: "n.md", mimeType: "text/markdown", parents: [cloud.filesFolder().id] }, "newer text from the diary app");
  A.state.imports = "on";
  await withClock(36e5, () => A.sync());
  await withClock(36e5, () => A.sync());
  assert.equal(A.get("n.md"), "newer text from the diary app");
  assert.equal(external.revisions.length, 1);
});

// 11 ------------------------------------------------------------------------
test("11. a full Drive is explained once, downloads go on and nothing is lost", async () => {
  const { cloud, A, B } = await pair({ "n.md": "n", "m.md": "m" });
  B.put("from-b.md", "b");
  await B.sync();
  for (let i = 0; i < 6; i++) A.put(`new ${i}.md`, `text ${i}`);
  cloud.requests = [];
  cloud.hook = (request) => (request.device === "A" && ["create", "update"].includes(request.kind) ? { status: 403, reason: "storageQuotaExceeded" } : undefined);
  await refuses(() => A.sync(), /Google Drive is full/i);
  assert.ok(cloud.requests.filter((request) => request.device === "A" && ["create", "update"].includes(request.kind)).length <= 3, "a full Drive is not hammered");
  assert.equal(A.get("from-b.md"), "b");
  cloud.hook = undefined;
  await settle(A, B);
  same(A, B);
  assert.equal(B.list().length, 9);
});

test("11. \"too many requests\" is retried; a revoked sign-in stops at once with a clear message", async () => {
  const { cloud, A, B } = await pair({ "n.md": "n", "m.md": "m" });
  A.put("n.md", "n2");
  let refused = 0;
  cloud.hook = (request) => {
    if (request.kind === "update" && refused < 3) return ++refused % 2 ? { status: 429, reason: "rateLimitExceeded" } : { status: 403, reason: "userRateLimitExceeded" };
  };
  assert.equal((await A.sync()).errors, 0);
  await B.sync();
  assert.equal(B.get("n.md"), "n2");
  for (const at of ["list", "update", "create"]) {
    A.put("n.md", `edit before ${at}`);
    A.put(`new ${at}.md`, "x");
    cloud.requests = [];
    cloud.hook = (request) => (request.kind === at ? { status: 401, reason: "authError" } : undefined);
    await refuses(() => A.sync(), /sign in/i);
    assert.ok(cloud.requests.filter((request) => request.kind === at).length <= 4);
    assert.equal(A.get("n.md"), `edit before ${at}`);
  }
  cloud.hook = undefined;
  await settle(A, B);
  same(A, B);
});

test("11. access refused for one file does not repeat five times nor stop the rest", async () => {
  const { cloud, A } = await pair({ "n.md": "n", "m.md": "m", "k.md": "k" });
  A.put("n.md", "n2");
  A.put("m.md", "m2");
  cloud.requests = [];
  cloud.hook = (request) => (request.kind === "update" && request.name === "n.md" ? { status: 403, reason: "insufficientFilePermissions" } : undefined);
  const summary = await A.sync();
  assert.equal(summary.errors, 1);
  assert.equal(cloud.requests.filter((request) => request.kind === "update" && request.name === "n.md").length, 1);
  assert.equal(cloud.content("m.md"), "m2");
});

// 12 ------------------------------------------------------------------------
const random = (size) => { const data = new Uint8Array(size); for (let at = 0; at < size; at += 65536) crypto.getRandomValues(data.subarray(at, Math.min(size, at + 65536))); return data; };

test("12. empty, large, binary and oddly encoded files arrive byte for byte", async () => {
  const files = {
    "empty.md": "", "empty.png": "",
    "windows-1251.txt": new Uint8Array([0xcf, 0xf0, 0xe8, 0xe2, 0xb3, 0xf2]),
    "bom.md": new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0x0d, 0x0a, 0x62]),
    "table.tsv": "a\tб\r\n1\t2\r\n", "utf16.csv": new Uint8Array([0xff, 0xfe, 0x61, 0x00]),
    "photo.jpg": random(300000), "doc.pdf": random(6e6), "board.canvas": '{"nodes":[],"edges":[]}',
    "big.zip": random(Number(process.env.DVS_BIG_MB ?? 20) * 1048576)
  };
  const { A, B } = await pair(files);
  await settle(A, B);
  for (const [path, content] of Object.entries(files)) {
    assert.equal(hashOf(B.raw(path)), hashOf(content), path);
    assert.equal(hashOf(A.raw(path)), hashOf(content), path);
  }
  B.put("windows-1251.txt", new Uint8Array([0xcf, 0xf0]));
  B.put("photo.jpg", "");
  await settle(B, A);
  assert.deepEqual([...A.raw("windows-1251.txt")], [0xcf, 0xf0]);
  assert.equal(A.raw("photo.jpg").length, 0);
});

test("12. a canvas or image changed on both devices is kept twice, never merged", async () => {
  const { A, B } = await pair({ "board.canvas": "{}", "p.png": "P" });
  ui.conflict = () => "keep-both";
  A.put("board.canvas", '{"a":1}');
  B.put("board.canvas", '{"b":1}');
  A.put("p.png", "PA");
  B.put("p.png", "PB");
  await settle(A, B);
  same(A, B);
  for (const text of ['{"a":1}', '{"b":1}', "PA", "PB"]) assert.ok(A.texts().includes(text), text);
});

// 13 ------------------------------------------------------------------------
test("13. another sync tool that brings the same change first causes no conflict", async () => {
  const { A, B } = await pair({ "n.md": "base\n", "p.png": "P", "del.md": "d", "k.md": "k" });
  A.put("n.md", "edited\n");
  A.put("p.png", "P2");
  A.put("new.md", "new");
  A.remove("del.md");
  await A.sync();
  B.put("n.md", "edited\n");
  B.put("p.png", "P2");
  B.put("new.md", "new");
  B.remove("del.md");
  const summary = await B.sync();
  assert.equal(ui.asked.length, 0);
  assert.equal(summary.uploads + summary.conflicts, 0);
  await settle(A, B);
  assert.deepEqual(A.list(), ["k.md", "n.md", "new.md", "p.png"]);
  same(A, B);
});

// 14 ------------------------------------------------------------------------
test("14. one file and a whole vault come back byte for byte, and the restored version wins", async () => {
  const files = { "n.md": "original\n", "win.txt": new Uint8Array([0xcf, 0xf0, 0xe8]), "p.png": random(5000), "Папка/ї.md": "у папці", "empty.md": "" };
  const { cloud, A, B } = await pair(files);
  await A.engine.createManualBackup("before");
  const backup = cloud.manifest().manualBackups[0];
  A.put("n.md", "changed later\n");
  A.put("win.txt", "x");
  A.put("later.md", "later");
  await settle(A, B);
  await A.engine.restoreFileFromBackup(backup.fileId, "n.md");
  assert.equal(A.get("n.md"), "original\n");
  assert.ok(backupsHold(cloud, A, "changed later\n"), "the replaced version is kept");
  await settle(A, B);
  assert.equal(B.get("n.md"), "original\n");

  for (const path of A.list()) if (path !== "later.md") A.remove(path);
  await A.engine.restoreFromBackup(backup.fileId);
  await settle(A, B);
  for (const [path, content] of Object.entries(files)) assert.equal(hashOf(B.raw(path)), hashOf(content), path);
  assert.equal(A.get("later.md"), "later");
  same(A, B);
});

test("14. a backup taken while another device syncs does not undo that sync", async () => {
  const { cloud, A, B } = await pair({ "n.md": "base\n", "d.md": "d" });
  cloud.hook = once((request) => request.device === "A" && request.kind === "create", async () => { B.put("n.md", "EDIT-B\n"); await B.sync(); });
  await A.engine.createManualBackup("x");
  assert.equal(cloud.manifest().files["n.md"].hash, hashOf("EDIT-B\n"));
  assert.equal(cloud.manifest().manualBackups.length, 1);
});

test("14. the user is told when the safety copy could not be saved", async () => {
  const { cloud, A, B } = await pair({ "n.md": "base\n", "k.md": "k" });
  A.put("n.md", "NEW\n");
  await A.sync();
  notices.length = 0;
  cloud.hook = (request) => (request.device === "B" && request.kind === "create" ? { status: 403, reason: "insufficientFilePermissions" } : undefined);
  await B.sync();
  assert.ok(notices.some((text) => /backup/i.test(text)), "a visible message");
});
