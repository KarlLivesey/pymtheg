// SPDX-License-Identifier: MIT
// One actionable example from the selected node's outgoing links.
import type { SqliteGraphStore } from "../graph/store.js";
import * as graphStore from "../graph/store.js";
import type { FanCount, LinkExample, NodeRef } from "../graph/store-view.js";

interface ShownExample {
  name: string;
  line: number;
  /** Only a file selection can jump to the declaration containing this use. */
  sourceId?: string;
}
export interface LinkHints {
  /** First unresolved use with the missing-global-types reason in this selection. */
  missingGlobalTypes?: ShownExample;
  tsImport?: ShownExample & {
    reason: "missing-module" | "unresolved-alias";
  };
  goImport?: ShownExample & {
    reason: "qualifier-package-unproven" | "dependency-not-downloaded";
  };
  /** Cargo identified the crate, but its source was missing for this item. */
  rustDependency?: ShownExample & { crate: string };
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
  function example(link: LinkExample, name = link.name, own = false) {
    return {
      name,
      line: lineAt(link.start),
      ...(node.type === "file" &&
        !own &&
        link.source !== null && { sourceId: link.source }),
    };
  }
  if (module === "rust") {
    const link = graphStore.missingCrateSource(store, node);
    return link
      ? { rustDependency: { ...example(link), crate: link.crate } }
      : {};
  }
  if (module !== "go" && module !== "typescript") return {};
  const link = graphStore.unresolvedExample(store, node, module);
  if (!link) return {};
  const { reason } = link;
  switch (reason) {
    case "missing-module":
    case "unresolved-alias":
      return {
        tsImport: {
          ...example(link, link.specifier, link.owner === "module"),
          reason,
        },
      };
    case "dependency-not-downloaded":
    case "qualifier-package-unproven":
      return { goImport: { ...example(link), reason } };
    case "missing-global-types":
      return { missingGlobalTypes: example(link) };
  }
}
