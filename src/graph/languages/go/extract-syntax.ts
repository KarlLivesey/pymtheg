// SPDX-License-Identifier: MIT
// Syntax-tree reading helpers and limits shared by the Go extractor's parts
// (extract.ts and its extract-*.ts modules): pure functions of tree nodes.
import type { Node } from "web-tree-sitter";
import type { SourceRange } from "../../types.js";
import { type TypeTerm, UNKNOWN_TERM } from "./model.js";

/** Node types of the grammar's `_type` (a type, not a value, in that position). */
export const TYPE_NODES = new Set([
  "type_identifier",
  "qualified_type",
  "generic_type",
  "pointer_type",
  "struct_type",
  "interface_type",
  "array_type",
  "implicit_length_array_type",
  "slice_type",
  "map_type",
  "channel_type",
  "function_type",
  "negated_type",
  "parenthesized_type",
]);
/** Scope nodes: each opens a lexical block whose declarations end with it. */
export const SCOPES = new Set([
  "block",
  "for_statement",
  "if_statement",
  "expression_switch_statement",
  "select_statement",
  "expression_case",
  "type_case",
  "default_case",
  "communication_case",
]);
/** Identifiers, including `nil`/`true`/`false`/`iota`, which the grammar gives their own node kinds. */
export const isName = (node: Node) =>
  node.type === "identifier" ||
  node.type === "nil" ||
  node.type === "true" ||
  node.type === "false" ||
  node.type === "iota";
export const range = (node: Node): SourceRange => ({
  start: node.startIndex,
  end: node.endIndex,
});
export const compact = (node: Node): string => {
  const text = node.text.replace(/\s+/g, "");
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
};
/**
 * Redundant parentheses around a type or an expression (`(T)`, `*(T)`,
 * `(x).M()`) mean nothing in Go. They are removed in ONE place: every child the
 * extractor reads goes through `named`, `fieldOf` or `fieldsOf`, which look
 * through them, so no switch on a node's type ever sees `parenthesized_type`
 * or `parenthesized_expression` with a single child.
 */
export const unparen = (node: Node): Node => {
  let current = node;
  for (;;) {
    if (
      current.type !== "parenthesized_expression" &&
      current.type !== "parenthesized_type"
    )
      return current;
    const inner = current.namedChildren.filter(
      (child): child is Node => !!child && child.type !== "comment",
    );
    if (inner.length !== 1) return current;
    current = inner[0]!;
  }
};
export const named = (node: Node | null | undefined): Node[] =>
  node
    ? node.namedChildren
        .filter((child): child is Node => !!child && child.type !== "comment")
        .map(unparen)
    : [];
/** A field child, without redundant parentheses. */
export const fieldOf = (
  node: Node | null | undefined,
  name: string,
): Node | null => {
  const child = node?.childForFieldName(name);
  return child ? unparen(child) : null;
};
/** Every field child of a name, without redundant parentheses. */
export const fieldsOf = (node: Node | null | undefined, name: string): Node[] =>
  (node?.childrenForFieldName(name) ?? [])
    .filter((child): child is Node => !!child)
    .map(unparen);
/**
 * An array length written as an integer literal, as a decimal string; null for
 * any other constant expression (not evaluated, so never compared equal).
 */
export function arrayLength(node: Node | null): string | null {
  if (node?.type !== "int_literal") return null;
  const text = node.text.replace(/_/g, "");
  try {
    return /^0[0-7]+$/.test(text)
      ? BigInt(`0o${text.slice(1)}`).toString()
      : BigInt(text).toString();
  } catch {
    return null;
  }
}

/**
 * A struct tag's string value: "" when there is none; null when an interpreted
 * literal uses escapes this does not decode (never compared equal by spelling).
 */
export function tagValue(node: Node | null): string | null {
  if (!node) return "";
  if (node.type === "raw_string_literal")
    return node.text.slice(1, -1).replace(/\r/g, "");
  if (node.type !== "interpreted_string_literal") return null;
  const body = node.text.slice(1, -1);
  if (/\\[^"\\nt]/.test(body)) return null;
  try {
    return JSON.parse(`"${body}"`) as string;
  } catch {
    return null;
  }
}

/**
 * A channel type by the spec's rule, not the tree's shape: "the <- operator
 * associates with the leftmost chan possible", so `chan<- chan int` is a
 * send-only channel of `chan int` (tree-sitter nests it as `chan (<-chan int)`).
 * The prefixes are read from the tokens; the element is the node spanning from
 * the first non-prefix token to the end (a parenthesised element keeps its own
 * direction). Unknown when no such node exists.
 */
export function channelTerm(
  node: Node,
  element: (node: Node) => TypeTerm,
): TypeTerm {
  const leaves: Node[] = [];
  const collect = (current: Node) => {
    if (current.type === "comment") return;
    if (current.childCount === 0) leaves.push(current);
    else for (const child of current.children) if (child) collect(child);
  };
  collect(node);
  const directions: ("b" | "s" | "r")[] = [];
  let index = 0;
  while (index < leaves.length) {
    const token = leaves[index]!.type;
    const next = leaves[index + 1]?.type;
    if (token === "<-" && next === "chan") {
      directions.push("r");
      index += 2;
    } else if (token === "chan" && next === "<-") {
      directions.push("s");
      index += 2;
    } else if (token === "chan") {
      directions.push("b");
      index += 1;
    } else break;
  }
  if (!directions.length || index >= leaves.length) return UNKNOWN_TERM;
  const start = leaves[index]!.startIndex;
  // The outermost node from that token to the end of the channel type.
  let found: Node | undefined;
  const queue: Node[] = [node];
  while (queue.length && !found) {
    const current = queue.shift()!;
    for (const child of current.namedChildren) {
      if (!child) continue;
      if (child.startIndex === start && child.endIndex === node.endIndex) {
        found = child;
        break;
      }
      queue.push(child);
    }
  }
  if (!found) return UNKNOWN_TERM;
  let term = element(found);
  for (const direction of directions.reverse())
    term = { k: "ch", d: direction, e: term };
  return term;
}

/** Syntax nesting walked for links; deeper fails the file. */
export const MAX_WALK_DEPTH = 500;
/** Type terms deeper than this are unknown (no unbounded recursion). */
export const MAX_TERM_DEPTH = 64;
/** Prefix of an anonymous struct's reference before its identity is known. */
export const PENDING = "\u0000anon:";

/** Whether `values[index]`, the value assigned to the `index`th of `count` names, is a func literal. */
export function isFuncLiteral(
  values: readonly Node[],
  count: number,
  index: number,
): boolean {
  if (values.length !== count) return false;
  const value = values[index];
  return !!value && unparen(value).type === "func_literal";
}
