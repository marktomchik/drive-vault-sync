// Every text exists in both languages, and switching the language changes words only, never behaviour.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { loadSource, shim } from "./source.mjs";

shim.language.current = "uk";
const { Cloud, device } = await import("./cloud.mjs");
const { t, explainError, ConnectionError, GoogleApiError, isNetworkError, googleApiError, redactReport } = await loadSource({
  strings: ["t"], errors: ["explainError"], googleRequest: ["ConnectionError", "GoogleApiError", "isNetworkError", "googleApiError"], logPrivacy: ["redactReport"]
});
const files = readdirSync("src").filter((name) => name !== "strings.ts").map((name) => [name, readFileSync(`src/${name}`, "utf8")]);
const table = readFileSync("src/strings.ts", "utf8").replace(/\r\n/g, "\n");
const entries = [...table.matchAll(/^ {2}(\w+): \[\n {4}("(?:[^"\\]|\\.)*"),\n {4}("(?:[^"\\]|\\.)*")\n {2}\]/gm)].map(([, key, en, uk]) => [key, JSON.parse(en), JSON.parse(uk)]);

test("both languages use the same values, with the right number of word forms", () => {
  assert.equal(entries.length, table.match(/^ {2}\w+: \[$/gm).length);
  const values = (text) => [...new Set([...text.matchAll(/\{(\w+)/g)].map((match) => match[1]))].sort();
  for (const [key, en, uk] of entries) {
    assert.ok(en.trim() && uk.trim(), key);
    assert.deepEqual(values(en), values(uk), key);
    for (const [, forms] of en.matchAll(/\{\w+\|([^}]*)\}/g)) assert.equal(forms.split("|").length, 2, key);
    for (const [, forms] of uk.matchAll(/\{\w+\|([^}]*)\}/g)) assert.equal(forms.split("|").length, 3, key);
  }
});

test("every text is used, and no text is left in the code outside the table", () => {
  const code = files.map(([, text]) => text).join("\n");
  assert.deepEqual(entries.map(([key]) => key).filter((key) => !code.includes(`"${key}"`)), []);
  const allowed = /^(Client ID|Client secret|obsidian:.*|.*googleusercontent\.com)$/;
  const direct = /(?:setName|setDesc|setButtonText|setTooltip|setPlaceholder|setText|new Notice|new Error|setTitle|text:|placeholder:|label:)\s*\(?\s*(["`])((?:(?!\1).)*[A-Za-z]{3}(?:(?!\1).)*)\1/g;
  const left = files.flatMap(([name, text]) => [...text.matchAll(direct)].map((match) => match[2])
    .filter((found) => !allowed.test(found) && /[A-Za-z]{3}/.test(found.replace(/\$\{[^}]*(\}|$)/g, ""))).map((found) => `${name}: ${found}`));
  assert.deepEqual(left, []);
});

test("Ukrainian numbers pick the right word", () => {
  const word = (count) => /файл\S*/.exec(t("movedLeftoverToTheGoogleDrive", { count }))[0].replace(".", "");
  assert.deepEqual([1, 2, 5, 11, 12, 21, 22, 25, 111, 112].map(word),
    ["файл", "файли", "файлів", "файлів", "файлів", "файл", "файли", "файлів", "файлів", "файлів"]);
});

test("a lost connection is recognised in any language and does not lose the change", async () => {
  assert.equal(isNetworkError(new ConnectionError(t("googleDriveRequestTimedOutAfter", { seconds: 60 }))), true);
  assert.equal(isNetworkError(new Error(t("theFileArrivedOnGoogleDrive"))), false);
  const cloud = new Cloud().use();
  const A = device(cloud, "A", { "a.md": "1" });
  await A.firstUpload();
  await A.sync();
  A.put("a.md", "2");
  const online = shim.network.request;
  shim.network.request = async () => { throw new Error("net::ERR_INTERNET_DISCONNECTED"); };
  const failed = await A.sync().then(() => undefined, (error) => error);
  assert.match(explainError(failed), /Немає зв'язку з Google Drive.*Синхронізувати зараз/);
  assert.equal(A.get("a.md"), "2");
  shim.network.request = online;
  await A.sync();
  assert.equal((await device(cloud, "B", {}).engine.previewFirstSync("cloud-to-local")).cloudFiles, 1);
  assert.match([...cloud.files.values()].flatMap((file) => file.revisions ?? []).map((item) => Buffer.from(item.bytes).toString()).join("\n"), /^2$/m);
});

test("errors from the system and from Google say what to do", () => {
  for (const raw of ["EBUSY: resource busy or locked", "ENOSPC: no space left on device", "ENAMETOOLONG: name too long", "ENOENT: no such file"]) {
    assert.doesNotMatch(explainError(new Error(raw)), /E[A-Z]{4,}/, raw);
  }
  assert.match(explainError(new TypeError("x is not a function")), /журнал синхронізації/);
  const disabled = googleApiError({ status: 403, json: { error: { errors: [{ reason: "accessNotConfigured" }], status: "PERMISSION_DENIED" } } }, "list files");
  assert.ok(disabled instanceof GoogleApiError);
  assert.match(explainError(disabled), /drive\.googleapis\.com.*Enable/);
});

test("a shared log hides names inside Ukrainian messages too", () => {
  const texts = [t("isNoLongerInTheCloud", { path: "Таємниця" }), t("theFolderCouldNotBeCreated", { current: "Таємниця" }), t("aFolderNamedIsNeededBut", { current: "Таємниця" }),
    t("isNoLongerOnThisDevice", { path: "Таємниця" }), t("thereAreTooManyCopiesOf", { path: "Таємниця" }), t("theEntryForIsBroken", { path: "Таємниця" }),
    t("theGoogleDriveFolderNowHolds", { remoteFolderName: "Таємниця" }), t("movedFrom", { path: "Таємниця" }), t("windowsCouldMistakeTheFolderFor", { value: "Таємниця" })];
  for (const text of texts) {
    assert.match(text, /Таємниця/);
    assert.doesNotMatch(redactReport(`2026-12-29T10:00:00.000Z [abc123] sync-error ${JSON.stringify({ message: text })}`, { paths: [], names: [] }), /Таємниця/, text);
  }
});
