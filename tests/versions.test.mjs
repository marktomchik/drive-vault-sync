// The release build must stop when the version files disagree.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

function check(overrides = {}) {
  const files = {
    "manifest.json": { version: "2.0.0", minAppVersion: "1.8.0" },
    "package.json": { version: "2.0.0" },
    "package-lock.json": { version: "2.0.0", packages: { "": { version: "2.0.0" } } },
    "versions.json": { "2.0.0": "1.8.0" },
    ...overrides
  };
  const directory = mkdtempSync(path.join(tmpdir(), "dvs-versions-"));
  try {
    for (const [name, content] of Object.entries(files)) writeFileSync(path.join(directory, name), JSON.stringify(content));
    return spawnSync(process.execPath, ["scripts/check-versions.mjs", directory], { encoding: "utf8" });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("matching versions pass", () => assert.equal(check().status, 0));

test("any mismatch fails and names the file", () => {
  for (const [name, content] of [
    ["package.json", { version: "1.9.0" }],
    ["package-lock.json", { version: "2.0.0", packages: { "": { version: "1.9.0" } } }],
    ["versions.json", { "1.9.0": "1.8.0" }],
    ["versions.json", { "2.0.0": "1.5.0" }]
  ]) {
    const result = check({ [name]: content });
    assert.equal(result.status, 1, name);
    assert.ok(result.stderr.includes(name), result.stderr);
  }
});
