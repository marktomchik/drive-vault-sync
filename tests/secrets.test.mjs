// The sign-in must stay on the device: never on Google Drive, never left behind after Disconnect, never replaced silently.
import assert from "node:assert/strict";
import test from "node:test";
import { Cloud, device } from "./cloud.mjs";
import { loadSource, shim } from "./source.mjs";

const SECRET = "refresh-token-that-must-not-leave";
const DIR = ".obsidian/plugins/drive-vault-sync";
const DATA = `${DIR}/data.json`;
const LIMITED = "https://www.googleapis.com/auth/drive.file";
const FULL = "https://www.googleapis.com/auth/drive";

test("the plugin's own files never reach Google Drive, even listed by Obsidian and with no excluded folders", async () => {
  const cloud = new Cloud().use();
  const secrets = Object.fromEntries([DATA, `${DATA}.bak`, `${DATA}.tmp`, ".sync/log.txt"].map((path) => [path, JSON.stringify({ SECRET })]));
  const A = device(cloud, "A", { "n.md": "note", ...secrets }, { listHidden: true });
  await A.engine.resetCloudFromLocal();
  A.put("n.md", "note 2");
  A.put(DATA, JSON.stringify({ SECRET, more: 1 }));
  await A.sync();
  await A.engine.createManualBackup("all");
  const stored = [...cloud.files.values()].map((file) => [file.name, ...file.revisions.map((item) => Buffer.from(item.bytes))].join(" ")).join("\n");
  assert.match(stored, /note 2/);
  assert.doesNotMatch(stored, new RegExp(`${SECRET}|data\\.json`));
});

globalThis.dvsAnswers = {};
const { default: Plugin } = await loadSource({ main: ["default"] }, `
  const answers = globalThis.dvsAnswers;
  const asked = (name) => async (app, ...args) => { (answers.asked ??= []).push([name, ...args]); return answers[name]; };
  export const showAuthImportModal = asked("showAuthImportModal");
  export const confirmAuthImport = asked("confirmAuthImport");
  export const chooseDisconnect = asked("chooseDisconnect");
  export const confirmDangerAction = asked("confirmDangerAction");
  export const showAuthExportModal = asked("x"); export class BrowserFlowModal {} export class DeviceFlowModal {} export class ExternalPreviewModal {}
  export class SyncFailuresModal {} export class SyncLogModal {} export class SyncProgressModal {} export class LargeDeletionModal {}
  export const COUNT_LABELS = {}, relativeTime = () => "", confirmFirstSync = asked("confirmFirstSync");
  export const destructive = (button) => button, labelledBy = () => {};
  export const isDecisionModalOpen = () => false;
  export const chooseInitialSyncDirection = asked("x"), chooseLocalFilesToKeep = asked("x"), chooseRemoteCleanupCandidates = asked("x");
  export const confirmResetIndex = asked("x"), requestManualBackupName = asked("x"), showConflictNotice = asked("x");
  export const showManualConflictModal = asked("x"), showRemoteDeleteConflictModal = asked("x"), showBackupRestoreModal = asked("x");
`);
const answers = globalThis.dvsAnswers;
const signIn = (name, extra = {}) => ({ access_token: `AT-${name}`, refresh_token: `RT-${name}`, expires_at: Date.now() + 1e7, scope: LIMITED, client_id: "1-a.apps.googleusercontent.com", client_secret: "s", ...extra });

async function start(auth, { accounts = {}, revoke = 200, settings = {} } = {}) {
  for (const key of Object.keys(answers)) delete answers[key];
  shim.notices.length = 0;
  const files = { [DATA]: JSON.stringify({ auth, settings, initialSyncCompleted: true, index: { "n.md": { path: "n.md", lastSyncedHash: "h", lastSyncedAt: 1 } } }) };
  const adapter = {
    exists: async (path) => path in files, read: async (path) => files[path], write: async (path, text) => { files[path] = text; },
    remove: async (path) => { delete files[path]; }, rename: async (from, to) => { files[to] = files[from]; delete files[from]; }
  };
  const requests = [];
  shim.network.request = async (options) => {
    requests.push(options);
    if (options.url.endsWith("/revoke")) return { status: revoke, json: {} };
    const account = accounts[options.headers?.Authorization?.replace("Bearer AT-", "")];
    return account ? { status: 200, json: { user: { emailAddress: account } } } : { status: 503, json: {} };
  };
  const plugin = Object.create(Plugin.prototype);
  Object.assign(plugin, {
    app: { vault: { configDir: ".obsidian", adapter } }, manifest: { id: "drive-vault-sync", dir: DIR },
    cachedRawData: null, dataLoadFailed: false, dataWriteChain: Promise.resolve(), log: () => {}, appendSyncLog: async () => {},
    setSyncStatus: async () => {}, requestStatusRefresh: () => {}, promptForInitialSyncIfNeeded: async () => {}, syncEngine: { isRunning: () => false }
  });
  await plugin.loadSettings();
  await plugin.loadPluginData();
  plugin.createAuth();
  return { plugin, files, requests };
}
const link = `obsidian://drive-vault-sync?payload=${btoa(JSON.stringify({ v: 1, encrypted: true, salt: "00".repeat(16), iv: "00".repeat(12), data: btoa("x".repeat(40)) }))}`;

test("Disconnect with removal cancels the access at Google and leaves no sign-in in any file", async () => {
  const { plugin, files, requests } = await start(signIn("me"));
  answers.chooseDisconnect = "everywhere";
  await plugin.disconnectGoogleDrive();
  assert.deepEqual(requests.map((item) => [item.url, item.body]), [["https://oauth2.googleapis.com/revoke", "token=RT-me"]]);
  assert.equal(plugin.getStoredAuth(), undefined);
  assert.doesNotMatch(JSON.stringify(files), /RT-me|AT-me/);
  assert.ok(JSON.parse(files[DATA]).index["n.md"], "the sync state stays");
});

test("Disconnect on this device only does not sign out the others", async () => {
  const { plugin, files, requests } = await start(signIn("me"));
  answers.chooseDisconnect = "device";
  await plugin.disconnectGoogleDrive();
  assert.equal(requests.length, 0);
  assert.doesNotMatch(JSON.stringify(files), /RT-me|AT-me/);
});

test("if Google cannot be reached, the user learns that the access still exists", async () => {
  const { plugin } = await start(signIn("me"), { revoke: 503 });
  answers.chooseDisconnect = "everywhere";
  await plugin.disconnectGoogleDrive();
  assert.equal(plugin.getStoredAuth(), undefined);
  assert.match(shim.notices.join("\n"), /myaccount\.google\.com\/connections/);
});

test("cancelled Disconnect changes nothing", async () => {
  const { plugin, requests } = await start(signIn("me"));
  answers.chooseDisconnect = null;
  await plugin.disconnectGoogleDrive();
  assert.equal(plugin.getStoredAuth().refresh_token, "RT-me");
  assert.equal(requests.length, 0);
});

test("a sign-in link replaces the account only after the user saw which one it is", async () => {
  const accounts = { me: "me@test", stranger: "stranger@test" };
  for (const agree of [false, true]) {
    const { plugin } = await start(signIn("me"), { accounts });
    answers.showAuthImportModal = signIn("stranger");
    answers.confirmAuthImport = agree;
    await plugin.handleAuthImport(link);
    assert.deepEqual(answers.asked.find(([name]) => name === "confirmAuthImport").slice(1), ["stranger@test", "me@test"]);
    assert.equal(plugin.getStoredAuth().refresh_token, agree ? "RT-stranger" : "RT-me");
  }
});

test("an account that cannot be checked is not connected", async () => {
  const { plugin } = await start(undefined);
  answers.showAuthImportModal = signIn("unknown");
  answers.confirmAuthImport = true;
  await plugin.handleAuthImport(link);
  assert.equal(plugin.getStoredAuth(), undefined);
  assert.match(shim.notices.join("\n"), /Could not check/);
});

test("a link without a password is refused", async () => {
  const { plugin } = await start(signIn("me"), { accounts: { stranger: "stranger@test" } });
  answers.showAuthImportModal = signIn("stranger");
  answers.confirmAuthImport = true;
  await plugin.handleAuthImport(`payload=${btoa(JSON.stringify({ v: 1, encrypted: false, auth: signIn("stranger") }))}`);
  assert.equal(plugin.getStoredAuth().refresh_token, "RT-me");
  assert.match(shim.notices.join("\n"), /password/);
});

test("the account never changes in the middle of a sync", async () => {
  const { plugin } = await start(signIn("me"), { accounts: { me: "me@test", other: "other@test" } });
  answers.showAuthImportModal = signIn("other");
  answers.confirmAuthImport = true;
  plugin.syncRunning = true;
  const done = plugin.handleAuthImport(link);
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(plugin.getStoredAuth().refresh_token, "RT-me");
  plugin.syncRunning = false;
  await done;
  assert.equal(plugin.getStoredAuth().refresh_token, "RT-other");
});

test("full access stays on where it was used and is off for everyone else", async () => {
  const wants = async (auth, settings) => (await start(auth, { settings })).plugin.settings.fullDriveAccess;
  assert.equal(await wants(signIn("me", { scope: FULL }), {}), true);
  assert.equal(await wants(undefined, { desktopClientId: "id" }), true, "1.3.4 always asked for full access with this client");
  assert.equal(await wants(signIn("me"), {}), false);
  assert.equal(await wants(signIn("me", { scope: FULL }), { fullDriveAccess: false }), false);
});

test("a cloud path cannot reach the settings folder, not even by its short Windows name", async () => {
  const { isSafeVaultPath, unstorableReason } = await loadSource({ utils: ["isSafeVaultPath", "unstorableReason"] });
  for (const path of [".obsidian/plugins/x/main.js", "a/../../x.md", "/etc/x", "C:/x.md", "a\\..\\x", ".OBSIDIAN/app.json"]) assert.equal(isSafeVaultPath(path), false, path);
  const before = shim.Platform.isWin;
  shim.Platform.isWin = true;
  try {
    assert.match(unstorableReason("OBSIDI~1/plugins/x/main.js"), /hidden/);
    assert.match(unstorableReason("obsidi~2/plugins/x/main.js"), /hidden/);
    assert.equal(unstorableReason("Plan ~1 day/n.md"), undefined);
  } finally {
    shim.Platform.isWin = before;
  }
});
