// SPDX-License-Identifier: MIT
// The Rust parser: one tree per file, mapped to symbols and links by the
// scoped AST pass (parse-visit.ts) over the per-file analyses that
// parse-context.ts builds.
import type { SyntaxNode as Node } from "./syntax-tree.js";
import { fileURLToPath } from "node:url";
import { docBlockAbove, docAtStart } from "../../doc-comment.js";
import { synchronousStretch } from "../../sections.js";
import { createTagsParser } from "../../tree-sitter.js";
import type {
  Json,
  ParseResult,
  SourceInput,
  SymbolDraft,
} from "../../types.js";
import { createParseContext } from "./parse-context.js";
import { macroAttributes } from "./parse-macro-attributes.js";
import { span } from "./parse-syntax.js";
import { createVisitor } from "./parse-visit.js";
import { syntaxTokens, syntaxTree } from "./syntax-tree.js";

export {
  attributeBindingShadows,
  attributeEffect,
  attributeRules,
  conditionalAttributes,
  inertAttributes,
  knownAttributeName,
  macroDefinitionAttributes,
  type AttributeEffect,
  type AttributeRule,
  type MacroUseImport,
} from "./parse-attribute-rules.js";
import { FILE_LOCAL_LINKS } from "./positions.js";

type Helper = Awaited<ReturnType<typeof createTagsParser>>;
let sharedHelper: Promise<Helper> | undefined;
let pending: SourceInput | undefined;

/** One grammar/query/parser per process; parse() is synchronous after loading.
 * The shared helper deletes each borrowed tree in its finally block. */
function parser(): Promise<Helper> {
  sharedHelper ??= createHelper().catch((error: unknown) => {
    sharedHelper = undefined;
    throw error;
  });
  return sharedHelper;
}
/**
 * The vendored, patched grammar (grammars/rust: upstream v0.24.2 + PRs #319,
 * #271, #317, #312, #283, #281 and our patches 0007-0014; see its manifest.json).
 * Resolved from this file so it works from dist/ and from the installed package.
 */
const GRAMMAR = fileURLToPath(
  new URL("../../../../grammars/rust/tree-sitter-rust.wasm", import.meta.url),
);
async function createHelper(): Promise<Helper> {
  return createTagsParser({
    wasmPath: GRAMMAR,
    // No tags query: the scoped AST pass below maps every definition and
    // reference itself, and nothing reads tags captures (definitions map to
    // nothing and there is no reference mapper). A minimal query keeps the
    // module independent of query files written for another grammar build.
    query: "(source_file) @file",
    mapDefinition: () => undefined,
    secondPass: ({ tree, result }) => {
      const root = syntaxTree(tree.rootNode, pending!.text);
      mapTree(root, result);
      return syntaxTokens(root);
    },
  });
}

/** One tree's symbols and links, or its first syntax error. */
function mapTree(root: Node, result: ParseResult): void {
  const { path, text } = pending!;
  let first: Node | null = null;
  function errorNode(n: Node): void {
    if (
      (n.type === "ERROR" || n.isMissing) &&
      (!first ||
        n.startIndex < first.startIndex ||
        (n.startIndex === first.startIndex && n.endIndex < first.endIndex))
    )
      first = n;
    for (const c of n.children) errorNode(c);
  }
  errorNode(root);
  if (first) {
    const bad = first as Node;
    const textToken = (bad.text.trim().match(/^\S+/u)?.[0] ?? bad.type)
      .slice(0, 40)
      .replace(/[\r\n]/g, " ");
    const lines = text.slice(0, bad.startIndex).split(/\r\n|[\r\n]/);
    result.status = "failed";
    result.symbols = [];
    result.links = [];
    result.diagnostics = [
      {
        message: `line ${lines.length}, column ${lines.at(-1)!.length + 1}: ${bad.isMissing ? `missing \`${bad.type}\`` : `unexpected \`${textToken}\``}`,
        range: span(bad),
      },
    ];
    return;
  }
  result.symbols.push({
    key: "file",
    name: path,
    kind: "module",
    identity: "$crate",
    range: { start: 0, end: text.length },
    data: { scope: "", unit: true, visibility: "private" },
  });
  const cx = createParseContext(text, result, root);
  const {
    attributeBindings,
    conditionsOn,
    effectiveAttributes,
    macroUseConditions,
    modulePath,
    noImplicitPrelude,
  } = cx.attributes;
  const { attributeContext, attributeContexts, presenceAttributes } =
    cx.contexts;
  const fileMacroUse = macroUseConditions(root);
  const fileModulePath = modulePath(root);
  result.symbols[0]!.data = {
    noStdConditions: effectiveAttributes(root)
      .filter((a) => a.meta.name === "no_std")
      .map((a) => a.guards),
    noCoreConditions: effectiveAttributes(root)
      .filter((a) => a.meta.name === "no_core")
      .map((a) => a.guards),
    ...(fileMacroUse.length ? { macroUseConditions: fileMacroUse } : {}),
    ...(fileModulePath.paths.length || fileModulePath.pathOpaque
      ? { innerModulePath: fileModulePath }
      : {}),
    ...(noImplicitPrelude(root) ? { noImplicitPrelude: true } : {}),
    scope: "",
    unit: true,
    visibility: "private",
    conditions: conditionsOn(root),
    ...attributeContext(root),
    opaqueItemAttributes: presenceAttributes(root),
  };
  const visit = createVisitor(cx);
  for (const n of root.namedChildren)
    visit(n, "file", "", null, "", "", conditionsOn(root));
  const { opaqueAttributes, attributeInputs } = macroAttributes(cx);
  const { pairedToolStart, lexicalScopes } = cx;
  const pairedToolIndex =
    pairedToolStart !== undefined &&
    !cx.contexts.otherToolRegistration() &&
    !opaqueAttributes.some(
      (a) => a.name === "register_tool" && a.start !== pairedToolStart,
    )
      ? opaqueAttributes.findIndex(
          (a) => a.name === "register_tool" && a.start === pairedToolStart,
        )
      : -1;
  result.data = {
    ...(pairedToolIndex < 0 ? {} : { pairedToolRegistration: pairedToolIndex }),
    // Source gates are interned separately from derived output conditions,
    // so cached analyzed facts can be analyzed again without feedback.
    hasSourceConditions: true,
    attributeContexts,
    attributeBindings: [...attributeBindings.values()].map((b) => ({
      scope: lexicalScopes.get(b.node.id) ?? "",
      names: [...b.names].sort(),
      unknown: b.unknown,
      helperUnknown: b.helperUnknown,
      macroUse: b.macroUse,
      macroUseImports: b.macroUseImports,
    })),
    opaqueCrateAliases: cx.opaqueCrateAliases,
    opaqueItemScopes: [...cx.opaqueItemScopes],
    standardMacroScopes: cx.standardMacroScopes,
    opaqueAttributes,
    attributeInputs,
  };
  // Surface links first, each group in the order it was met: a link's id is
  // its index in this list (identity.ts), so a surface link's id depends
  // only on the surface links before it, and an edit that adds or removes a
  // file-local link (a call in a body) leaves every surface link's id as it
  // was. The resolver orders links by position, never by this list.
  result.links = [
    ...result.links.filter((link) => !FILE_LOCAL_LINKS.has(link.kind)),
    ...result.links.filter((link) => FILE_LOCAL_LINKS.has(link.kind)),
  ];
  addNotes(result.symbols, text);
}
/** Rust doc comments: `///` lines, outer doc blocks and `#[doc = "…"]` above an item, past its attributes. */
// Rust Reference, "Comments": a line comment that starts with exactly three
// slashes (or `//!`) is documentation; any other line comment (`//`, `////`)
// is whitespace, so it sits between a doc comment and its item like an
// attribute does.
const RUST_DOC = {
  line: ["///"],
  block: "/**",
  docLine: /^#\[doc\s*=\s*"(.*)"\]$/,
  skip: /^#\[|^\/\/(?:\/\/|[^/!]|$)/,
};
/** Each item's doc comment as `data.doc`, and the file's inner `//!` doc on the file. */
function addNotes(symbols: SymbolDraft[], text: string): void {
  for (const symbol of symbols) {
    const data = symbol.data as { [key: string]: Json } | undefined;
    if (data?.scoped) continue;
    if (symbol.key === "file") {
      const doc = docAtStart(text, "//!", /^(?:\/\/(?![!/])|#!\[)/);
      if (doc) symbol.data = { ...data, doc };
      continue;
    }
    const found = docBlockAbove(text, symbol.range.start, RUST_DOC);
    if (found) symbol.data = { ...data, doc: found.doc, docLines: found.lines };
  }
}
export async function parseRust(source: SourceInput): Promise<ParseResult> {
  try {
    const helper = await parser();
    pending = source;
    // C-50: synchronous work after an await is inside the module call.
    const result = synchronousStretch(() => helper.parse(source.text));
    if (
      result.status === "failed" &&
      !result.diagnostics[0]?.message.startsWith("line ")
    )
      throw new Error(
        "Rust parser internal error: " +
          (result.diagnostics[0]?.message ?? "no tree"),
      );
    return result;
  } catch (error) {
    throw new Error(
      `Rust parser internal error: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  } finally {
    pending = undefined;
  }
}
