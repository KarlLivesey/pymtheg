// SPDX-License-Identifier: MIT
// What an edit changed inside bodies of what lookups noted (looked-bodies.ts).
// Each thing is said where it stands and whole: of a function's body only what
// it returns is left. Two functions or two names that change places are then
// another text, wherever a lookup can come to them.
import ts from "typescript";
import { bodiesWithin } from "./function-bodies.js";
import { RETURNS } from "./looked-bodies.js";
import { returnedBy, writingNodes } from "./object-producers.js";
import { valueAssigned, writeKind } from "./written-to.js";

/** For each body, what changed there of what a lookup can rest on. */
export type ChangedItems = ReadonlyMap<number, ReadonlySet<string>>;
/** Of the bodies that changed (`changedBodies`), or of all where that is not
 * known: they are the same ones in the two texts, and both texts are bound. */
export function changedItems(
  before: ts.SourceFile,
  after: ts.SourceFile,
  numbers?: ReadonlySet<number>,
): ChangedItems {
  const [was, now] = [bodiesWithin(before), bodiesWithin(after)];
  const changed = new Map<number, ReadonlySet<string>>();
  for (const at of numbers ?? was.keys()) {
    const [left, right] = [itemsOf(was[at]!), itemsOf(now[at]!)];
    const items = new Set<string>();
    for (const item of new Set([...left.keys(), ...right.keys()])) {
      const [old, own] = [left.get(item) ?? [], right.get(item) ?? []];
      if (old.length !== own.length || old.some((text, i) => text !== own[i]))
        items.add(item);
    }
    if (items.size) changed.set(at, items);
  }
  return changed;
}

/**
 * What a body says of each item, in order. Of a name: each scope that declares
 * it, with the declaration, from its start to its end; and between them every
 * value given, every return and every write that names it, so that which
 * variable each of these means is told too. All of it with what it stands in:
 * what is in a function goes with the function's name, and with what the value
 * is for that the function stands in.
 */
function itemsOf(body: ts.Block): ReadonlyMap<string, readonly string[]> {
  const items = new Map<string, string[]>();
  const say = (item: string, text: string) => {
    const said = items.get(item);
    if (said) said.push(text);
    else items.set(item, [text]);
  };
  /** What a lookup can come to, under every name in it. `within`: what
   * it stands in. */
  const sayOfNames = (node: ts.Node, within: string) => {
    const names = new Set<string>();
    const visit = (at: ts.Node): void => {
      if (isBody(at)) return;
      if (ts.isIdentifier(at)) names.add(at.text);
      ts.forEachChild(at, visit);
    };
    visit(node);
    const text = `${within}: ${asRead(node)}`;
    for (const name of names) say(name, text);
  };
  // What a lookup comes to from outside: what the function returns, what is
  // written to, and what a variable that is not the body's own is given.
  const writes = new Set(
    writingNodes(body.getSourceFile(), writeKind).filter(
      (node) => node.pos >= body.pos && node.end <= body.end,
    ),
  );
  for (const node of [body.parent, ...writes])
    say(
      RETURNS,
      asRead(ts.isIdentifier(node) ? givenOutside(node, body) : node),
    );
  const visit = (node: ts.Node, within: string): void => {
    const isWrite = writes.has(node);
    const isFollowed =
      isWrite ||
      isAssignment(node) ||
      ts.isVariableDeclaration(node) ||
      (ts.isReturnStatement(node) && !!node.expression) ||
      (ts.isArrowFunction(node.parent) && node.parent.body === node);
    if (isFollowed) sayOfNames(node, within);
    const declared = declaredIn(node);
    for (const [name, how] of declared) say(name, `${within}{ ${how}`);
    const named = nameOf(node);
    // A function without a name goes with what its value is for: two that are
    // run in place can change that alone, and keep their order.
    const inside = [
      within,
      ...(named ? [asRead(named)] : []),
      ...(isFollowed ? [isWrite ? "write" : ts.SyntaxKind[node.kind]] : []),
    ].join("/");
    ts.forEachChild(node, (child) => visit(child, inside));
    for (const name of declared.keys()) say(name, "}");
  };
  // With its function: the scope of its parameters.
  visit(body.parent, "");
  return items;
}
/** A name that is written to, with the value where it is not declared in the
 * body: nobody who asks for it need have read a name there. */
function givenOutside(name: ts.Identifier, body: ts.Block): ts.Node {
  let at: ts.Node & { locals?: ReadonlyMap<ts.__String, unknown> } = name;
  while (at !== body.parent && !at.locals?.has(name.escapedText))
    at = at.parent;
  return at.locals?.has(name.escapedText)
    ? name
    : (valueAssigned(name) ?? name);
}
/** What a lookup calls a node by: a declaration's name, or what it is
 * assigned to. */
const nameOf = (node: ts.Node): ts.Node | undefined =>
  isAssignment(node)
    ? (node as ts.BinaryExpression).left
    : (node as ts.NamedDeclaration).name;
const isAssignment = (node: ts.Node): boolean =>
  ts.isBinaryExpression(node) &&
  node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
  node.operatorToken.kind <= ts.SyntaxKind.LastAssignment;

/** The names a node's scope declares, each with its declarations. */
function declaredIn(node: ts.Node): ReadonlyMap<string, string> {
  const { locals } = node as {
    locals?: ReadonlyMap<ts.__String, ts.Symbol>;
  };
  const found = new Map<string, string>();
  for (const [name, { flags, declarations = [] }] of locals ?? [])
    found.set(
      ts.unescapeLeadingUnderscores(name),
      [flags, ...declarations.map(declarationAsRead)].join(" "),
    );
  if (
    (ts.isFunctionExpression(node) || ts.isClassExpression(node)) &&
    node.name &&
    !found.has(node.name.text)
  )
    found.set(node.name.text, asRead(node));
  return found;
}
/** A declaration with the statement's part of it: `const` or not, and the whole
 * pattern a name is taken from. */
function declarationAsRead(declaration: ts.Declaration): string {
  const whole = ts.isBindingElement(declaration)
    ? ts.walkUpBindingElementsAndPatterns(declaration)
    : declaration;
  const { parent } = whole;
  return JSON.stringify([
    parent.kind,
    ts.isVariableDeclarationList(parent) &&
      parent.flags & ts.NodeFlags.BlockScoped,
    ts.isFunctionLike(parent) &&
      parent.parameters.indexOf(whole as ts.ParameterDeclaration),
    asRead(whole),
  ]);
}

/** Whether a node is a function's body in braces. */
const isBody = (node: ts.Node): node is ts.Block =>
  ts.isBlock(node) && ts.isFunctionLike(node.parent);
/** A node as a lookup reads it: the tree and its tokens without comments, and
 * in place of a function's body what the lookup takes for its values. */
function asRead(root: ts.Node): string {
  const source = root.getSourceFile();
  const parts: (number | string)[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isJSDoc(node)) return;
    if (isBody(node)) {
      parts.push("{");
      for (const value of returnedBy(node))
        if (value) visit(value);
        else parts.push("ends");
      parts.push("}");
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
