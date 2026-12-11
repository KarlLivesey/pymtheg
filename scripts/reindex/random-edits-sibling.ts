// SPDX-License-Identifier: MIT
// Seeded random TypeScript sibling edits: copy, remove or swap a statement,
// member or property, or insert an anonymous-scoped callback.

import ts from "typescript";

/** The TypeScript sibling edit of one seeded run, drawing from its PRNG. */
export function siblingEditor({
  random,
  pick,
}: {
  random: () => number;
  pick: <T>(items: T[]) => T;
}) {
  /** A sibling edit of one statement, member or property list, or undefined. */
  function siblingEdit(kind: string, file: string, source: string) {
    const syntax = ts.createSourceFile(
      file,
      source,
      ts.ScriptTarget.Latest,
      true,
    );
    const lists: {
      list: ts.NodeArray<ts.Node>;
      statements: boolean;
      block: boolean;
      comma: boolean;
    }[] = [];
    const walk = (node: ts.Node): void => {
      const statements =
        ts.isSourceFile(node) || ts.isBlock(node) || ts.isModuleBlock(node);
      const list = statements
        ? node.statements
        : ts.isClassLike(node) ||
            ts.isInterfaceDeclaration(node) ||
            ts.isTypeLiteralNode(node)
          ? node.members
          : ts.isObjectLiteralExpression(node)
            ? node.properties
            : undefined;
      if (list?.length)
        lists.push({
          list,
          statements,
          block: ts.isBlock(node),
          comma: ts.isObjectLiteralExpression(node),
        });
      ts.forEachChild(node, walk);
    };
    walk(syntax);
    // An anonymous-scoped local is a symbol only inside a declaration's
    // body, so the callback goes into a block.
    const usable = lists.filter((item) =>
      kind === "swap"
        ? item.list.length >= 2
        : kind === "anonymous"
          ? item.statements && item.block
          : true,
    );
    if (!usable.length) return undefined;
    const { list, comma } = pick(usable);
    const at = Math.floor(random() * list.length);
    const span = (node: ts.Node): [number, number] => [
      node.getStart(syntax),
      node.end,
    ];
    const [start, end] = span(list[at]!);
    const separator = comma ? ", " : "\n";
    if (kind === "copy")
      return (
        source.slice(0, start) +
        source.slice(start, end) +
        separator +
        source.slice(start)
      );
    if (kind === "remove") {
      const stop = comma && source[end] === "," ? end + 1 : end;
      return source.slice(0, start) + source.slice(stop);
    }
    if (kind === "anonymous")
      return (
        source.slice(0, start) +
        "[0].forEach(() => { const c49 = () => 0; });\n" +
        source.slice(start)
      );
    const first = Math.min(at, list.length - 2);
    const [aStart, aEnd] = span(list[first]!);
    const [bStart, bEnd] = span(list[first + 1]!);
    return (
      source.slice(0, aStart) +
      source.slice(bStart, bEnd) +
      source.slice(aEnd, bStart) +
      source.slice(aStart, aEnd) +
      source.slice(bEnd)
    );
  }
  return siblingEdit;
}
