// SPDX-License-Identifier: MIT
// A crate-level `register_tool` registration paired with its feature gate,
// proved token by token rather than through the recovering meta scanner.
import type { SyntaxNode as Node } from "../../syntax-tree.js";
import { parentOf } from "./parse-parents.js";

// Strict and reserved Rust 2024 keywords. Weak keywords can be identifiers.
const rust2024Keywords = new Set([
  "as",
  "async",
  "await",
  "break",
  "const",
  "continue",
  "crate",
  "dyn",
  "else",
  "enum",
  "extern",
  "false",
  "fn",
  "for",
  "if",
  "impl",
  "in",
  "let",
  "loop",
  "match",
  "mod",
  "move",
  "mut",
  "pub",
  "ref",
  "return",
  "self",
  "Self",
  "static",
  "struct",
  "super",
  "trait",
  "true",
  "type",
  "unsafe",
  "use",
  "where",
  "while",
  "abstract",
  "become",
  "box",
  "do",
  "final",
  "gen",
  "macro",
  "override",
  "priv",
  "try",
  "typeof",
  "unsized",
  "virtual",
  "yield",
]);

// Tree-sitter can emit a dedicated token for a weak keyword in a token tree.
const rustWeakIdentifierTokens = new Set([
  "auto",
  "macro_rules",
  "raw",
  "safe",
  "union",
]);

function registrationIdentifier(node: Node): boolean {
  const { text, type } = node;
  return (
    (type === "identifier" ||
      (type === text && rustWeakIdentifierTokens.has(text))) &&
    text !== "_" &&
    !rust2024Keywords.has(text) &&
    /^[_\p{ID_Start}][_\p{ID_Continue}]*$/u.test(text)
  );
}
function registrationTokens(n: Node): Node[] {
  // Rust turns doc comments into attribute tokens. They are not trivia.
  return n.children.filter(
    (c) =>
      !c.type.endsWith("comment") ||
      c.namedChildren.some((part) => part.type.endsWith("_doc_comment_marker")),
  );
}
function registrationParens(n: Node | undefined): Node[] | undefined {
  if (n?.type !== "token_tree" || n.hasError) return undefined;
  const children = registrationTokens(n);
  if (children[0]?.type === "(" && children.at(-1)?.type === ")")
    return children.slice(1, -1);
  return undefined;
}
function registrationString(n: Node): boolean {
  // The grammar shares these node types with byte/C strings and
  // recovers invalid escapes. Check the Rust string spelling itself.
  const text = n.text.replaceAll("\r\n", "\n");
  if (n.type === "raw_string_literal") {
    const raw = /^r(#{0,255})"([^\r]*)"\1$/u.exec(text);
    return !!raw && !raw[2]!.includes('"' + raw[1]);
  }
  if (
    n.type !== "string_literal" ||
    !text.startsWith('"') ||
    !text.endsWith('"')
  )
    return false;
  const content = text.slice(1, -1);
  const part =
    /[^"\\\r]+|\\(?:["'nrt0\\]|\n|x[0-7][0-9a-fA-F]|u\{((?:[0-9a-fA-F]_*){1,6})\})/gy;
  while (part.lastIndex < content.length) {
    const match = part.exec(content);
    if (!match) return false;
    if (match[1]) {
      const point = Number.parseInt(match[1].replaceAll("_", ""), 16);
      if (point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff))
        return false;
    }
  }
  return true;
}
function registrationGuard(nodes: Node[]): string | undefined {
  // The general meta scanner recovers incomplete input. The presence
  // proof requires every token to occupy a valid predicate slot.
  const [head, next, literal] = nodes;
  if (!head) return undefined;
  if (head.type === "boolean_literal")
    return nodes.length === 1 ? head.text : undefined;
  if (!registrationIdentifier(head)) return undefined;
  if (nodes.length === 1) return head.text;
  if (nodes.length === 3 && next?.type === "=" && literal)
    return registrationString(literal)
      ? head.text + "=" + literal.text
      : undefined;
  if (nodes.length !== 2 || !["all", "any", "not"].includes(head.text))
    return undefined;
  const args = registrationParens(next);
  if (!args) return undefined;
  if (!args.length) return head.text === "not" ? undefined : head.text + "()";
  const guards: string[] = [];
  let start = 0;
  for (let i = 0; i <= args.length; i++) {
    if (i < args.length && args[i]?.type !== ",") continue;
    const guard = registrationGuard(args.slice(start, i));
    if (guard === undefined) return undefined;
    guards.push(guard);
    start = i + 1;
  }
  if (head.text === "not" && guards.length !== 1) return undefined;
  return head.text + "(" + guards.join(",") + ")";
}
export function pairedToolRegistration(
  root: Node,
  attributesOn: (n: Node) => Node[],
): number | undefined {
  let featureGuard: string | undefined;
  let registration: { guard: string; start: number } | undefined;
  for (const attr of attributesOn(root)) {
    if (attr.type !== "inner_attribute_item" || parentOf(attr)?.id !== root.id)
      continue;
    const written = attr.namedChildren.find((c) => c.type === "attribute");
    if (!written) continue;
    const [head, args, ...extra] = registrationTokens(written);
    if (head?.type !== "identifier" || head.text !== "cfg_attr" || extra.length)
      continue;
    const children = registrationParens(args);
    if (!children) continue;
    const comma = children.findIndex((c) => c.type === ",");
    if (comma < 1 || children.length !== comma + 3) continue;
    const guard = registrationGuard(children.slice(0, comma));
    if (guard === undefined) continue;
    const [name, args2] = children.slice(comma + 1);
    const [identifier, ...rest] = registrationParens(args2) ?? [];
    if (
      name?.type !== "identifier" ||
      !identifier ||
      rest.length ||
      !registrationIdentifier(identifier)
    )
      continue;
    if (name.text === "feature" && identifier.text === "register_tool") {
      if (featureGuard !== undefined) return undefined;
      featureGuard = guard;
    } else if (name.text === "register_tool") {
      if (registration) return undefined;
      registration = { guard, start: name.startIndex };
    }
  }
  return registration?.guard === featureGuard ? registration?.start : undefined;
}
