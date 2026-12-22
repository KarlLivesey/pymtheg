// SPDX-License-Identifier: MIT
// Every link a Rust file emits goes through `link`: it classifies the
// reference's namespace by syntax and attaches the active cfg gates and the
// attribute context of the referencing node.
import type { SyntaxNode as Node } from "../../syntax-tree.js";
import type { Json, ParseResult } from "../../types.js";
import type { AttributeContexts } from "./parse-attribute-context.js";
import type { SyntaxMemo } from "./parse-memo.js";
import {
  compact,
  field,
  libraryNamePath,
  referencePosition,
  span,
  useTree,
} from "./parse-syntax.js";

export type Linker = ReturnType<typeof createLinker>;
export type Link = Linker["link"];

export function createLinker(
  result: ParseResult,
  contexts: AttributeContexts,
  { genericShadow }: SyntaxMemo,
) {
  const { attributeContext, presenceAttributes } = contexts;
  let activeConditions: string[] = [];
  const link = (
    n: Node,
    owner: string,
    scope: string,
    kind: string,
    targetName: string,
    extra: Record<string, Json> = {},
    range?: { start: number; end: number },
    attributeGuards?: readonly string[],
  ) => {
    if (
      targetName.includes("<") &&
      ["calls", "values", "types", "implements"].includes(kind)
    ) {
      const libraryPath = libraryNamePath(n);
      extra = {
        ...extra,
        ...(libraryPath ? { libraryPath } : {}),
        ...qualifiedTrait(n),
      };
    }
    if (
      !["contains", "modules", "imports"].includes(kind) &&
      !extra.macroArguments &&
      !extra.libraryMacroFlavor
    ) {
      const position = referencePosition(n);
      if (!position) extra = { ...extra, namespaceUnknown: true };
      else if (["types", "patterns", "values"].includes(kind)) {
        kind = position.pattern
          ? "patterns"
          : position.namespace === "type"
            ? "types"
            : "values";
        extra = {
          ...extra,
          ...(position.constructorHead === "literal"
            ? { structLiteral: true }
            : {}),
          ...(position.pattern
            ? { structPattern: position.constructorHead === "pattern" }
            : {}),
        };
      }
    }
    if (
      targetName &&
      !(["types", "patterns"].includes(kind) && targetName === "_")
    )
      result.links.push({
        sourceKey: owner,
        kind,
        targetName,
        range: range ?? span(n),
        data: {
          scope,
          conditions: activeConditions,
          ...attributeContext(n, attributeGuards),
          ...(presenceAttributes(n).length
            ? { opaqueItemAttributes: presenceAttributes(n) }
            : {}),
          ...extra,
        },
      });
  };
  function imports(
    n: Node,
    owner: string,
    scope: string,
    visibility: string,
    conditions: string[],
  ) {
    useTree(n, "", (leaf, name, alias) => {
      link(leaf, owner, scope, "imports", name, {
        alias,
        visibility,
        conditions,
        glob: leaf.type === "use_wildcard",
      });
    });
  }
  function qualifiedTrait(n: Node): Record<string, Json> {
    const qualifier = field(n, "path")?.namedChildren[0];
    if (qualifier?.type !== "qualified_type") return {};
    const libraryTrait = libraryNamePath(field(qualifier, "alias"));
    return libraryTrait && !genericShadow(n, libraryTrait.split("::")[0]!)
      ? {
          libraryTrait,
          libraryTraitMember: compact(field(n, "name")?.text ?? ""),
        }
      : {};
  }
  return {
    link,
    imports,
    setActiveConditions: (conditions: string[]) => {
      activeConditions = conditions;
    },
  };
}
