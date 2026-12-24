// SPDX-License-Identifier: MIT
// One file's side of the values its calls hand over (handed-facts.ts): what
// it passes to functions with an untyped parameter, how else it uses those
// functions, what its own ones return, and the values its open calls rest on.
// Only this file's syntax is described: of another file nothing is taken but
// what its declarations say, so an edit there that keeps those changes
// nothing here.
import ts from "typescript";
import type { Json } from "../../types.js";
import { wordsOf } from "../../words.js";
import type { ExtractionState, Extraction } from "./extract-context.js";
import { isCompilerAssertion } from "./analysis-common.js";
import { CheckerLimit, syntax } from "./extract-context.js";
import {
  factKey,
  LEADS_KEY,
  OPEN_KEY,
  UNREAD_KEY,
  writtenFacts,
  type HandedFacts,
  type KeyedFacts,
  type Place,
  type Value,
} from "./handed-facts.js";
import { identifiersNamed } from "./identifier-index.js";
import { isStackLimit } from "./nesting-limit.js";
import { argumentParameters } from "./parameter-syntax.js";
import { importedNames } from "./handed-imports.js";
import { wholeModules, type Found } from "./handed-modules.js";
import { isAsked, isImporting, localValue } from "./handed-names.js";
import { typesHandedOver } from "./handed-types.js";
import { fromVirtual } from "./project.js";
import { restoreNames } from "./rename.js";
import { anchorOf, enclosingAnchor, keyOf } from "./symbols.js";
import { isInLeftOut } from "./symbols-walk.js";

type Callable =
  | ts.FunctionDeclaration
  | ts.ArrowFunction
  | ts.FunctionExpression;
/** A function by name whose untyped parameters its calls settle. */
export interface Settled {
  place: Place;
  node: Callable;
  /** Which of its parameters are untyped. */
  untyped: boolean[];
}
/** A call without an answer, noted as its link is written. */
export interface OpenCall {
  link: number;
  /** What the member is called on, or the called value itself. */
  value: ts.Expression;
  member: string | null;
  /** The checker found the value itself untyped. */
  untyped: boolean;
}
const unbracketed = (expression: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(expression)
    ? unbracketed(expression.expression)
    : expression;
const plain = (expression: ts.Expression): ts.Expression => {
  let at = expression;
  for (;;)
    if (
      ts.isParenthesizedExpression(at) ||
      ts.isNonNullExpression(at) ||
      ts.isSatisfiesExpression(at) ||
      ((ts.isAsExpression(at) || ts.isTypeAssertionExpression(at)) &&
        at.type.kind === ts.SyntaxKind.AnyKeyword)
    )
      at = at.expression;
    else return at;
};
const functionOf = (node: ts.Node | undefined): Callable | undefined => {
  if (!node) return undefined;
  if (ts.isFunctionDeclaration(node)) return node.body ? node : undefined;
  if (
    !ts.isVariableDeclaration(node) ||
    node.type ||
    !node.initializer ||
    !(ts.getCombinedNodeFlags(node) & ts.NodeFlags.Const)
  )
    return undefined;
  const value = plain(node.initializer);
  return ts.isArrowFunction(value) || ts.isFunctionExpression(value)
    ? value
    : undefined;
};
/** An object literal kept in a constant or exported as the default. */
const objectOf = (
  node: ts.Node | undefined,
): ts.ObjectLiteralExpression | undefined => {
  const value =
    node &&
    (ts.isVariableDeclaration(node)
      ? ts.getCombinedNodeFlags(node) & ts.NodeFlags.Const
        ? node.initializer
        : undefined
      : ts.isExportAssignment(node)
        ? node.expression
        : // `module.exports = { … }`
          ts.isBinaryExpression(node)
          ? node.right
          : undefined);
  const literal = value && plain(value);
  return literal && ts.isObjectLiteralExpression(literal) ? literal : undefined;
};

/** In `RenameContext.skip`: these facts, that the checker could not give. */
const FACTS = "facts";
/** What a file hands over (`HandedFacts`). Where the compiler gives up over
 * these questions the file keeps its links, and says that it is not read. */
export function handedFacts(state: ExtractionState): { [key: string]: Json } {
  const { context, file } = state;
  if (context.skip.has(FACTS))
    return { keyed: { [UNREAD_KEY]: { names: wordsOf(file.text).sort() } } };
  try {
    return factsOf(state);
  } catch (error) {
    if (isStackLimit(error) || isCompilerAssertion(error))
      throw new CheckerLimit(FACTS);
    throw error;
  }
}
function factsOf(state: ExtractionState): { [key: string]: Json } {
  const ex = state as Extraction;
  const { askedNames, checker, context, file, loads, openCalls, program } =
    state;

  const types = typesHandedOver(ex);
  const facts: HandedFacts = { values: [], types: [], units: [], open: [] };
  const keyed = new Map<string, KeyedFacts>();
  const about = (place: Place): KeyedFacts => {
    const key = factKey(place);
    let known = keyed.get(key);
    if (!known) keyed.set(key, (known = {}));
    return known;
  };
  /** The symbol something is in: past code that is left out (minified.ts). */
  const within = (node: ts.Node) => {
    let anchor = enclosingAnchor(node);
    while (isInLeftOut(anchor)) anchor = enclosingAnchor(anchor);
    return keyOf(anchor);
  };
  const isAny = (node: ts.Node) =>
    !!(checker.getTypeAtLocation(node).flags & ts.TypeFlags.Any);

  // ----- functions and objects that hold them -----
  const settled = new Map<ts.Node, Settled | null>();
  function settledOf(declaration: ts.Node | undefined): Settled | undefined {
    if (!declaration || !isAsked(declaration)) return undefined;
    const known = settled.get(declaration);
    if (known !== undefined) return known ?? undefined;
    settled.set(declaration, null);
    const node = functionOf(declaration);
    const anchor = node && anchorOf(declaration);
    const place = anchor && placeAt(anchor);
    if (!node || !place) return undefined;
    const untyped = argumentParameters(node).map(
      (parameter) =>
        !parameter.dotDotDotToken &&
        (ts.isIdentifier(parameter.name)
          ? isAny(parameter.name)
          : !parameter.type && !ts.getJSDocType(parameter)),
    );
    if (!untyped.includes(true)) return undefined;
    const found = { place, node, untyped };
    settled.set(declaration, found);
    return found;
  }
  function placeAt(anchor: ts.Node): Place | undefined {
    const source = anchor.getSourceFile();
    const at = fromVirtual(source.fileName);
    return at !== undefined &&
      !source.isDeclarationFile &&
      ex.inCheckout(anchor as ts.Declaration) &&
      !isInLeftOut(anchor)
      ? [at, keyOf(anchor)]
      : undefined;
  }
  /** What a name declares, through imports. */
  function declarationOf(name: ts.Node): ts.Declaration | undefined {
    const { parent } = name;
    let symbol = ts.isShorthandPropertyAssignment(parent)
      ? checker.getShorthandAssignmentValueSymbol(parent)
      : ts.isExportSpecifier(parent)
        ? checker.getExportSpecifierLocalTargetSymbol(parent)
        : checker.getSymbolAtLocation(name);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    const declarations = symbol?.declarations;
    return declarations?.length === 1 ? declarations[0] : undefined;
  }
  /** The place of an object that holds functions by name. */
  function holderAt(declaration: ts.Node | undefined): Place | undefined {
    const literal = objectOf(declaration);
    const anchor = literal && anchorOf(declaration!);
    return anchor && placeAt(anchor);
  }

  // ----- values -----
  /** Without a type: the checker need not be asked again. */
  const untypedValues = new Set<ts.Expression>(
    openCalls.flatMap(({ value, untyped }) =>
      untyped ? [unbracketed(value)] : [],
    ),
  );
  const places = new Map<ts.Node, number>();
  /** Each value once: a thousand calls with a new X hand over one. */
  const known = new Map<string, number>();
  function add(value: Value): number {
    const text = JSON.stringify(value);
    const same = known.get(text);
    if (same !== undefined) return same;
    const at = facts.values.push(value) - 1;
    known.set(text, at);
    return at;
  }
  const unknown = (why: string): Value => ["unknown", why];
  /** The place of a value. One that rests on itself (`x = x.next`) finds its
   * own place taken: the join goes round until nothing new comes. */
  function valueAt(node: ts.Node, describe: () => Value): number {
    const before = places.get(node);
    if (before !== undefined) return before;
    const at = facts.values.push(["unknown", ""]) - 1;
    places.set(node, at);
    const value = describe();
    facts.values[at] = value;
    const text = JSON.stringify(value);
    const same = known.get(text);
    if (same === undefined) {
      known.set(text, at);
      return at;
    }
    // Nothing can rest on the place where nothing was described after it.
    if (at === facts.values.length - 1) facts.values.pop();
    places.set(node, same);
    return same;
  }
  function valueOf(expression: ts.Expression): number {
    const node = plain(expression);
    return valueAt(node, () => described(node));
  }
  function described(node: ts.Expression): Value {
    if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
      const name = ts.isIdentifier(node) ? node : node.name;
      const declaration = declarationOf(name);
      const anchor = functionOf(declaration) && anchorOf(declaration!);
      const place = anchor && placeAt(anchor);
      if (place) return ["function", ...place];
    }
    if (!untypedValues.has(node)) {
      const type = literalType(node) ?? checker.getTypeAtLocation(node);
      if (!(type.flags & ts.TypeFlags.Any))
        // Which one it is can change with a file read before (merged-overloads.ts).
        return ex.unordered(node)
          ? unknown("a type that rests on the order types are met in")
          : typed(type, node);
    }
    if (ts.isIdentifier(node)) return declared(declarationOf(node));
    if (ts.isPropertyAccessExpression(node))
      return ["member", valueOf(node.expression), node.name.text];
    if (ts.isElementAccessExpression(node))
      return ts.isStringLiteralLike(node.argumentExpression)
        ? ["member", valueOf(node.expression), node.argumentExpression.text]
        : unknown("a member by a computed key");
    if (ts.isCallExpression(node)) return result(node);
    if (ts.isConditionalExpression(node))
      return ["any of", [valueOf(node.whenTrue), valueOf(node.whenFalse)]];
    if (ts.isBinaryExpression(node))
      switch (node.operatorToken.kind) {
        case ts.SyntaxKind.BarBarToken:
        case ts.SyntaxKind.QuestionQuestionToken:
          return ["any of", [valueOf(node.left), valueOf(node.right)]];
        case ts.SyntaxKind.AmpersandAmpersandToken:
        case ts.SyntaxKind.EqualsToken:
        case ts.SyntaxKind.CommaToken:
          return ["any of", [valueOf(node.right)]];
      }
    return unknown("an expression that is not followed");
  }
  /** The type of a written text, number or truth value. */
  function literalType(node: ts.Expression): ts.Type | undefined {
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node))
      return checker.getStringType();
    if (ts.isNumericLiteral(node)) return checker.getNumberType();
    return node.kind === ts.SyntaxKind.TrueKeyword ||
      node.kind === ts.SyntaxKind.FalseKeyword
      ? checker.getBooleanType()
      : undefined;
  }
  function result(call: ts.CallExpression): Value {
    if (call.expression.kind === ts.SyntaxKind.ImportKeyword)
      return unknown("a module loaded at run time");
    const given = call.arguments.some(ts.isSpreadElement)
      ? -1
      : call.arguments.length;
    // What a member gives is known from the type it is read from.
    const callee = plain(call.expression);
    const called = ts.isPropertyAccessExpression(callee)
      ? add(["member", valueOf(callee.expression), callee.name.text])
      : valueOf(callee);
    return ["result", called, given];
  }
  /** What a name of this file stands for. */
  function declared(declaration: ts.Declaration | undefined): Value {
    if (!declaration) return unknown("a name without one declaration");
    if (declaration.getSourceFile() !== file)
      return unknown("an untyped value of another file");
    return ["any of", [valueAt(declaration, () => bound(declaration))]];
  }
  function bound(declaration: ts.Declaration): Value {
    if (ts.isParameter(declaration)) {
      const owner = declaration.parent;
      const holder = ts.isFunctionDeclaration(owner)
        ? owner
        : enclosingConstant(owner);
      const fn = settledOf(holder);
      if (!fn || fn.node !== owner)
        return unknown("a parameter of a function without a name");
      const index = argumentParameters(owner).indexOf(declaration);
      if (!fn.untyped[index]) return unknown("a parameter that takes the rest");
      return assigned(declaration, ["parameter", fn.place[1], index]);
    }
    if (ts.isBindingElement(declaration)) {
      if (declaration.dotDotDotToken) return unknown("the rest of an object");
      const from = declaration.parent;
      if (ts.isArrayBindingPattern(from))
        return unknown("an element of a list");
      const key = declaration.propertyName ?? declaration.name;
      if (!ts.isIdentifier(key) && !ts.isStringLiteralLike(key))
        return unknown("a member by a computed key");
      const owner = from.parent;
      const member: Value = [
        "member",
        ts.isVariableDeclaration(owner) && owner.initializer
          ? valueOf(owner.initializer)
          : valueAt(owner, () => bound(owner)),
        key.text,
      ];
      const values = [add(member)];
      if (declaration.initializer)
        values.push(valueOf(declaration.initializer));
      return assigned(declaration, ["any of", values]);
    }
    if (
      ts.isVariableDeclaration(declaration) &&
      ts.isVariableDeclarationList(declaration.parent) &&
      !ts.isForOfStatement(declaration.parent.parent) &&
      !ts.isForInStatement(declaration.parent.parent)
    ) {
      if (writtenElsewhere(declaration))
        return unknown("a value that other code can set");
      return assigned(declaration, [
        "any of",
        [
          declaration.initializer
            ? valueOf(declaration.initializer)
            : add(["absent"]),
        ],
      ]);
    }
    return unknown("a value that is not followed");
  }
  /** `first`, with what else is written to the name. */
  function assigned(declaration: ts.NamedDeclaration, first: Value): Value {
    const { name } = declaration;
    if (!name || !ts.isIdentifier(name)) return first;
    const values: number[] = [];
    for (const use of identifiersNamed(file, [name.text])) {
      if (use === name || !syntax.getAssignmentTargetKind(use)) continue;
      if (declarationOf(use) !== declaration) continue;
      let target: ts.Node = use;
      while (ts.isParenthesizedExpression(target.parent))
        target = target.parent;
      const write = target.parent;
      values.push(
        ts.isBinaryExpression(write) &&
          write.left === target &&
          write.operatorToken.kind === ts.SyntaxKind.EqualsToken
          ? valueOf(write.right)
          : add(unknown("written by a pattern, a loop or an operator")),
      );
    }
    return values.length ? ["any of", [add(first), ...values]] : first;
  }

  function typed(type: ts.Type, node: ts.Expression): Value {
    const parts = types.partsOf(type);
    if (!parts) return unknown("a type that is not known");
    if (type.flags & ts.TypeFlags.Never) return unknown("no value at all");
    const values = parts.map((part): Value => {
      // The type of a function or an object literal is that of any that looks
      // like it: only the literal itself, or its constant, says which it is.
      const like =
        part.getCallSignatures().length > 0 ||
        (part.symbol?.flags & ts.SymbolFlags.ObjectLiteral &&
          !ts.isObjectLiteralExpression(node) &&
          !(
            ts.isIdentifier(node) &&
            objectOf(declarationOf(node)) === part.symbol.declarations?.[0]
          ));
      return [like ? "like" : "type", types.placeOf(part)];
    });
    if (mayBeAbsent(type, node)) values.push(["absent"]);
    return values.length === 1 ? values[0]! : ["any of", values.map(add)];
  }
  /** Whether a value can be undefined, so that a default stands in for it.
   * Without strict checks the type does not say it. */
  function mayBeAbsent(type: ts.Type, node: ts.Expression): boolean {
    const { strict, strictNullChecks = strict } = program.getCompilerOptions();
    if (strictNullChecks)
      return (type.isUnion() ? type.types : [type]).some(
        ({ flags }) => flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void),
      );
    return !(
      ts.isLiteralExpression(node) ||
      ts.isTemplateExpression(node) ||
      ts.isNewExpression(node) ||
      ts.isObjectLiteralExpression(node) ||
      ts.isArrayLiteralExpression(node) ||
      ts.isFunctionLike(node) ||
      ts.isClassLike(node) ||
      node.kind === ts.SyntaxKind.TrueKeyword ||
      node.kind === ts.SyntaxKind.FalseKeyword ||
      node.kind === ts.SyntaxKind.NullKeyword
    );
  }
  // ----- what this file does with the functions -----
  const modules = wholeModules(ex, (declaration) => {
    const fn = settledOf(declaration);
    const place = fn?.place ?? holderAt(declaration);
    return place && { place, ...(fn && { fn }) };
  });
  /** What a use of a name stands for: past imports, and what an object or a
   * namespace has under it. */
  function usedAt(name: ts.Node): Found | undefined {
    const { parent } = name;
    const symbol = ts.isShorthandPropertyAssignment(parent)
      ? checker.getShorthandAssignmentValueSymbol(parent)
      : ts.isExportSpecifier(parent)
        ? checker.getExportSpecifierLocalTargetSymbol(parent)
        : checker.getSymbolAtLocation(name);
    const thing = modules.thingOf(symbol);
    return thing && "place" in thing ? thing : undefined;
  }
  const { names: imported, leads } = importedNames(ex, modules);
  const watched: ReadonlySet<string> = new Set([...askedNames, ...imported]);
  if (leads.length) keyed.set(LEADS_KEY, { leads });
  for (const load of loads)
    for (const place of modules.loadedBy(load))
      (about(place).uses ??= []).push({
        in: within(load),
        how: "its module is loaded where it runs",
      });
  for (const name of watched.size ? identifiersNamed(file, watched) : []) {
    if (isOwnName(name) || isOrdinary(name)) continue;
    const found = usedAt(name);
    if (!found) {
      for (const place of modules.heldBy(name))
        (about(place).uses ??= []).push({
          in: within(name),
          how: "its module is used as a value",
        });
      continue;
    }
    // What the module exports is told below, with its names.
    if (isImporting(name)) continue;
    if (found.fn) used(name, found.fn);
    else holderUsed(name, found.place);
  }
  /** The expression a use of a name stands in: past brackets, and the
   * branches of `a ? f : g` and `f ?? g`. */
  function standing(name: ts.MemberName): ts.Node {
    let at: ts.Node =
      ts.isPropertyAccessExpression(name.parent) && name.parent.name === name
        ? name.parent
        : name;
    for (;;) {
      const { parent } = at;
      if (
        ts.isParenthesizedExpression(parent) ||
        ts.isNonNullExpression(parent) ||
        ts.isAsExpression(parent) ||
        ts.isSatisfiesExpression(parent) ||
        (ts.isConditionalExpression(parent) && parent.condition !== at) ||
        (ts.isBinaryExpression(parent) &&
          (parent.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
            parent.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken))
      )
        at = parent;
      else return at;
    }
  }
  /** What a call hands to the parameters that are not typed. */
  function given(call: ts.CallExpression, untyped: readonly boolean[]) {
    const spread = call.arguments.findIndex(ts.isSpreadElement);
    return untyped.flatMap((wanted, index) => {
      if (spread >= 0 && index >= spread)
        return [wanted ? add(unknown("spread arguments")) : -1];
      const argument = call.arguments[index];
      return argument ? [wanted ? valueOf(argument) : -1] : [];
    });
  }
  function used(name: ts.Identifier, fn: Settled): void {
    const at = standing(name);
    if (isTypeOnly(at)) return;
    const facts = about(fn.place);
    if (isCallee(at)) {
      const args = given(at.parent, fn.untyped);
      (facts.calls ??= []).push({ in: within(name), args });
      return;
    }
    const kept = keptIn(at);
    if (kept) (about(kept.holder).keeps ??= []).push(fn.place);
    (facts.uses ??= []).push({
      in: within(name),
      how: kept ? "kept in an object" : "used as a value",
      ...kept,
    });
  }
  /** The object a function is kept in under a name, where that object can be
   * followed: a constant's, or what a module exports as a whole. */
  function keptIn(at: ts.Node): { holder: Place; member: string } | undefined {
    const property = ts.isShorthandPropertyAssignment(at.parent)
      ? at.parent
      : ts.isPropertyAssignment(at.parent) && at.parent.initializer === at
        ? at.parent
        : undefined;
    if (!property || !ts.isIdentifier(property.name)) return undefined;
    const literal = property.parent;
    let holder: ts.Node = literal.parent;
    while (ts.isExpression(holder) && plain(holder) === literal)
      holder = holder.parent;
    if (objectOf(holder) !== literal) return undefined;
    const place = holderAt(holder);
    // Its own functions can call one another through `this`.
    return place && !usesThis(literal)
      ? { holder: place, member: property.name.text }
      : undefined;
  }
  /** An object that holds functions is followed while its members are read by
   * name. What a member is, its own file says. */
  function holderUsed(name: ts.Identifier, holder: Place): void {
    const at = standing(name);
    if (isTypeOnly(at)) return;
    const note = (how: string, member?: string) =>
      (about(holder).uses ??= []).push({
        in: within(name),
        how,
        ...(member !== undefined && { member }),
      });
    const access = at.parent;
    if (
      !ts.isPropertyAccessExpression(access) ||
      access.expression !== at ||
      syntax.getAssignmentTargetKind(access)
    )
      return void note("its object is used as a value");
    const member = access.name.text;
    const signatures = checker.getTypeAtLocation(access).getCallSignatures();
    const untyped = signatures[0]?.parameters.map(
      (parameter) =>
        !!(checker.getTypeOfSymbol(parameter).flags & ts.TypeFlags.Any),
    );
    if (!untyped?.includes(true)) return;
    const used = standing(access.name);
    if (isTypeOnly(used)) return;
    if (!isCallee(used)) return void note("used as a value", member);
    (about(holder).calls ??= []).push({
      in: within(name),
      args: given(used.parent, untyped),
      member,
    });
  }
  // ----- what this file has itself -----
  const module = checker.getSymbolAtLocation(file);
  const exported =
    module && modules.namesIn(module).size ? modules.exportedOf(module) : [];
  // An import of a CommonJS module as its default gives all it exports.
  const { commonJsModuleIndicator, externalModuleIndicator } =
    file as unknown as Record<string, unknown>;
  const whole = commonJsModuleIndicator && !externalModuleIndicator;
  for (const [name, place] of exported) {
    const shows = (about(place).shows ??= []);
    const written = restoreNames(name, context.fresh);
    for (const one of whole ? [written, "default"] : [written])
      if (!shows.includes(one)) shows.push(one);
  }
  const declarations = [
    ...identifiersNamed(file, askedNames)
      .filter(
        (name) =>
          ts.getNameOfDeclaration(name.parent as ts.Declaration) === name,
      )
      .map(({ parent }) => parent),
    // `export default function (plugin) { … }`
    ...file.statements.filter(
      (statement) => ts.isFunctionDeclaration(statement) && !statement.name,
    ),
  ];
  for (const declaration of declarations) {
    const fn = settledOf(declaration);
    if (!fn) continue;
    if (!module && !ts.findAncestor(declaration.parent, ts.isFunctionLike))
      (about(fn.place).uses ??= []).push({
        in: keyOf(file),
        how: "a function of a script, which any script can call",
      });
    const returns = returned(fn.node);
    about(fn.place).own = {
      defaults: argumentParameters(fn.node).map(({ initializer }, index) =>
        initializer && fn.untyped[index] ? valueOf(initializer) : null,
      ),
      ...(returns && { returns }),
    };
  }
  /** Whether a value starts at a name of this file, or at a function: what
   * another file or the environment gives without one is not followed. */
  function canFollow(expression: ts.Expression): boolean {
    let at = plain(expression);
    while (
      ts.isCallExpression(at) ||
      ts.isPropertyAccessExpression(at) ||
      ts.isElementAccessExpression(at)
    )
      at = plain(at.expression);
    if (!ts.isIdentifier(at) || watched.has(at.text)) return true;
    const local = localValue(at);
    return !!local && !(local.flags & ts.SymbolFlags.Alias);
  }
  /** What a function gives, where its calls have no type of their own;
   * undefined where the type says it, or leaves it to the call. */
  function returned(fn: Callable): number[] | undefined {
    const signature = checker.getSignatureFromDeclaration(fn);
    if (!signature || !(signature.getReturnType().flags & ts.TypeFlags.Any))
      return undefined;
    if (
      fn.asteriskToken ||
      ts.getCombinedModifierFlags(fn) & ts.ModifierFlags.Async
    )
      return [add(unknown("what an async function gives"))];
    if (!ts.isBlock(fn.body!)) return [valueOf(fn.body!)];
    const values: number[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isReturnStatement(node)) {
        if (node.expression) values.push(valueOf(node.expression));
      } else if (!ts.isFunctionLike(node) && !ts.isClassLike(node))
        ts.forEachChild(node, visit);
    };
    visit(fn.body);
    return values;
  }
  const shown = exported.length ? context.shown() : undefined;
  if (shown)
    for (const [, place] of exported)
      (about(place).uses ??= []).push({
        in: keyOf(file),
        how:
          shown === "entry"
            ? "shown by the package"
            : "exported by a package whose entry is not known",
      });

  for (const { link, value, member } of openCalls) {
    if (!canFollow(value)) continue;
    const at = valueOf(value);
    if (followed(facts.values, at)) facts.open.push([link, at, member]);
  }
  for (const [, , ...rest] of resultsOf(facts.values))
    about(rest as unknown as Place).result = true;
  // Every type is known now: members say which of them they give.
  Object.assign(facts, types.described());
  const entries = [...keyed].sort(([a], [b]) => (a < b ? -1 : 1));
  if (facts.open.length) entries.push([OPEN_KEY, {}]);
  if (!entries.length) return {};
  return {
    handed: writtenFacts(facts),
    keyed: Object.fromEntries(entries) as unknown as Json,
  };
}

/** A name that stands for nothing declared elsewhere: a declaration's own,
 * or a member of `this`. */
function isOwnName(name: ts.Identifier): boolean {
  const { parent } = name;
  return ts.isPropertyAccessExpression(parent)
    ? parent.name === name &&
        parent.expression.kind === ts.SyntaxKind.ThisKeyword
    : (parent as ts.NamedDeclaration).name === name &&
        !ts.isShorthandPropertyAssignment(parent) &&
        !isImporting(name);
}
/** Whether the scopes around a name show that it is neither imported nor such
 * a function, nor an object that can hold one. */
function isOrdinary(name: ts.Identifier): boolean {
  const { parent } = name;
  if (ts.isPropertyAccessExpression(parent) && parent.name === name)
    return false;
  const local = localValue(name);
  // `const all = require("…")` is an import in a JavaScript file.
  if (!local || local.flags & ts.SymbolFlags.Alias) return false;
  return !!local.declarations?.every(
    (declaration) =>
      ts.isParameter(declaration) ||
      ts.isBindingElement(declaration) ||
      (ts.isVariableDeclaration(declaration) &&
        !functionOf(declaration) &&
        !objectOf(declaration)),
  );
}
/** Whether a variable has a value this file does not give it: one that is only
 * declared here, or one that is not constant and that other files can name
 * without an import, as a script's or a namespace's. */
function writtenElsewhere(declaration: ts.VariableDeclaration): boolean {
  if (ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Ambient)
    return true;
  if (ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) return false;
  const statement = declaration.parent.parent;
  if (!ts.isVariableStatement(statement)) return false;
  if (ts.isModuleBlock(statement.parent))
    return !!statement.modifiers?.some(
      ({ kind }) => kind === ts.SyntaxKind.ExportKeyword,
    );
  return (
    ts.isSourceFile(statement.parent) &&
    !ts.isExternalModule(statement.parent) &&
    !(statement.parent as { commonJsModuleIndicator?: unknown })
      .commonJsModuleIndicator
  );
}
const isCallee = (
  at: ts.Node,
): at is ts.Expression & { parent: ts.CallExpression } =>
  ts.isCallExpression(at.parent) && at.parent.expression === at;
const isTypeOnly = ({ parent }: ts.Node) =>
  ts.isTypeOfExpression(parent) || ts.isTypeQueryNode(parent);
/** Whether an object's functions can use it as `this`. */
function usesThis(node: ts.Node): boolean {
  if (node.kind === ts.SyntaxKind.ThisKeyword) return true;
  if (ts.isClassLike(node)) return false;
  return !!ts.forEachChild(node, usesThis);
}
/** The constant whose initializer a function is. */
function enclosingConstant(fn: ts.Node): ts.VariableDeclaration | undefined {
  let at = fn;
  while (ts.isParenthesizedExpression(at.parent)) at = at.parent;
  return ts.isVariableDeclaration(at.parent) ? at.parent : undefined;
}
/** Whether a value rests on anything but what is not known. */
function followed(values: readonly Value[], at: number): boolean {
  const seen = new Set<number>();
  const visit = (index: number): boolean => {
    if (seen.has(index)) return false;
    seen.add(index);
    const value = values[index]!;
    switch (value[0]) {
      case "absent":
      case "unknown":
        return false;
      case "any of":
        return value[1].some(visit);
      case "member":
      case "result":
        return visit(value[1]);
      default:
        return true;
    }
  };
  return visit(at);
}
/** The functions whose results a file's values rest on. */
function resultsOf(values: readonly Value[]) {
  return values.flatMap((value) => {
    if (value[0] !== "result") return [];
    const called = values[value[1]]!;
    return called[0] === "function" ? [called] : [];
  });
}
