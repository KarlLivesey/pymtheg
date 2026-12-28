// SPDX-License-Identifier: MIT
// One actionable example from the selected node's outgoing links.
import type { SqliteGraphStore } from "../graph/store.js";
import type { LinkHints } from "../shared/code-ties.js";
import * as graphStore from "../graph/store.js";
import type { LinkExample, NodeRef } from "../graph/store-view.js";

export function linkHints(
  store: SqliteGraphStore,
  node: NodeRef,
  module: string | null,
  /** How many links it has that lead nowhere known, or into libraries. */
  open: readonly { class: "unresolved" | "library" }[],
  lineAt: (offset: number) => number,
): LinkHints {
  const wanted = module === "rust" ? "library" : "unresolved";
  if (!open.some((links) => links.class === wanted)) return {};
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
