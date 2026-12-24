// SPDX-License-Identifier: MIT
// Token-tree reading shared by the macro_rules! facts: groups, paths,
// nested invocations, and the item keywords and standard macros they test.
import type { SyntaxNode as Node } from "../../syntax-tree.js";
import { compact } from "./parse-syntax.js";
import { standardMacrosShaped } from "./std-macro-table.js";

/** Keywords that start an item or a binding when they open a statement. */
export const ITEM_WORDS = new Set([
  "fn",
  "struct",
  "enum",
  "union",
  "trait",
  "impl",
  "mod",
  "use",
  "extern",
  "const",
  "static",
  "type",
  "macro_rules",
  "macro",
]);
export const isMacroItemKeyword = (name: string): boolean =>
  ITEM_WORDS.has(name);
/**
 * Standard macros whose arguments are all expressions (optionally
 * `name = expr`), from the generated standard macro table.
 */
export const formatStandardMacros = standardMacrosShaped("args");
/** Standard macros that consume their tokens without evaluating them as
 * calls and cannot emit items (std-macro-table.ts). */
export const consumingBuiltins = standardMacrosShaped("consume");
/** Standard macros where only the first piece is an expression (`matches!`). */
export const FIRST_PIECE_ONLY = standardMacrosShaped("first");
/** Standard macros whose expansion cannot bind a name in its scope. */
export const isScopeNeutralMacro = (name: string): boolean =>
  formatStandardMacros.has(name) ||
  consumingBuiltins.has(name) ||
  FIRST_PIECE_ONLY.has(name);

/** The standard macros of `std::fmt`: they borrow what they show, and decide
 * no type of it, as `assert_eq!` and `dbg!` can. */
const SHOWING = new Set(
  "format print println eprint eprintln write writeln panic".split(" "),
);
export const onlyShows = (path: string): boolean =>
  SHOWING.has(standardFormatName(path) ?? "");

export const standardFormatName = (path: string): string | null => {
  const m = /^(?:(?:::)?(?:std|core|alloc)::)?([a-z_]+)$/.exec(path);
  return m && (formatStandardMacros.has(m[1]!) || FIRST_PIECE_ONLY.has(m[1]!))
    ? m[1]!
    : null;
};

/** A token's word: keyword or identifier text; null for groups and others. */
export function word(n: Node): string {
  if (n.type === "identifier") return compact(n.text);
  if (n.type === "token_tree" || n.type === "token_repetition") return "";
  return n.text;
}
export const isGroup = (n: Node | undefined): boolean =>
  !!n && n.type === "token_tree";
export const opens = (n: Node | undefined, c: string) =>
  !!n && isGroup(n) && n.children[0]?.type === c;
/** Group contents without delimiters or comments. */
export function inner(n: Node): Node[] {
  const cs = n.children.filter((c) => !c.type.endsWith("comment"));
  if (n.type === "token_repetition") {
    // `$ ( … ) sep? op`
    const close = cs.findIndex((c, i) => i > 1 && c.type === ")");
    return cs.slice(2, close < 0 ? cs.length : close);
  }
  const first = cs[0],
    last = cs.at(-1);
  const delimited =
    first && ["(", "[", "{"].includes(first.type) && last !== first;
  return delimited ? cs.slice(1, last?.isMissing ? cs.length : -1) : cs;
}
/** Top-level tokens with repetitions spliced in place (they expand in place). */
export function flat(seq: Node[]): Node[] {
  return seq.flatMap((n) =>
    n.type === "token_repetition" ? flat(inner(n)) : [n],
  );
}
type PathAt = { start: number; segments: string[]; nodes: Node[] };
const isPathSegment = (n: Node | undefined): n is Node =>
  !!n &&
  ["identifier", "self", "super", "crate", "metavariable"].includes(n.type);

/** The path ending at index i (inclusive) of seq, walking back over `::`. */
export function pathEndingAt(
  seq: Node[],
  i: number,
  allowAbsolute = false,
): PathAt | null {
  if (!isPathSegment(seq[i])) return null;
  const nodes: Node[] = [];
  const segments: string[] = [];
  let j = i;
  for (;;) {
    const n = seq[j]!;
    nodes.unshift(n);
    if (n.type === "crate" && seq[j - 1]?.type === "$") {
      nodes.unshift(seq[j - 1]!);
      segments.unshift("$crate");
      j -= 1;
    } else segments.unshift(word(n));
    if (seq[j - 1]?.type !== "::") break;
    nodes.unshift(seq[j - 1]!);
    if (!isPathSegment(seq[j - 2])) {
      if (!allowAbsolute) return null;
      // The separator has no path segment to its left.
      segments.unshift("");
      j -= 1;
      break;
    }
    j -= 2;
  }
  return { start: j, segments, nodes };
}

export type MacroCall = {
  /** Macro path as written, compacted (`$crate::x` kept). */
  name: string;
  node: Node;
  group: Node;
};
/** Nested invocations `path ! group` in one token sequence. */
export function invocations(
  seq: Node[],
  unreadable?: () => void,
): { at: number; call: MacroCall }[] {
  const found: { at: number; call: MacroCall }[] = [];
  for (let i = 0; i + 1 < seq.length; i++) {
    if (seq[i]!.type !== "!" || !isGroup(seq[i + 1])) continue;
    // Scope proofs must account for absolute invocations even when the
    // existing body and argument scanners do not produce sites for them.
    const path = pathEndingAt(seq, i - 1, unreadable !== undefined);
    if (!path) {
      const previous = seq[i - 1];
      if (
        previous &&
        (previous.type === "::" || previous.hasError || previous.isMissing)
      )
        unreadable?.();
      continue;
    }
    found.push({
      at: path.start,
      call: {
        name: path.segments.join("::"),
        node: path.nodes.find((n) => n.type !== "::" && n.type !== "$")!,
        group: seq[i + 1]!,
      },
    });
  }
  return found;
}

/** Split a token sequence into top-level pieces at `,` (and `;` when asked). */
export function pieces(seq: Node[], semicolons: boolean): Node[][] {
  const out: Node[][] = [[]];
  for (const n of seq) {
    if (n.type === "," || (semicolons && n.type === ";")) out.push([]);
    else out.at(-1)!.push(n);
  }
  return out;
}
