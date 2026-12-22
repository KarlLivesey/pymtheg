// SPDX-License-Identifier: MIT
// One actionable example from the selected node's outgoing links.
import { linkEnd } from "../graph/store-link-ends.js";
import type { SqliteGraphStore } from "../graph/store.js";
import { STRUCTURE } from "./code-graph.js";
import type { FanCount, NodeRef } from "./code-graph-detail.js";

interface LinkExample {
  name: string;
  line: number;
  /** Only a file selection can jump to the declaration containing this use. */
  sourceId?: string;
}
export interface LinkHints {
  /** First unresolved use with the missing-global-types reason in this selection. */
  missingGlobalTypes?: LinkExample;
  tsImport?: LinkExample & {
    reason: "missing-module" | "unresolved-alias";
  };
  goImport?: LinkExample & {
    reason: "qualifier-package-unproven" | "dependency-not-downloaded";
  };
  /** Cargo identified the crate, but its source was missing for this item. */
  rustDependency?: LinkExample & { crate: string };
}

function missingCrateSource(store: SqliteGraphStore, node: NodeRef) {
  // The import may be renamed. Use the recorded Cargo target for the crate
  // name and skip the synthetic file owner when offering a declaration jump.
  return store.db
    .prepare(
      `SELECT CASE WHEN json_extract(l.body,'$.sourceKey')<>'file' THEN l.source END AS source,
              json_extract(l.body,'$.targetName') AS name,
              json_extract(l.body,'$.range.start') AS start, t.unit AS crate
       FROM graph_links l JOIN graph_library_targets t ON t.link=l.id
       WHERE ${node.type === "symbol" ? linkEnd("l.source", "?") : "l.file=?"}
       AND +l.resolution='library' AND l.kind<>'${STRUCTURE}'
       AND json_extract(l.body,'$.data.uncertainty')='dependency-not-downloaded'
       AND t.role='target' AND t.ecosystem='cargo' AND t.symbol IS NULL
       ORDER BY start,l.id LIMIT 1`,
    )
    .get(...(node.type === "symbol" ? [node.id, node.id] : [node.path]));
}

function unresolvedExample(
  store: SqliteGraphStore,
  node: NodeRef,
  module: "go" | "typescript",
) {
  // Go records why an import is uncertain on the open set of targets.
  const go = module === "go";
  const reason = go ? "$.data.open.reason" : "$.data.reason";
  // Only the module link has the specifier. Its imported bindings can
  // carry the same reason with an unrelated target name such as "default".
  const match = go
    ? "hint IN ('qualifier-package-unproven','dependency-not-downloaded')"
    : `(hint='missing-global-types' OR
        (kind='imports' AND hint IN ('missing-module','unresolved-alias')
         AND typeof(specifier)='text'))`;
  // Keep the lookup on the source or file index, not all unresolved links.
  return store.db
    .prepare(
      `SELECT source,json_extract(body,'$.sourceKey') AS owner,
              json_extract(body,'$.data.specifier') AS specifier,
              json_extract(body,'$.targetName') AS name,
              json_extract(body,'$.range.start') AS start,
              json_extract(body,'${reason}') AS hint
       FROM graph_links WHERE ${node.type === "symbol" ? linkEnd("source", "?") : "file=?"}
       AND +resolution='unresolved' AND kind<>'${STRUCTURE}'
       AND ${match}
       ORDER BY ${go ? "" : "(hint='missing-global-types') DESC,"}start,id LIMIT 1`,
    )
    .get(...(node.type === "symbol" ? [node.id, node.id] : [node.path]));
}

export function linkHints(
  store: SqliteGraphStore,
  node: NodeRef,
  module: string | null,
  fan: FanCount[],
  lineAt: (offset: number) => number,
): LinkHints {
  const wanted = module === "rust" ? "library" : "unresolved";
  if (!fan.some((f) => f.direction === "out" && f.class === wanted)) return {};
  let row;
  if (module === "rust") row = missingCrateSource(store, node);
  else if (module === "go" || module === "typescript")
    row = unresolvedExample(store, node, module);
  if (!row) return {};
  const { hint } = row;
  const tsImport = hint === "missing-module" || hint === "unresolved-alias";
  const example = {
    name: (tsImport ? row.specifier : row.name) as string,
    line: lineAt(Number(row.start)),
    ...(node.type === "file" &&
      (!tsImport || row.owner !== "module") &&
      typeof row.source === "string" && {
        sourceId: row.source,
      }),
  };
  if (tsImport) return { tsImport: { ...example, reason: hint } };
  if (typeof row.crate === "string")
    return { rustDependency: { ...example, crate: row.crate } };
  return hint === "dependency-not-downloaded" ||
    hint === "qualifier-package-unproven"
    ? { goImport: { ...example, reason: hint } }
    : { missingGlobalTypes: example };
}
