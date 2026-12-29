// Fails when the version in manifest.json, package.json, package-lock.json and versions.json differs.
// BRAT and Obsidian trust manifest.json and versions.json, so a mismatch would ship the wrong update.
import { readFileSync } from "node:fs";
import path from "node:path";

const root = process.argv[2] ?? ".";
const read = (name) => JSON.parse(readFileSync(path.join(root, name), "utf8"));
const manifest = read("manifest.json");
const lock = read("package-lock.json");
const { version, minAppVersion } = manifest;
const problems = [];

if (!/^\d+\.\d+\.\d+$/.test(version)) problems.push(`manifest.json: "${version}" is not in the form x.y.z`);
const found = {
  "package.json": read("package.json").version,
  "package-lock.json": lock.version,
  "package-lock.json (root package)": lock.packages?.[""]?.version
};
for (const [name, other] of Object.entries(found)) {
  if (other !== version) problems.push(`${name}: ${other}, but manifest.json has ${version}`);
}
const listed = read("versions.json")[version];
if (listed !== minAppVersion) problems.push(`versions.json: "${version}" is ${listed ?? "missing"}, expected "${minAppVersion}"`);

if (problems.length > 0) {
  console.error(`Version mismatch:\n${problems.map((problem) => `  - ${problem}`).join("\n")}`);
  process.exit(1);
}
console.log(`Version ${version} (Obsidian ${minAppVersion}+) matches everywhere.`);
