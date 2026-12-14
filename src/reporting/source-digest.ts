// SPDX-License-Identifier: MIT
import { sep } from "node:path";
import type { Source } from "../language/project.js";
import { hashPartsOf } from "../shared/identity.js";
import { compareText } from "../shared/order.js";
import { packageVersion } from "../shared/package-version.js";

// The same files can be checked with a workspace root or as a standalone
// entry. Use their common directory in both cases, including for imports.
export function sourceDigest(sources: readonly Source[]) {
  const files = sources
    .map((source) => ({ source, path: source.file.replaceAll(sep, "/") }))
    .sort((a, b) => compareText(a.path, b.path));
  const first = files[0]?.path;
  const last = files.at(-1)?.path;
  if (!first || !last) return;
  // Every path between the two extremes shares this directory prefix.
  let start = 0;
  for (let i = 0; i < first.length && first[i] === last[i]; i++)
    if (first[i] === "/") start = i + 1;
  if (!start) return; // No common root across drives.

  function* parts() {
    yield "pymtheg-source-v1";
    yield packageVersion;
    for (const { source, path } of files) {
      yield path.slice(start);
      yield source.hash;
      yield String(source.imports.length);
      for (const target of source.imports)
        yield target.slice(start).replaceAll(sep, "/");
    }
  }
  return hashPartsOf(parts());
}
