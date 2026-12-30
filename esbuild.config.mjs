// `node esbuild.config.mjs production` builds main.js once; without "production" it is rebuilt after every change.
import { builtinModules } from "node:module";
import { build, context } from "esbuild";

const release = process.argv.includes("production");
/** What Obsidian itself provides; everything else goes into main.js. */
const provided = ["obsidian", "electron", ...builtinModules];

const options = {
  entryPoints: ["src/main.ts"],
  outfile: "main.js",
  bundle: true,
  format: "cjs",
  target: "es2018",
  external: provided,
  // Keeps Ukrainian letters as they are instead of six-character escapes.
  charset: "utf8",
  banner: { js: "/* Drive Vault Sync — https://github.com/marktomchik/drive-vault-sync */" },
  minify: release,
  sourcemap: release ? false : "inline",
  logLevel: "info"
};

if (release) await build(options);
else await (await context(options)).watch();
