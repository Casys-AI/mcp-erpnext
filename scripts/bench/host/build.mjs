// Bundles the host page for the browser with the esbuild the UI already depends
// on. Usage: node build.mjs <entry.js> <out.js> (run by the bench, once per start).
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [entry, out] = process.argv.slice(2);
const ui = resolve(dirname(fileURLToPath(import.meta.url)), "../../../src/ui");
const esbuild = createRequire(`${ui}/package.json`)("esbuild");
await esbuild.build({
  entryPoints: [entry],
  outfile: out,
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  nodePaths: [`${ui}/node_modules`],
  logLevel: "error",
});
