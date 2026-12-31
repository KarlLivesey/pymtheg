// SPDX-License-Identifier: MIT
// One file's side of the values its calls hand over (handed-facts.ts): what
// it passes to functions with an untyped parameter, how else it uses those
// functions, what its own ones return, and the values its open calls rest on.
// Only this file's syntax is described: of another file nothing is taken but
// what its declarations say, so an edit there that keeps those changes
// nothing here.
import { writeKind } from "./written-to.js";
import ts from "typescript";
import type { Json } from "../../types.js";
import type { ExtractionState, Extraction } from "./extract-context.js";
import { isCompilerAssertion } from "./analysis-common.js";
import { CheckerLimit } from "./extract-context.js";
import { exportedNames } from "./entry-exports.js";
import {
  exportPlace,
  factKey,
  reaches,
  OPEN_KEY,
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
  /** The value is a name imported from a package whose entry is not there. */
  entry: boolean;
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
/** The values that an expression is one of, where it chooses. */
const armsOf = (node: ts.Expression): ts.Expression[] | undefined =>
  ts.isConditionalExpression(node)
    ? [node.whenTrue, node.whenFalse]
    : ts.isBinaryExpression(node) &&
        (node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
          node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
      ? [node.left, node.right]
      : undefined;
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

const UNKNOWN: Value = ["unknown"];

/** In `RenameContext.skip`: these facts, that the checker could not give. */
const FACTS = "facts";
/** What a file hands over (`HandedFacts`). Where the compiler gives up over
 * these questions the file keeps its links, and says that it is not read. */
export function handedFacts(state: ExtractionState): { [key: string]: Json } {
  const { context } = state;
  if (context.skip.has(FACTS)) return {};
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
  const { askedNames, checker, file, openCalls } = state;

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
  /** The place of a value. One that rests on itself (`x = x.next`) finds its
   * own place taken: the join goes round until nothing new comes. */
  function valueAt(node: ts.Node, describe: () => Value): number {
    const before = places.get(node);
    if (before !== undefined) return before;
    const at = facts.values.push(UNKNOWN) - 1;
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
    // Not asked for any more in this file: whoever takes it knows no more.
    if (ex.types.isLeft(node)) return UNKNOWN;
    if (!untypedValues.has(node)) {
      const type =
        literalType(node) ??
        ex.types.watch(node, () => checker.getTypeAtLocation(node));
      if (!(type.flags & ts.TypeFlags.Any))
        // Which one it is can change with a file read before (merged-overloads.ts).
        return ex.unordered(node) ? UNKNOWN : typed(type, node);
    }
    return followed(node);
  }
  /** A value by what is written, not by its type. */
  function followed(node: ts.Expression): Value {
    if (ts.isIdentifier(node)) return declared(declarationOf(node));
    if (ts.isPropertyAccessExpression(node))
      return ["member", valueOf(node.expression), node.name.text];
    if (ts.isElementAccessExpression(node))
      return ts.isStringLiteralLike(node.argumentExpression)
        ? ["member", valueOf(node.expression), node.argumentExpression.text]
        : UNKNOWN;
    if (ts.isCallExpression(node)) return result(node);
    const arms = armsOf(node)?.map(plain);
    if (arms) {
      // The type of a choice within a choice would be worked out at each.
      for (const arm of arms) if (armsOf(arm)) untypedValues.add(arm);
      return ["any of", arms.map(valueOf)];
    }
    if (ts.isBinaryExpression(node))
      switch (node.operatorToken.kind) {
        case ts.SyntaxKind.AmpersandAmpersandToken:
        case ts.SyntaxKind.EqualsToken:
        case ts.SyntaxKind.CommaToken:
          return ["any of", [valueOf(node.right)]];
      }
    return UNKNOWN;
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
    if (call.expression.kind === ts.SyntaxKind.ImportKeyword) return UNKNOWN;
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
    if (!declaration) return UNKNOWN;
    if (declaration.getSourceFile() !== file) return UNKNOWN;
    return ["any of", [valueAt(declaration, () => bound(declaration))]];
  }
  function bound(declaration: ts.Declaration): Value {
    if (ts.isParameter(declaration)) {
      const owner = declaration.parent;
      const holder = ts.isFunctionDeclaration(owner)
        ? owner
        : enclosingConstant(owner);
      const fn = settledOf(holder);
      if (!fn || fn.node !== owner) return UNKNOWN;
      const index = argumentParameters(owner).indexOf(declaration);
      if (!fn.untyped[index]) return UNKNOWN;
      return assigned(declaration, ["parameter", fn.place[1], index]);
    }
    if (ts.isBindingElement(declaration)) {
      if (declaration.dotDotDotToken) return UNKNOWN;
      const from = declaration.parent;
      if (ts.isArrayBindingPattern(from)) return UNKNOWN;
      const key = declaration.propertyName ?? declaration.name;
      if (!ts.isIdentifier(key) && !ts.isStringLiteralLike(key)) return UNKNOWN;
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
      if (writtenElsewhere(declaration)) return UNKNOWN;
      return assigned(declaration, [
        "any of",
        declaration.initializer ? [valueOf(declaration.initializer)] : [],
      ]);
    }
    return UNKNOWN;
  }
  /** Where something is written to a name. Many declarations can have the same
   * one (`a` in a minified file): they are looked for once. */
  const writes = new Map<string, ts.Identifier[]>();
  function writesTo(name: string): ts.Identifier[] {
    let found = writes.get(name);
    if (!found)
      writes.set(
        name,
        (found = identifiersNamed(file, [name]).filter((use) =>
          writeKind(use),
        )),
      );
    return found;
  }
  /** `first`, with what else is written to the name. */
  function assigned(declaration: ts.NamedDeclaration, first: Value): Value {
    const { name } = declaration;
    if (!name || !ts.isIdentifier(name)) return first;
    const values: number[] = [];
    for (const use of writesTo(name.text)) {
      if (use === name) continue;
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
          : add(UNKNOWN),
      );
    }
    return values.length ? ["any of", [add(first), ...values]] : first;
  }

  /** The object literal that a value is, or a name for. */
  function literalOf(node: ts.Expression): ts.Node | undefined {
    if (ts.isObjectLiteralExpression(node)) return node;
    const name = ts.isPropertyAccessExpression(node) ? node.name : node;
    if (!ts.isIdentifier(name)) return undefined;
    const declaration = declarationOf(name);
    return declaration && ts.isPropertyAssignment(declaration)
      ? plain(declaration.initializer)
      : objectOf(declaration);
  }
  function typed(type: ts.Type, node: ts.Expression): Value {
    const parts = types.partsOf(type);
    if (!parts) return UNKNOWN;
    if (type.flags & ts.TypeFlags.Never) return UNKNOWN;
    // Of two literals alike the compiler keeps the type it made first: which
    // one a choice between them hands over, only the source says.
    const sure = parts.filter(({ symbol }) => {
      const literal = symbol?.declarations?.[0];
      return (
        !literal ||
        !ts.isObjectLiteralExpression(literal) ||
        literal === literalOf(node)
      );
    });
    const values = types
      .inOrder(sure)
      .map((part): Value => ["type", types.placeOf(part)]);
    if (sure.length < parts.length) values.push(followed(node));
    return values.length === 1 ? values[0]! : ["any of", values.map(add)];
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
  const watched: ReadonlySet<string> = new Set([
    ...askedNames,
    ...importedNames(ex, modules),
  ]);
  for (const name of watched.size ? identifiersNamed(file, watched) : []) {
    if (isOwnName(name) || isOrdinary(name)) continue;
    const found = isImporting(name) ? undefined : usedAt(name);
    if (!found) continue;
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
      if (spread >= 0 && index >= spread) return [wanted ? add(UNKNOWN) : -1];
      const argument = call.arguments[index];
      return argument ? [wanted ? valueOf(argument) : -1] : [];
    });
  }
  function used(name: ts.Identifier, fn: Settled): void {
    const at = standing(name);
    if (isCallee(at)) {
      const args = given(at.parent, fn.untyped);
      (about(fn.place).calls ??= []).push({ in: within(name), args });
      return;
    }
    const kept = keptIn(at);
    if (!kept) return;
    (about(kept[0]).keeps ??= []).push(fn.place);
    (about(fn.place).kept ??= []).push(kept);
  }
  /** The object a function is kept in under a name, where that object can be
   * followed: a constant's, or what a module exports as a whole. */
  function keptIn(at: ts.Node): [holder: Place, member: string] | undefined {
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
    return place && [place, property.name.text];
  }
  /** The calls of the functions an object holds. What a member is, its own
   * file says. */
  function holderUsed(name: ts.Identifier, holder: Place): void {
    const access = standing(name).parent;
    if (!ts.isPropertyAccessExpression(access)) return;
    const used = standing(access.name);
    if (!isCallee(used)) return;
    const isLeft = ex.types.isLeft(access);
    const untyped = isLeft
      ? used.parent.arguments.map(() => true)
      : checker
          .getTypeAtLocation(access)
          .getCallSignatures()[0]
          ?.parameters.map(
            (parameter) =>
              !!(checker.getTypeOfSymbol(parameter).flags & ts.TypeFlags.Any),
          );
    // One that is not asked about is a caller too, whatever it hands over.
    if (isLeft || untyped?.includes(true))
      (about(holder).calls ??= []).push({
        in: within(name),
        args: given(used.parent, untyped ?? []),
        member: access.name.text,
      });
  }
  // ----- what this file has itself -----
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
    const returns = returned(fn.node);
    // What a function was handed and gives back, in part too, is each caller's
    // own, and not what all of them hand over.
    const isHanded = returns?.some((at) =>
      reaches(facts.values, at, ([kind]) => kind === "parameter"),
    );
    about(fn.place).own = {
      defaults: argumentParameters(fn.node).map(({ initializer }, index) =>
        initializer && fn.untyped[index] ? valueOf(initializer) : null,
      ),
      ...(returns && !isHanded && { returns }),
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
  /** Where the source that a package's entry means says what this name is,
   * which is imported from the package whose entry is not there. */
  function exportedAs(name: ts.Expression): Place | undefined {
    const [declaration] = checker.getSymbolAtLocation(name)?.declarations ?? [];
    if (
      !declaration ||
      !(ts.isImportSpecifier(declaration) || ts.isImportClause(declaration)) ||
      ts.isTypeOnlyImportDeclaration(declaration)
    )
      return undefined;
    const from = ts.findAncestor(declaration, ts.isImportDeclaration);
    if (!from || !ts.isStringLiteral(from.moduleSpecifier)) return undefined;
    const { lookups } = ex.specifierResolution(from.moduleSpecifier);
    const source = ex.context.entrySource(
      from.moduleSpecifier.text,
      ex.path,
      lookups,
    );
    return source === undefined
      ? undefined
      : exportPlace(
          source,
          ts.isImportSpecifier(declaration)
            ? (declaration.propertyName ?? declaration.name).text
            : "default",
        );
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
      return [add(UNKNOWN)];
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
  for (const { link, value, member, entry } of openCalls) {
    if (entry) {
      // The name itself is called: no other value rests on it.
      const place = exportedAs(value);
      if (place)
        facts.open.push([
          link,
          add(["result", add(["function", ...place]), -1]),
          null,
        ]);
      continue;
    }
    if (!canFollow(value)) continue;
    const at = valueOf(value);
    if (reaches(facts.values, at, saysSomething))
      facts.open.push([link, at, member]);
  }
  for (const [, ...place] of resultsOf(facts.values))
    about(place).result = true;
  if (ex.context.isEntrySource(ex.path))
    for (const [name, declaration] of exportedNames(checker, file)) {
      const place = placeAt(declaration);
      if (place)
        about(exportPlace(ex.path, name)).own = {
          defaults: [],
          returns: [add(["function", ...place])],
        };
    }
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
/** The constant whose initializer a function is. */
function enclosingConstant(fn: ts.Node): ts.VariableDeclaration | undefined {
  let at = fn;
  while (ts.isParenthesizedExpression(at.parent)) at = at.parent;
  return ts.isVariableDeclaration(at.parent) ? at.parent : undefined;
}
/** Whether a value says anything itself: where all it rests on is not
 * followed, nothing is known of it. */
const saysSomething = ([kind]: Value) =>
  kind === "type" || kind === "function" || kind === "parameter";
/** The functions whose results a file's values rest on. */
function resultsOf(values: readonly Value[]) {
  return values.flatMap((value) => {
    if (value[0] !== "result") return [];
    const called = values[value[1]]!;
    return called[0] === "function" ? [called] : [];
  });
}
