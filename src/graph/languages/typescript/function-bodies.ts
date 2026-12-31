// SPDX-License-Identifier: MIT
// A file by its function bodies: what stands outside all of them, and each
// outermost body by its number. As long as nothing outside changes, a number
// means the same body before and after an edit.
import ts from "typescript";

/** The body blocks of function-like nodes in `node` (itself included), outermost only. */
export function bodiesWithin(node: ts.Node): ts.Block[] {
  const found: ts.Block[] = [];
  const visit = (child: ts.Node): void => {
    const body = blockOf(child);
    if (body) found.push(body);
    else ts.forEachChild(child, visit);
  };
  visit(node);
  return found;
}
function blockOf(node: ts.Node): ts.Block | undefined {
  const body = ts.isFunctionLike(node) && "body" in node && node.body;
  return body && ts.isBlock(body) ? body : undefined;
}

/** A place in a file that an analysis read. */
export interface ReadPlace {
  readonly file: ts.SourceFile;
  /** The number of an outermost body, or what else there is: a name stands for
   * every body that has it, before an edit or after. */
  readonly body: number | "outside" | "whole" | { readonly name: string };
}
const places = new WeakMap<
  ts.SourceFile,
  {
    numbers: ReadonlyMap<ts.Node, number>;
    known: Map<ReadPlace["body"] | `name ${string}`, ReadPlace>;
  }
>();
/** Where a node stands. A function is where its body is: from the one an
 * analysis goes on into the other. A file given as a whole may be searched. */
export function placeOf(node: ts.Node): ReadPlace {
  let block: ts.Block | undefined;
  let at = node;
  for (; !ts.isSourceFile(at); at = at.parent) block = blockOf(at) ?? block;
  const ofFile = placesIn(at);
  const body =
    node === at
      ? "whole"
      : block
        ? (ofFile.numbers.get(block) ?? "whole")
        : "outside";
  let place = ofFile.known.get(body);
  if (!place) ofFile.known.set(body, (place = { file: at, body }));
  return place;
}
/** All places in a file where a name can stand. */
export function searchedFor(file: ts.SourceFile, name: string): ReadPlace {
  const { known } = placesIn(file);
  let place = known.get(`name ${name}`);
  if (!place) known.set(`name ${name}`, (place = { file, body: { name } }));
  return place;
}
function placesIn(at: ts.SourceFile) {
  let ofFile = places.get(at);
  if (!ofFile) {
    const bodies = at.isDeclarationFile ? [] : bodiesWithin(at);
    ofFile = {
      numbers: new Map(bodies.map((body, number) => [body, number])),
      known: new Map(),
    };
    places.set(at, ofFile);
  }
  return ofFile;
}

/** What an edit changed inside bodies. */
export interface ChangedBodies {
  readonly numbers: ReadonlySet<number>;
  /** Every name that stands in one of them, before or after, and `this`. */
  readonly names: ReadonlySet<string>;
}
/**
 * The bodies in which two texts of a file differ. Undefined where they differ
 * outside too, or the bodies are not the same ones: then no number means
 * anything.
 */
export function changedBodies(
  before: ts.SourceFile,
  after: ts.SourceFile,
): ChangedBodies | undefined {
  const [was, now] = [described(before), described(after)];
  if (was.outside !== now.outside || was.bodies.length !== now.bodies.length)
    return undefined;
  const numbers = new Set<number>();
  const names = new Set<string>();
  const [wasAt, nowAt] = [bodiesWithin(before), bodiesWithin(after)];
  for (const [at, body] of was.bodies.entries()) {
    if (body === now.bodies[at]) continue;
    numbers.add(at);
    namesIn(wasAt[at]!, names);
    namesIn(nowAt[at]!, names);
  }
  return { numbers, names };
}
function namesIn(node: ts.Node, names: Set<string>): void {
  if (ts.isIdentifier(node)) names.add(node.text);
  else if (node.kind === ts.SyntaxKind.ThisKeyword) names.add("this");
  ts.forEachChild(node, (child) => namesIn(child, names));
}
/** The tree as well as the tokens: a line break can change what they mean. */
function described(source: ts.SourceFile) {
  const numbers = new Set<ts.Node>(bodiesWithin(source));
  const bodies: string[] = [];
  const describe = (root: ts.Node): string => {
    const parts: (number | string)[] = [];
    const visit = (node: ts.Node) => {
      if (node !== root && numbers.has(node)) {
        bodies.push(describe(node));
        parts.push("{}");
        return;
      }
      if (ts.isJSDoc(node)) {
        parts.push(node.kind, node.getText(source));
        return;
      }
      const children = node.getChildren(source);
      parts.push(node.kind, children.length);
      if (children.length === 0) parts.push(node.getText(source));
      else for (const child of children) visit(child);
    };
    visit(root);
    return JSON.stringify(parts);
  };
  return { outside: describe(source), bodies };
}
