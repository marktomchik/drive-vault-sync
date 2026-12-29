// "Safe to share": whatever ends up in the sync log, a shared copy must not reveal people, notes or access.
import assert from "node:assert/strict";
import test from "node:test";
import { loadSource } from "./source.mjs";

const { redactReport } = await loadSource({ logPrivacy: ["redactReport"] });
const line = (message, details) => `2026-12-29T10:00:00.000Z [abc123] ${message} ${typeof details === "string" ? details : JSON.stringify(details)}`;
const PATHS = ["Лікар/Діагноз Олени.md", "Diary/2026-12-29.md", "Без розширення", "quote \"x\".md"];
const PRIVATE = /Лікар|Діагноз|Олен|Diary|Без розширення|quote|Mark|markt|Secret plan|example\.com|ya29|GOCSPX|1\/\/0|googleusercontent|Notes of/;

test("names, addresses, folders and access never appear in a shared report", () => {
  const text = [
    "Device name: Mark's laptop",
    "Account: someone@example.com",
    "Remote folder: Notes of Mark",
    `  [done] download — ${PATHS[0]} (Kept both versions — your copy is “Діагноз Олени conflict.md”)`,
    `Stage: transfer — Downloading ${PATHS[1]}`,
    `- ${PATHS[2]} [sync, 2×, last —]`,
    line("sync-engine-path-failed", { path: PATHS[0], error: `Local file not found: ${PATHS[0]}` }),
    line("sync-engine-path-failed", { path: "Gone/Secret plan.md", error: "Remote file not found: Gone/Secret plan.md" }),
    line("sync-engine-keep-both-write-copy", { path: PATHS[3], copyPath: "Secret plan 2.md" }),
    line("sync-engine-delete-conflict-detected", { path: PATHS[1], deletedBy: "Mark's laptop", deletedAt: 5 }),
    line("transfer-failed", { count: 1, files: [{ path: "Secret plan 3", error: "x" }] }),
    line("a-future-event", { title: "Secret plan 4", nested: { list: ["Secret plan 5"] } }),
    line("sync-error", { name: "Error", message: "ENOENT: no such file, open 'C:\\Users\\markt\\Notes of Mark\\Secret plan.md'", stack: "Error: x\n    at f (/Users/markt/a b/main.js:1:2)" }),
    line("sync-error", { message: "Path collision: Secret plan 6 is a file, not a folder." }),
    line("sync-error", { message: "Unable to create folder: Secret plan 7" }),
    line("sync-error", { message: "bad token ya29.a0AbCdEf-xyz and 1//0abcdefghij and GOCSPX-abcdefghijk of 123456-abcdefghij.apps.googleusercontent.com for someone@example.com" }),
    line("cut", `{"path":"Secret plan 8`),
    line("text", `Secret plan 9`)
  ].join("\n");
  const report = redactReport(text, { paths: PATHS, names: ["Mark's laptop", "Notes of Mark", "someone@example.com"] });
  for (const row of report.split("\n")) assert.doesNotMatch(row, PRIVATE);
});

test("what helps to find a problem stays: events, numbers, codes, and which lines are about the same file", () => {
  const text = [
    line("sync-engine-path-failed", { path: PATHS[0], error: "Google Drive answered with error 500 (download)." }),
    line("sync-engine-conflict-resolved", { path: PATHS[0], resolved: true }),
    line("sync-engine-conflict-auto-merge-skipped", { path: PATHS[1], reason: "missing-base-snapshot" }),
    line("sync-finished", { uploads: 3, downloads: 12 })
  ].join("\n");
  const rows = redactReport(text, { paths: PATHS, names: [] }).split("\n");
  const file = /\[file \d+\]\.md/;
  assert.match(rows[0], /2026-12-29T10:00:00.000Z \[abc123\] sync-engine-path-failed .*error 500 \(download\)/);
  assert.equal(rows[0].match(file)[0], rows[1].match(file)[0]);
  assert.notEqual(rows[0].match(file)[0], rows[2].match(file)[0]);
  assert.match(rows[2], /missing-base-snapshot/);
  assert.match(rows[3], /"uploads":3,"downloads":12/);
});
