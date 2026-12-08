// Patch set for drive-vault-sync 1.3.2 (release main.js) -> 1.3.4.
// Each entry: [label, find, replace]. Every `find` must match exactly once.
// 1.3.4 = 1.3.2 + the 1.3.3 fix "never overwrite a note while it is being typed in".
// (The 1.3.3 release was built from the outdated src/ and lost everything from 1.2.0 to 1.3.2.)
const LABEL = "You are editing this note \\u2014 cloud changes will be applied when you pause";
export default [
["helpers", "var mn = 1024 * 1024, bt = class {", `/* --- 1.3.4: never overwrite a note while it is being typed in --- */
var DVS_EDIT_QUIET_MS = 15e3, DVS_DEFERRED_RETRY_MS = DVS_EDIT_QUIET_MS + 3e3;
var DvsLocalEditInProgress = class extends Error {
  constructor(path, reason) {
    super("${LABEL}");
    this.name = "LocalEditInProgress", this.path = path, this.reason = reason, this.reported = false;
  }
};
function dvsNormalizeEol(t) {
  return t.replace(/\\r\\n/g, "\\n");
}
var mn = 1024 * 1024, bt = class {`],

["counters-sync", "n = { uploads: 0, downloads: 0, localDeletes: 0, remoteDeletes: 0, conflicts: 0, errors: 0 }, s = [], i = []",
 "n = { uploads: 0, downloads: 0, localDeletes: 0, remoteDeletes: 0, conflicts: 0, errors: 0, deferred: 0 }, s = [], i = []"],
["counters-replace-cloud", "let t = Date.now(), e = { uploads: 0, downloads: 0, localDeletes: 0, remoteDeletes: 0, conflicts: 0, errors: 0 };",
 "let t = Date.now(), e = { uploads: 0, downloads: 0, localDeletes: 0, remoteDeletes: 0, conflicts: 0, errors: 0, deferred: 0 };"],
["counters-replace-local", "let e = Date.now(), n = { uploads: 0, downloads: 0, localDeletes: 0, remoteDeletes: 0, conflicts: 0, errors: 0 };",
 "let e = Date.now(), n = { uploads: 0, downloads: 0, localDeletes: 0, remoteDeletes: 0, conflicts: 0, errors: 0, deferred: 0 };"],

// Planned downloads / deletions remember what the local note held when they were planned.
["plan-download-changed", "await this.captureLocalBackup(o, m, E), await this.downloadRemote(m, C, L, n, N);",
 "await this.captureLocalBackup(o, m, E), await this.downloadRemote(m, C, L, n, N, E.hash);"],
["plan-local-delete", "if (Cn.has(`local:${m}`)) {\n            i.push(m), await this.captureLocalBackup(o, m, E), await this.safeLocalDelete(m, L, n, N);",
 "if (Cn.has(`local:${m}`)) {\n            i.push(m), await this.captureLocalBackup(o, m, E), await this.safeLocalDelete(m, L, n, N, E.hash);"],
["plan-download-new", "if (!E && C && !C.deleted) {\n          s.push(m), await this.downloadRemote(m, C, L, n, N);",
 "if (!E && C && !C.deleted) {\n          s.push(m), await this.downloadRemote(m, C, L, n, N, null);"],

// A held-back note is not an error: its index entry is untouched, so the next sync compares and merges it again.
["path-deferred", "} catch (E) {\n        n.errors += 1;", `} catch (E) {
        if (E instanceof DvsLocalEditInProgress) {
          n.deferred += 1, E.reported || this.progress.note(m, "download", "skipped", E.message), await this.log("sync-engine-path-deferred-while-editing", { path: m, reason: E.reason });
          continue;
        }
        n.errors += 1;`],
["finished-log", "conflicts: n.conflicts, errors: n.errors }), li(n.conflicts)", "conflicts: n.conflicts, errors: n.errors, deferred: n.deferred }), li(n.conflicts)"],

// Uploads describe the bytes actually sent, not the (possibly older) scan result.
["offline-upload", "let s = await this.options.scanner.read(e.path, !n.isText);\n        this.progress.start(e.path, \"upload\", \"Queued while offline\");\n        try {\n          await this.options.provider.upload({ ...n, content: s });",
 "let s = await this.options.scanner.read(e.path, !n.isText), dvsSent = await this.dvsDescribeSent(n, s);\n        this.progress.start(e.path, \"upload\", \"Queued while offline\");\n        try {\n          await this.options.provider.upload({ ...dvsSent.forCloud, content: s });"],
["upload-local", "let c = await this.options.scanner.read(t, !e.isText), l = { ...e, content: c };\n    this.progress.start(t, \"upload\");",
 "let c = await this.options.scanner.read(t, !e.isText), dvsSent = await this.dvsDescribeSent(e, c), l = { ...dvsSent.forCloud, content: c };\n    dvsSent.changedSinceScan && await this.log(\"sync-engine-upload-newer-than-scan\", { path: t });\n    this.progress.start(t, \"upload\");"],
["upload-local-record", "i[t] = await this.indexEntry(t, e.hash, u == null ? void 0 : u.driveFileId, u == null ? void 0 : u.revision, c, e.isText), a && W(a.records, t, e, u, this.options.getDeviceId(), false), o && (o.uploads += 1);",
 "i[t] = await this.indexEntry(t, dvsSent.forRecord.hash, u == null ? void 0 : u.driveFileId, u == null ? void 0 : u.revision, c, e.isText), a && W(a.records, t, dvsSent.forRecord, u, this.options.getDeviceId(), false), o && (o.uploads += 1);"],

// Downloads: checked after the (slow) download, right before writing.
["download-remote", `  async downloadRemote(t, e, n, s, i) {
    var a, c;
    this.progress.start(t, "download");
    let o;
    try {
      o = await this.options.provider.download(t), await this.writeLocal(t, o.content);
    } catch (l) {
      throw this.progress.finish(t, "error", l instanceof Error ? l.message : String(l)), l;
    }`, `  async downloadRemote(t, e, n, s, i, dvsExpected) {
    var a, c;
    this.progress.start(t, "download");
    let o;
    try {
      o = await this.options.provider.download(t), dvsExpected !== void 0 && await this.dvsAssertSafe(t, dvsExpected), await this.writeLocal(t, o.content);
    } catch (l) {
      if (l instanceof DvsLocalEditInProgress) throw l.reported = true, this.progress.finish(t, "skipped", l.message), l;
      throw this.progress.finish(t, "error", l instanceof Error ? l.message : String(l)), l;
    }`],

// Conflicts: every outcome except "prefer-local" rewrites the note, so never start one (or open a window) while typing.
["conflict-guard", "await this.log(\"sync-engine-conflict-resolve-start\", { path: t, manual: u });\n    let d = await this.options.provider.download(t);",
 "await this.log(\"sync-engine-conflict-resolve-start\", { path: t, manual: u }), this.options.getConflictPolicy() !== \"prefer-local\" && await this.dvsAssertSafe(t, e.hash);\n    let d = await this.options.provider.download(t);"],
["conflict-prefer-remote", "if (g === \"prefer-remote\") return c && await this.captureLocalBackup(c, t, e), await this.downloadRemote(t, n, o, a, l), true;",
 "if (g === \"prefer-remote\") return c && await this.captureLocalBackup(c, t, e), await this.downloadRemote(t, n, o, a, l, e.hash), true;"],
["conflict-keep-remote", "T === \"keep-remote\" ? (await this.downloadRemote(t, n, o, a, l), true)",
 "T === \"keep-remote\" ? (await this.downloadRemote(t, n, o, a, l, await ee(I)), true)"],
// A merge is written only when it adds something, and only over exactly the text that was merged.
["auto-merge-write", "c && await this.captureLocalBackup(c, t, e), await this.writeLocal(t, p), this.progress.note(t, \"merge\", \"done\", \"Edits from both devices were combined\");",
 "p !== d && (await this.dvsAssertSafe(t, await ee(d)), c && await this.captureLocalBackup(c, t, e), await this.writeLocal(t, p)), this.progress.note(t, \"merge\", \"done\", \"Edits from both devices were combined\");"],
["keep-both", `    let u = await this.options.scanner.read(t, !e.isText), d = Mt(t, this.options.getDeviceName());
    await this.log("sync-engine-keep-both-write-copy", { path: t, copyPath: d }), this.progress.note(t, "conflict", "done", \`Kept both versions \\u2014 your copy is \\u201C\${d.split("/").pop()}\\u201D\`), await this.writeLocal(d, u);
    let h = { path: d, hash: await ee(u), size: J(u), extension: Z(d), mtime: Date.now(), isText: e.isText };
    await this.uploadLocal(d, h, i, o, a, c, l), await this.writeLocal(t, s.content), a[t] =`,
 `    let u = await this.options.scanner.read(t, !e.isText), d = Mt(t, this.options.getDeviceName()), dvsHash = await ee(u);
    await this.dvsAssertSafe(t, dvsHash), await this.log("sync-engine-keep-both-write-copy", { path: t, copyPath: d }), await this.writeLocal(d, u);
    await this.dvsAssertSafe(t, dvsHash), await this.writeLocal(t, s.content), this.progress.note(t, "conflict", "done", \`Kept both versions \\u2014 your copy is \\u201C\${d.split("/").pop()}\\u201D\`);
    let h = { path: d, hash: dvsHash, size: J(u), extension: Z(d), mtime: Date.now(), isText: e.isText };
    await this.uploadLocal(d, h, i, o, a, c, l), a[t] =`],
["safe-local-delete", "  async safeLocalDelete(t, e, n, s) {\n    var o;\n    let i = this.options.app.vault.getAbstractFileByPath(t);\n",
 "  async safeLocalDelete(t, e, n, s, dvsExpected) {\n    var o;\n    let i = this.options.app.vault.getAbstractFileByPath(t);\n    i instanceof q.TFile && dvsExpected !== void 0 && await this.dvsAssertSafe(t, dvsExpected);\n"],

["engine-methods", "  async indexEntry(t, e, n, s, i, o) {", `  /**
   * Throws DvsLocalEditInProgress unless the note can be replaced without losing anything: it must still
   * hold exactly \`expected\` (null: must still not exist) and must not be open in an editor with unsaved
   * text or saved moments ago (the user is typing).
   */
  async dvsAssertSafe(t, expected) {
    let f = this.options.app.vault.getAbstractFileByPath(t);
    if (!(f instanceof q.TFile)) {
      if (expected === null) return;
      throw new DvsLocalEditInProgress(t, "missing");
    }
    if (expected === null) throw new DvsLocalEditInProgress(t, "created");
    let views = this.dvsOpenEditors(t);
    if (views.length > 0 && Date.now() - f.stat.mtime < DVS_EDIT_QUIET_MS) throw new DvsLocalEditInProgress(t, "typing");
    let cur = await this.options.scanner.read(t);
    if (typeof cur == "string") {
      let disk = dvsNormalizeEol(cur);
      if (views.some((v) => dvsNormalizeEol(v.getViewData()) !== disk)) throw new DvsLocalEditInProgress(t, "unsaved");
    }
    if (await ee(cur) !== expected) throw new DvsLocalEditInProgress(t, "changed");
  }
  dvsOpenEditors(t) {
    let ws = this.options.app.workspace, out = [];
    if (!q.MarkdownView || !ws || typeof ws.getLeavesOfType != "function") return out;
    for (let leaf of ws.getLeavesOfType("markdown")) leaf.view instanceof q.MarkdownView && leaf.view.file && leaf.view.file.path === t && out.push(leaf.view);
    return out;
  }
  /** Hash/size of what is actually uploaded; differs from the scan when the note changed in between. */
  async dvsDescribeSent(meta, content) {
    let hash = await ee(content);
    if (hash === meta.hash) return { forCloud: meta, forRecord: meta, changedSinceScan: false };
    let size = J(content);
    return { forCloud: { ...meta, hash, size, mtime: Date.now() }, forRecord: { ...meta, hash, size, mtime: 0 }, changedSinceScan: true };
  }
  async indexEntry(t, e, n, s, i, o) {`],
["summary", "conflicts: e.conflicts, errors: e.errors, command: n };", "conflicts: e.conflicts, errors: e.errors, deferred: e.deferred || 0, command: n };"],

// Plugin: retry the held-back notes once typing has paused.
["plugin-schedule-retry", "o ? await this.recordSyncSuccess(o) : await this.setSyncStatus({ ...this.pluginData.syncStatus, state: \"idle\" }), await this.appendSyncLog(\"sync-finished\", o);",
 "o ? await this.recordSyncSuccess(o) : await this.setSyncStatus({ ...this.pluginData.syncStatus, state: \"idle\" }), await this.appendSyncLog(\"sync-finished\", o), o && o.deferred && this.dvsScheduleDeferredRetry(o.deferred);"],
["plugin-retry-method", "  async safeStartupSync() {", `  dvsScheduleDeferredRetry(count) {
    this.dvsDeferredRetryTimer !== void 0 && window.clearTimeout(this.dvsDeferredRetryTimer), void this.appendSyncLog("deferred-retry-scheduled", { count, delayMs: DVS_DEFERRED_RETRY_MS }), this.dvsDeferredRetryTimer = window.setTimeout(() => {
      this.dvsDeferredRetryTimer = void 0, this.isBusy() || void this.syncNow();
    }, DVS_DEFERRED_RETRY_MS);
  }
  async safeStartupSync() {`],
["plugin-unload", "this.debounceTimer !== void 0 && window.clearTimeout(this.debounceTimer), this.logFlushTimer",
 "this.debounceTimer !== void 0 && window.clearTimeout(this.debounceTimer), this.dvsDeferredRetryTimer !== void 0 && window.clearTimeout(this.dvsDeferredRetryTimer), this.logFlushTimer"]
];
