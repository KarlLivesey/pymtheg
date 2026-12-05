// SPDX-License-Identifier: MIT
// The Rust parser: one tree per file, mapped to symbols and links by the
// scoped AST pass (parse-visit.ts) over the per-file analyses that
// parse-context.ts builds.
import type { Node } from "web-tree-sitter";
import { fileURLToPath } from "node:url";
import { docAbove, docAtStart } from "../../doc-comment.js";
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
 * #271, #317, #312, #283, #281 and our patches 0007-0014; see its manifest.json,
 * docs/changes/W2-V.md and docs/changes/C-21.md).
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
    secondPass({ tree, result }) {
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
      errorNode(tree.rootNode);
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
      const cx = createParseContext(text, result, tree.rootNode);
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
      const fileMacroUse = macroUseConditions(tree.rootNode);
      const fileModulePath = modulePath(tree.rootNode);
      result.symbols[0]!.data = {
        noStdConditions: effectiveAttributes(tree.rootNode)
          .filter((a) => a.meta.name === "no_std")
          .map((a) => a.guards),
        noCoreConditions: effectiveAttributes(tree.rootNode)
          .filter((a) => a.meta.name === "no_core")
          .map((a) => a.guards),
        ...(fileMacroUse.length ? { macroUseConditions: fileMacroUse } : {}),
        ...(fileModulePath.paths.length || fileModulePath.pathOpaque
          ? { innerModulePath: fileModulePath }
          : {}),
        ...(noImplicitPrelude(tree.rootNode)
          ? { noImplicitPrelude: true }
          : {}),
        scope: "",
        unit: true,
        visibility: "private",
        conditions: conditionsOn(tree.rootNode),
        ...attributeContext(tree.rootNode),
        opaqueItemAttributes: presenceAttributes(tree.rootNode),
      };
      const visit = createVisitor(cx);
      for (const n of tree.rootNode.namedChildren)
        visit(n, "file", "", null, "", "", conditionsOn(tree.rootNode));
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
        ...(pairedToolIndex < 0
          ? {}
          : { pairedToolRegistration: pairedToolIndex }),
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
      addNotes(result.symbols, text);
    },
  });
}
/** Rust doc comments: `///` lines, outer doc blocks and `#[doc = "…"]` above an item, past its attributes. */
const RUST_DOC = {
  line: ["///"],
  block: "/**",
  docLine: /^#\[doc\s*=\s*"(.*)"\]$/,
  skip: /^#\[/,
};
/** Each item's doc comment as `data.doc`, and the file's inner `//!` doc on the file. */
function addNotes(symbols: SymbolDraft[], text: string): void {
  for (const symbol of symbols) {
    const data = symbol.data as { [key: string]: Json } | undefined;
    if (data?.scoped) continue;
    const doc =
      symbol.key === "file"
        ? docAtStart(text, "//!", /^(?:\/\/(?![!/])|#!\[)/)
        : docAbove(text, symbol.range.start, RUST_DOC);
    if (doc) symbol.data = { ...data, doc };
  }
}
// These standard expansions cannot add bindings/items to the caller's scope.
// Identity is checked against captured bindings by the resolver (E4 assumption).
export const scopeNeutralStandardMacros = new Set([
  "print",
  "println",
  "eprint",
  "eprintln",
  "assert",
  "assert_eq",
  "assert_ne",
  "debug_assert",
  "debug_assert_eq",
  "debug_assert_ne",
  "vec",
  "format",
  "write",
  "writeln",
  "panic",
  "todo",
  "unreachable",
  "unimplemented",
  "dbg",
  "matches",
]);
export function standardMacroName(path: string): string | null {
  const match = /^(?:(?:::)?(?:std|core|alloc)::)?([a-z_]+)$/.exec(path);
  return match && scopeNeutralStandardMacros.has(match[1]!) ? match[1]! : null;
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
