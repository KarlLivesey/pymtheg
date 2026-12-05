// SPDX-License-Identifier: MIT
// Every identifier of a source file by its text, in the order a
// `ts.forEachChild` walk of the file visits them, built once per file. The
// receiver walks look up a name's uses here instead of walking the whole
// file for each name: on a large minified file that was quadratic. Only the
// file's own nodes are held, keyed weakly by the file.
import ts from "typescript";

const byFile = new WeakMap<ts.SourceFile, Map<string, ts.Identifier[]>>();

function indexOf(file: ts.SourceFile): Map<string, ts.Identifier[]> {
  let index = byFile.get(file);
  if (index) return index;
  const built = new Map<string, ts.Identifier[]>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      const list = built.get(node.text);
      if (list) list.push(node);
      else built.set(node.text, [node]);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  byFile.set(file, (index = built));
  return index;
}

/**
 * The identifiers of `file` whose text is one of `texts`, in walk order
 * (identifiers never overlap, so that is position order).
 */
export function identifiersNamed(
  file: ts.SourceFile,
  texts: Iterable<string>,
): readonly ts.Identifier[] {
  const index = indexOf(file);
  const lists: ts.Identifier[][] = [];
  for (const text of new Set(texts)) {
    const list = index.get(text);
    if (list) lists.push(list);
  }
  if (lists.length <= 1) return lists[0] ?? [];
  return lists.flat().sort((a, b) => a.pos - b.pos);
}
