// SPDX-License-Identifier: MIT
// Build step (after tsc): bundles the client of the native TypeScript
// compiler into dist/typescript-native/api.js, with its licence beside it.
// The compiler's own package is a development dependency only: installed for
// users it would put a second `tsc` command among those of their project. The
// program for a platform has no command. Users get it once package.json lists
// the programs in optionalDependencies, each of the same version as this
// client: the bundles, the licence inventory and the installer check follow.
import { build } from "esbuild";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";

const client = "node_modules/typescript-native";
const out = "dist/typescript-native";
const { version } = JSON.parse(readFileSync(`${client}/package.json`, "utf8"));
const { optionalDependencies = {} } = JSON.parse(readFileSync("package.json", "utf8"));
for (const [name, wanted] of Object.entries(optionalDependencies))
  if (wanted !== version) throw Error(`${name} is ${wanted}; its client is ${version}`);
mkdirSync(out, { recursive: true });
await build({
  stdin: {
    contents: `export { API } from "typescript-native/sync";
export { createFileSystem } from "typescript-native/fs";
export { SyntaxKind } from "typescript-native/ast";
export const version = ${JSON.stringify(version)};`,
    resolveDir: ".",
  },
  outfile: `${out}/api.js`,
  bundle: true,
  minify: true,
  platform: "node",
  format: "esm",
  target: "node24",
  logLevel: "warning",
});
for (const file of ["LICENSE", "NOTICE.txt"]) copyFileSync(`${client}/${file}`, `${out}/${file}`);
