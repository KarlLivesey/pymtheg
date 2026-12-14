// SPDX-License-Identifier: MIT
import { sep } from "node:path";
import type { Source } from "../language/project.js";
import { hashPartsOf } from "../shared/identity.js";
import { compareText } from "../shared/order.js";
import { packageVersion } from "../shared/package-version.js";

// The same files can be checked with a workspace root or as a standalone
// entry. Use their common directory in both cases, including for imports.
export function portableSourcePath(sources: readonly Source[]) {
  // loadProject sorts by native path. Every path between the two extremes
  // shares this directory prefix.
  const first = sources[0]?.file;
  const last = sources.at(-1)?.file;
  if (!first || !last) return;
  let start = 0;
  for (let i = 0; i < first.length && first[i] === last[i]; i++)
    if (first[i] === sep) start = i + 1;
  if (!start) return; // No common root across drives.
  return (file: string) => file.slice(start).replaceAll(sep, "/");
}

export function sourceDigest(sources: readonly Source[]) {
  const portable = portableSourcePath(sources);
  if (!portable) return;
  const files = sources
    .map((source) => ({ source, path: portable(source.file) }))
    .sort((a, b) => compareText(a.path, b.path));

  const parts = function* () {
    yield "pymtheg-source-v1";
    yield packageVersion;
    for (const { source, path } of files) {
      yield path;
      yield source.hash;
      yield String(source.imports.length);
      for (const target of source.imports) yield portable(target);
    }
  };
  return hashPartsOf(parts());
}
