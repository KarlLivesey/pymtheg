// SPDX-License-Identifier: MIT
// What a lookup of object producers (object-producers.ts) takes from a
// function's body: what it returns, and what a variable it names is given.
// Nothing else there is followed, so an edit beside these is none for it. A
// write is no part of this: writes are compared as such, for every lookup
// (scoped.ts `scannedSurface`).
import ts from "typescript";
import { bodiesWithin, placeOf } from "./function-bodies.js";

/** Stands for what a body's functions return; no name is empty. */
const RETURNS = "";
/** A thing in a file that a lookup rests on. */
export interface LookedPlace {
  readonly file: ts.SourceFile;
  /** The number of an outermost body, -1 for what is outside all of them. */
  readonly body: number;
  /** A variable's name, or `RETURNS`. */
  readonly item: string;
}
const OUTSIDE = -1;
const places = new WeakMap<ts.SourceFile, Map<string, LookedPlace>>();
let looking: Set<LookedPlace> | undefined;

function note(node: ts.Node, item: string): void {
  if (!looking) return;
  const { file, body: at } = placeOf(node);
  // A module as a value is what it exports: that stands outside.
  const body = typeof at === "number" ? at : OUTSIDE;
  const key = `${body} ${body === OUTSIDE ? RETURNS : item}`;
  const known = places.get(file) ?? new Map<string, LookedPlace>();
  places.set(file, known);
  let place = known.get(key);
  if (!place)
    known.set(
      key,
      (place = { file, body, item: body === OUTSIDE ? RETURNS : item }),
    );
  looking.add(place);
}
/** Notes the file of a node a lookup comes to, and what is outside there. */
export const noteFile = (node: ts.Node): void => note(node.getSourceFile(), "");
/** Notes that a lookup asks what a name stands for, where it is written. */
export const noteNamed = (name: ts.Node & { text: string }): void =>
  note(name, name.text);
/** Notes that it asks what a function returns. */
export const noteReturns = (fn: ts.Node): void => note(fn, RETURNS);

/** Runs `run`, collecting what its lookups rest on. */
export function collectLooked<T>(run: () => T): {
  value: T;
  looked: ReadonlySet<LookedPlace>;
} {
  const before = looking;
  const looked = (looking = new Set<LookedPlace>());
  try {
    return { value: run(), looked };
  } finally {
    looking = before;
  }
}

/** For each body, what changed there of what a lookup can rest on. */
export type ChangedItems = ReadonlyMap<number, ReadonlySet<string>>;
/** The bodies of the two texts are the same ones (`changedBodies`), and both
 * are bound. */
export function changedItems(
  before: ts.SourceFile,
  after: ts.SourceFile,
): ChangedItems {
  const [was, now] = [bodiesWithin(before), bodiesWithin(after)];
  const changed = new Map<number, ReadonlySet<string>>();
  for (const [at, body] of was.entries()) {
    const [left, right] = [itemsOf(body), itemsOf(now[at]!)];
    const items = new Set<string>();
    for (const item of new Set([...left.keys(), ...right.keys()]))
      if (JSON.stringify(left.get(item)) !== JSON.stringify(right.get(item)))
        items.add(item);
    if (items.size) changed.set(at, items);
  }
  return changed;
}

/**
 * What a body says of each item, in order. Of a name: each scope that declares
 * it, from its start to its end, and between them every value given and every
 * return that names it, so that which variable each of these means is told too.
 */
function itemsOf(body: ts.Block): ReadonlyMap<string, readonly string[]> {
  const items = new Map<string, string[]>();
  const say = (item: string, text: string) => {
    const said = items.get(item);
    if (said) said.push(text);
    else items.set(item, [text]);
  };
  /** An expression a lookup can come to, under every name in it. */
  const sayOfNames = (nodes: readonly ts.Node[], text: string) => {
    const names = new Set<string>();
    const visit = (node: ts.Node): void => {
      if (isBody(node)) return;
      if (ts.isIdentifier(node)) names.add(node.text);
      ts.forEachChild(node, visit);
    };
    nodes.forEach(visit);
    for (const name of names) say(name, text);
  };
  const written = (node: ts.Node | undefined) => (node ? tokensOf(node) : "");
  const visit = (node: ts.Node): void => {
    if (ts.isReturnStatement(node)) {
      const text = `return ${written(node.expression)}`;
      say(RETURNS, text);
      if (node.expression) sayOfNames([node.expression], text);
    } else if (ts.isArrowFunction(node) && !ts.isBlock(node.body)) {
      const text = `=> ${written(node.body)}`;
      say(RETURNS, text);
      sayOfNames([node.body], text);
    } else if (ts.isVariableDeclaration(node) && node.initializer)
      sayOfNames(
        [node.name, node.initializer],
        `${written(node.name)} = ${written(node.initializer)}`,
      );
    else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    )
      // The write itself is compared elsewhere; here, what its names stand for.
      sayOfNames([node.left, node.right], written(node));
    if (ts.isFunctionLike(node)) say(RETURNS, functionStart(node));
    const declared = declaredIn(node);
    for (const [name, how] of declared) say(name, `{ ${how}`);
    ts.forEachChild(node, visit);
    for (const name of declared.keys()) say(name, "}");
    if (ts.isFunctionLike(node)) say(RETURNS, "}");
  };
  // With its function: the scope of its parameters and its implicit return.
  visit(body.parent);
  return items;
}
/** A function as a lookup takes it: whether its end is reached, and whether it
 * is a generator or async. */
const functionStart = (node: ts.SignatureDeclaration): string =>
  [
    "{",
    node.flags & ts.NodeFlags.HasImplicitReturn,
    ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Async,
    "asteriskToken" in node && !!node.asteriskToken,
  ].join(" ");
/** The names a node's scope declares, each with what it is. */
function declaredIn(node: ts.Node): ReadonlyMap<string, string> {
  const { locals } = node as {
    locals?: ReadonlyMap<ts.__String, ts.Symbol>;
  };
  const found = new Map<string, string>();
  for (const [name, { flags, declarations = [] }] of locals ?? [])
    found.set(
      ts.unescapeLeadingUnderscores(name),
      [flags, ...declarations.map(({ kind }) => kind)].join(),
    );
  if (
    (ts.isFunctionExpression(node) || ts.isClassExpression(node)) &&
    node.name &&
    !found.has(node.name.text)
  )
    found.set(node.name.text, "own name");
  return found;
}
/** Whether a node is a function's body in braces: what a lookup takes from it
 * is told where the function stands. */
const isBody = (node: ts.Node): boolean =>
  ts.isBlock(node) && ts.isFunctionLike(node.parent);
/** The tree as well as the tokens, without comments and functions' bodies. */
function tokensOf(root: ts.Node): string {
  const source = root.getSourceFile();
  const parts: (number | string)[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isJSDoc(node)) return;
    if (isBody(node)) {
      parts.push("{}");
      return;
    }
    const children = node.getChildren(source);
    parts.push(node.kind, children.length);
    if (children.length === 0) parts.push(node.getText(source));
    else children.forEach(visit);
  };
  visit(root);
  return JSON.stringify(parts);
}
