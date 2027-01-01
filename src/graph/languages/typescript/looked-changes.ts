// SPDX-License-Identifier: MIT
// What an edit changed inside bodies of what lookups noted (looked-bodies.ts).
// Each thing is said where it stands and whole: of a function's body only what
// it returns is left. Two functions or two names that change places are then
// another text, wherever a lookup can come to them.
import ts from "typescript";
import { bodiesWithin } from "./function-bodies.js";
import { OUTSIDE, RETURNS } from "./looked-bodies.js";
import { returnedBy, writingNodes } from "./object-producers.js";
import { valueAssigned, writeKind } from "./written-to.js";

/** For each body, what changed there of what a lookup can rest on; and outside,
 * the variables of the module that bodies write to otherwise. */
export type ChangedItems = ReadonlyMap<number, ReadonlySet<string>>;
/** The bodies are the same ones in the two texts, and both texts are bound. */
export function changedItems(
  before: ts.SourceFile,
  after: ts.SourceFile,
): ChangedItems {
  const [was, now] = [bodiesWithin(before), bodiesWithin(after)];
  const [writes, writesNow] = [writesOf(before, was), writesOf(after, now)];
  const changed = new Map<number, Set<string>>();
  // Many names stand in one text: each text is said, and compared, by a number.
  const known = new Map<string, number>();
  const numberOf = (text: string) => {
    let number = known.get(text);
    if (number === undefined) known.set(text, (number = known.size));
    return number;
  };
  for (const [at, body] of was.entries()) {
    const other = now[at]!;
    if (body.getText(before) === other.getText(after)) continue;
    for (const name of differing(
      writtenOutside(writes[at]!),
      writtenOutside(writesNow[at]!),
    ))
      changed.set(OUTSIDE, (changed.get(OUTSIDE) ?? new Set()).add(name));
    const [left, right] = [
      itemsOf(body, writes[at]!, numberOf),
      itemsOf(other, writesNow[at]!, numberOf),
    ];
    const items = differing(left, right);
    if (items.size) changed.set(at, items);
  }
  return changed;
}

type Said<T> = ReadonlyMap<string, readonly T[]>;
/** The items of which the two do not say the same. */
function differing<T>(left: Said<T>, right: Said<T>): Set<string> {
  const items = new Set<string>();
  for (const item of new Set([...left.keys(), ...right.keys()])) {
    const [old, own] = [left.get(item) ?? [], right.get(item) ?? []];
    if (old.length !== own.length || old.some((text, i) => text !== own[i]))
      items.add(item);
  }
  return items;
}
/** What is written to each variable of the module, in order. */
function writtenOutside(writes: ReadonlySet<ts.Node>): Said<string> {
  const said = new Map<string, string[]>();
  for (const name of writes) {
    if (!ts.isIdentifier(name) || !ts.isSourceFile(scopeOf(name))) continue;
    const value = valueAssigned(name);
    const text = value ? asRead(value) : "";
    said.set(name.text, [...(said.get(name.text) ?? []), text]);
  }
  return said;
}
/** The nearest scope that declares a name, or the file. */
function scopeOf(name: ts.Identifier): ts.Node {
  let at: ts.Node & { locals?: ReadonlyMap<ts.__String, unknown> } = name;
  while (!ts.isSourceFile(at) && !at.locals?.has(name.escapedText))
    at = at.parent;
  return at;
}

/** The writes in each of a file's bodies. */
function writesOf(
  file: ts.SourceFile,
  bodies: readonly ts.Block[],
): ReadonlySet<ts.Node>[] {
  const writes = bodies.map(() => new Set<ts.Node>());
  let at = 0;
  // Both stand in the order of the text.
  for (const node of writingNodes(file, writeKind)) {
    while (at < bodies.length && bodies[at]!.end <= node.pos) at++;
    const body = bodies[at];
    if (body && node.pos >= body.pos && node.end <= body.end)
      writes[at]!.add(node);
  }
  return writes;
}

/**
 * What a body says of each item, in order, each text by its number. Of a name: each scope that declares
 * it, with the declaration, from its start to its end; and between them every
 * value given, every return and every write that names it, so that which
 * variable each of these means is told too. All of it with what it stands in:
 * what is in a function goes with the function's name, and with what the value
 * is for that the function stands in.
 */
function itemsOf(
  body: ts.Block,
  writes: ReadonlySet<ts.Node>,
  numberOf: (text: string) => number,
): ReadonlyMap<string, readonly number[]> {
  const items = new Map<string, number[]>();
  const say = (item: string, text: number) => {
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
    const text = numberOf(`${within}: ${asRead(node)}`);
    for (const name of names) say(name, text);
  };
  // What a lookup comes to from outside: what the function returns, what is
  // written to, and what a variable that is not the body's own is given.
  for (const node of [body.parent, ...writes])
    say(
      RETURNS,
      numberOf(asRead(ts.isIdentifier(node) ? givenOutside(node, body) : node)),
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
    for (const [name, how] of declared)
      for (const text of [`${within}{`, ...how]) say(name, numberOf(text));
    const named = nameOf(node);
    // A function without a name goes with what its value is for: two that are
    // run in place can change that alone, and keep their order.
    const inside = [
      within,
      ...(named ? [asRead(named)] : []),
      ...(isFollowed ? [isWrite ? "write" : ts.SyntaxKind[node.kind]] : []),
    ].join("/");
    ts.forEachChild(node, (child) => visit(child, inside));
    for (const name of declared.keys()) say(name, numberOf("}"));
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
    : ts.isPropertyAccessExpression(node)
      ? undefined
      : (node as ts.NamedDeclaration).name;
const isAssignment = (node: ts.Node): boolean =>
  ts.isBinaryExpression(node) &&
  node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
  node.operatorToken.kind <= ts.SyntaxKind.LastAssignment;

/** The names a node's scope declares, each with its declarations. */
function declaredIn(node: ts.Node): ReadonlyMap<string, readonly string[]> {
  const { locals } = node as {
    locals?: ReadonlyMap<ts.__String, ts.Symbol>;
  };
  const found = new Map<string, readonly string[]>();
  /** A pattern stands whole under each of its names. */
  const read = new Map<ts.Node, string>();
  const declarationAsRead = (declaration: ts.Declaration) => {
    const whole = ts.isBindingElement(declaration)
      ? ts.walkUpBindingElementsAndPatterns(declaration)
      : declaration;
    let text = read.get(whole);
    if (text === undefined) read.set(whole, (text = inItsStatement(whole)));
    return text;
  };
  for (const [name, { flags, declarations = [] }] of locals ?? [])
    found.set(ts.unescapeLeadingUnderscores(name), [
      String(flags),
      ...declarations.map(declarationAsRead),
    ]);
  if (
    (ts.isFunctionExpression(node) || ts.isClassExpression(node)) &&
    node.name &&
    !found.has(node.name.text)
  )
    found.set(node.name.text, [asRead(node)]);
  return found;
}
/** A declaration with its statement's part of it: `const` or not, and which
 * parameter. */
function inItsStatement(declaration: ts.Declaration): string {
  const { parent } = declaration;
  return JSON.stringify([
    parent.kind,
    ts.isVariableDeclarationList(parent) &&
      parent.flags & ts.NodeFlags.BlockScoped,
    ts.isFunctionLike(parent) &&
      parent.parameters.indexOf(declaration as ts.ParameterDeclaration),
    asRead(declaration),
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
