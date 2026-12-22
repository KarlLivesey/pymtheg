// SPDX-License-Identifier: MIT
// The per-file analyses of one Rust parse, built in dependency order. Each
// analysis memoises by node id, so a context never outlives its tree.
import type { SyntaxNode as Node } from "../../syntax-tree.js";
import type { ParseResult } from "../../types.js";
import type { MacroInput } from "./macro-rules.js";
import { createAttributeContexts } from "./parse-attribute-context.js";
import { createAttributeAnalysis } from "./parse-attributes.js";
import { createBindings } from "./parse-bindings.js";
import { createLinker } from "./parse-link.js";
import { createLocalReferences } from "./parse-locals.js";
import { createSyntaxMemo } from "./parse-memo.js";
import { createReceiverRecipes } from "./parse-recipe.js";
import { pairedToolRegistration } from "./parse-registration.js";

export type StandardMacroScope = {
  name: string;
  scope: string;
  start: number;
  input?: MacroInput;
  block?: true;
};

export type ParseContext = ReturnType<typeof createParseContext>;

export function createParseContext(
  text: string,
  result: ParseResult,
  root: Node,
) {
  const lexicalScopes = new Map<number, string>();
  const attributes = createAttributeAnalysis(root);
  const pairedToolStart = pairedToolRegistration(root, attributes.attributesOn);
  const contexts = createAttributeContexts(
    attributes,
    lexicalScopes,
    pairedToolStart,
  );
  const memo = createSyntaxMemo();
  const bindings = createBindings(
    attributes,
    memo.argumentSyntax,
    lexicalScopes,
  );
  return {
    text,
    result,
    root,
    lexicalScopes,
    pairedToolStart,
    attributes,
    contexts,
    memo,
    bindings,
    linker: createLinker(result, contexts, memo),
    locals: createLocalReferences(attributes, bindings, memo.macroAround),
    ...createReceiverRecipes(bindings, memo, lexicalScopes),
    blockNumbers: new Map<string, number>(),
    opaqueCrateAliases: [] as string[],
    opaqueItemScopes: new Set<string>(),
    standardMacroScopes: [] as StandardMacroScope[],
  };
}
