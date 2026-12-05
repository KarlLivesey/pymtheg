// SPDX-License-Identifier: MIT
// A language module's effective version: its readable manual version plus a
// short hash of the sources that decide its results (its own tree, the shared
// graph core and its grammar), written at build time by
// scripts/module-hashes.mjs. Stored files and kept inputs are keyed by this
// version, so any change there re-analyses the module and an unchanged build
// keeps its stored graph. Bumping the manual version is not required.
import { readFileSync } from "node:fs";

let hashes: Record<string, unknown> | undefined;

export function moduleVersion(id: string, manual: string): string {
  hashes ??= JSON.parse(
    readFileSync(new URL("./source-hashes.json", import.meta.url), "utf8"),
  ) as Record<string, unknown>;
  const hash = hashes[id];
  if (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash))
    throw Error(
      `No source hash for language module ${id}; run npm run build:core`,
    );
  return `${manual}+${hash.slice(0, 12)}`;
}
