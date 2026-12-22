// SPDX-License-Identifier: MIT
// Attribute syntax: the `#[name = value]` / `#[name(args)]` shape of one
// attribute and the cfg predicate it spells.
import type { SyntaxNode as Node } from "../../syntax-tree.js";
import { compact } from "./parse-syntax.js";

export type Meta = {
  start: number;
  name: string;
  value?: Node | undefined;
  args?: Node | undefined;
};
export const parts = (nodes: Node[]): Meta => {
  const ns = nodes.filter((c) => !c.type.endsWith("comment"));
  const end = ns.findIndex((c) => c.type === "=" || c.type === "token_tree"),
    i = end < 0 ? ns.length : end;
  return {
    start: ns[0]?.startIndex ?? 0,
    name: compact(
      ns
        .slice(0, i)
        .map((n) => n.text)
        .join(""),
    ),
    value: ns[i]?.type === "=" ? ns[i + 1] : undefined,
    args: ns[i]?.type === "token_tree" ? ns[i] : undefined,
  };
};
export const meta = (n: Node): Meta =>
  parts((n.namedChildren.find((c) => c.type === "attribute") ?? n).children);
export function payloads(n: Node): Meta[] {
  const groups: Node[][] = [[]];
  for (const c of n.children.slice(1, -1)) {
    if (c.type === ",") groups.push([]);
    else groups.at(-1)!.push(c);
  }
  return groups.filter((g) => g.length).map(parts);
}
export function predicate(m: Meta): string | undefined {
  if (!/^[_\p{ID_Start}][_\p{ID_Continue}]*$/u.test(m.name)) return undefined;
  if (m.args) {
    if (!["all", "any", "not"].includes(m.name)) return undefined;
    const args = payloads(m.args).map(predicate);
    if (
      args.some((x) => x === undefined) ||
      (m.name === "not" && args.length !== 1)
    )
      return undefined;
    return `${m.name}(${args.join(",")})`;
  }
  if (
    m.value &&
    !["string_literal", "raw_string_literal"].includes(m.value.type)
  )
    return undefined;
  return m.name + (m.value ? "=" + m.value.text : "");
}
