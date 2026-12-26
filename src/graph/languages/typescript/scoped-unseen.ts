// SPDX-License-Identifier: MIT
// Whether an edit changes no type outside the function it is made in (C-38),
// decided from the two texts and, where they leave a question, a few answers of
// the checker. Nothing of the file is then described to compare it
// (scoped-checker.ts), which is too much where its inferred types are large.
// Two kinds of edit are known, any other is compared:
// - any in a function whose own type nobody reads: its result is written, it
//   gives nothing back, or it is held by something of a written type;
// - in other functions, statements that are only run (`onlyRun`).
// The caller has compared the syntactic surfaces (scoped.ts), which hold what
// the whole-program scans read inside bodies.
import ts from "typescript";
import { calledInPlace, closed, inModule } from "./scoped-contained.js";

/** What the checker is asked, of the text before and of the one after: calls
 * that could tell the compiler something, and written types that could be
 * unions, which the value given to them narrows. */
type Asked = readonly [before: ts.Node[], after: ts.Node[]];
/** The function a statement is in, of both texts. */
type Within = readonly [ts.Node, ts.Node] | undefined;

/** Undefined where others could see the edit. */
export function unseenEdit(
  before: ts.SourceFile,
  after: ts.SourceFile,
): Asked | undefined {
  if (![before, after].every(inModule)) return undefined;
  const asked: Asked = [[], []];
  /** `held`: the value goes to something of a written type. */
  const unseen = (a: ts.Node, b: ts.Node, within: Within, held: boolean) => {
    if (same(a, b)) return true;
    if (a.kind !== b.kind || !a.getChildCount()) return false;
    if (ts.isClassStaticBlockDeclaration(a)) return false;
    if (ts.isFunctionLike(a)) {
      const [body, other] = [a, b].map(
        (node) => (node as { body?: ts.Node }).body,
      );
      if (!body || !other || calledInPlace(a) || calledInPlace(b)) return false;
      const alone = held || (closed(a) && closed(b));
      return children(a, b, (x, y): boolean =>
        x !== body
          ? same(x, y)
          : alone
            ? sameCaptures(body, other)
            : unseen(x, y, [a, b], false),
      );
    }
    if (within && hasStatements(a) && hasStatements(b))
      return statements(a.statements, b.statements, within);
    const [type, value] = writtenFor(a);
    const [otherType] = writtenFor(b);
    return children(a, b, (x, y): boolean => {
      const given = !!type && !!otherType && x === value;
      if (
        given &&
        !same(x, y) &&
        !ts.isAsExpression(a) &&
        !ts.isFunctionTypeNode(type)
      ) {
        asked[0].push(type);
        asked[1].push(otherType);
      }
      return unseen(x, y, within, held || given);
    });
  };
  /** Statements of which some came, went or changed. */
  const statements = (
    left: readonly ts.Statement[],
    right: readonly ts.Statement[],
    within: NonNullable<Within>,
  ): boolean => {
    const least = Math.min(left.length, right.length);
    let from = 0;
    while (from < least && same(left[from]!, right[from]!)) from++;
    let end = 0;
    while (end < least - from && same(left.at(-1 - end)!, right.at(-1 - end)!))
      end++;
    const gone = left.slice(from, left.length - end);
    const come = right.slice(from, right.length - end);
    const calls = [onlyRun(gone, within[0]), onlyRun(come, within[1])];
    if (calls[0] && calls[1]) {
      asked.forEach((questions, at) => questions.push(...calls[at]!));
      return true;
    }
    // As it was where only something in it changed.
    return (
      gone.length === 1 &&
      come.length === 1 &&
      unseen(gone[0]!, come[0]!, within, false)
    );
  };
  return children(before, after, (a, b) => unseen(a, b, undefined, false))
    ? asked
    : undefined;
}

/** Whether the checker's answers leave nothing that others could see. */
export function answeredUnseen(
  checker: ts.TypeChecker,
  asked: readonly ts.Node[],
): boolean {
  /** The type a dotted name is declared with, not what it is narrowed to:
   * the compiler goes by that one. */
  const declared = (name: ts.Expression): ts.Type | undefined => {
    let symbol: ts.Symbol | undefined;
    if (ts.isPropertyAccessExpression(name)) {
      const holder = declared(name.expression);
      symbol =
        holder &&
        checker.getPropertyOfType(
          checker.getApparentType(holder),
          name.name.text,
        );
    } else if (ts.isIdentifier(name)) {
      symbol = checker.getSymbolAtLocation(name);
      if (symbol && symbol.flags & ts.SymbolFlags.Alias)
        symbol = checker.getAliasedSymbol(symbol);
    } else return checker.getTypeAtLocation(name);
    return symbol && checker.getTypeOfSymbol(symbol);
  };
  /** An assertion, or a function that is said never to come back. */
  const tells = (signature: ts.Signature): boolean => {
    const kind = checker.getTypePredicateOfSignature(signature)?.kind;
    return (
      kind === ts.TypePredicateKind.AssertsIdentifier ||
      kind === ts.TypePredicateKind.AssertsThis ||
      (!!signature.declaration?.type &&
        !!(
          checker.getReturnTypeOfSignature(signature).flags & ts.TypeFlags.Never
        ))
    );
  };
  return asked.every((node) => {
    if (!ts.isCallExpression(node))
      return !checker.getTypeFromTypeNode(node as ts.TypeNode).isUnion();
    const type = declared(node.expression);
    return (
      !type || !checker.getApparentType(type).getCallSignatures().some(tells)
    );
  });
}

const hasStatements = (
  node: ts.Node,
): node is ts.Block | ts.CaseOrDefaultClause =>
  ts.isBlock(node) || ts.isCaseOrDefaultClause(node);
/** The type written for a value, which is then all that is read of it. */
const writtenFor = (node: ts.Node) =>
  ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node)
    ? ([node.type, node.initializer] as const)
    : ts.isAsExpression(node) && !ts.isConstTypeReference(node.type)
      ? ([node.type, node.expression] as const)
      : [];

function children(
  a: ts.Node,
  b: ts.Node,
  each: (a: ts.Node, b: ts.Node) => boolean,
): boolean {
  const [left, right] = [a.getChildren(), b.getChildren()];
  return (
    left.length === right.length &&
    left.every((child, at) => each(child, right[at]!))
  );
}
/** The same tokens in the same tree. */
const same = (a: ts.Node, b: ts.Node): boolean =>
  a.kind === b.kind &&
  children(a, b, same) &&
  (!!a.getChildCount() || a.getText() === b.getText());

/** The names in a node, but for those in what is `skipped`. */
function namesIn(
  node: ts.Node,
  wanted: (name: ts.Identifier) => boolean = () => true,
  skipped: (at: ts.Node) => boolean = () => false,
): Set<string> {
  const names = new Set<string>();
  const visit = (at: ts.Node): void => {
    if (skipped(at)) return;
    if (ts.isIdentifier(at) && wanted(at)) names.add(at.text);
    ts.forEachChild(at, visit);
  };
  visit(node);
  return names;
}
const isVariable = ({ parent }: ts.Identifier): boolean =>
  ts.isVariableDeclaration(parent) ||
  ts.isBindingElement(parent) ||
  ts.isParameter(parent);
/** What an expression or a loop assigns to. */
function assigned(node: ts.Node): ts.Node | undefined {
  if (ts.isBinaryExpression(node))
    return node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
      ? node.left
      : undefined;
  if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
    return node.operator === ts.SyntaxKind.PlusPlusToken ||
      node.operator === ts.SyntaxKind.MinusMinusToken
      ? node.operand
      : undefined;
  return (ts.isForInStatement(node) || ts.isForOfStatement(node)) &&
    !ts.isVariableDeclarationList(node.initializer)
    ? node.initializer
    : undefined;
}

/**
 * Whether two bodies assign the same of what is declared around them: such a
 * variable is not narrowed in other functions. Not told where a body has a
 * variable of its own of that name.
 */
function sameCaptures(a: ts.Node, b: ts.Node): boolean {
  const captured = (body: ts.Node): string | undefined => {
    const around = namesIn(
      body.getSourceFile(),
      isVariable,
      (at) =>
        at === body ||
        (ts.isFunctionLike(at) && (at.end <= body.pos || at.pos >= body.end)),
    );
    const own = namesIn(body, isVariable);
    const targets = new Set<string>();
    const told = (node: ts.Node): boolean => {
      let target = assigned(node);
      while (
        target &&
        (ts.isPropertyAccessExpression(target) ||
          ts.isElementAccessExpression(target))
      )
        target = target.expression;
      const names = [...(target ? namesIn(target) : [])].filter((name) =>
        around.has(name),
      );
      for (const name of names) targets.add(name);
      return (
        !names.some((name) => own.has(name)) &&
        !ts.forEachChild(node, (child) => !told(child))
      );
    };
    return told(body) ? [...targets].sort().join() : undefined;
  };
  const before = captured(a);
  return before !== undefined && before === captured(b);
}

/** What the compiler follows from one line to the next beside assignments:
 * two ways that join again, and a call run before the rest. */
const FOLLOWED = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.QuestionDotToken,
  ts.SyntaxKind.CommaToken,
  ts.SyntaxKind.ConditionalExpression,
  ts.SyntaxKind.AwaitExpression,
  ts.SyntaxKind.YieldExpression,
]);
/**
 * The calls among statements of a function that are run and leave nothing:
 * expressions, and constants the rest of it does not name. Undefined for any
 * other. A call can still tell the compiler something: that is left to ask.
 */
function onlyRun(
  changed: readonly ts.Statement[],
  within: ts.Node,
): ts.CallExpression[] | undefined {
  const others = namesIn(within, undefined, (at) =>
    changed.includes(at as ts.Statement),
  );
  const calls: ts.CallExpression[] = [];
  /** `inner`: in a function written there, which is not run in line. */
  const leaves = (node: ts.Node, inner: boolean): boolean =>
    !!assigned(node) ||
    ts.isClassLike(node) ||
    ts.isDeleteExpression(node) ||
    (!inner &&
      (FOLLOWED.has(node.kind) ||
        (ts.isBinaryExpression(node) &&
          FOLLOWED.has(node.operatorToken.kind)) ||
        (ts.isFunctionLike(node) && calledInPlace(node)) ||
        // An array of no written type gets one from what is put in.
        (ts.isPropertyAccessExpression(node) &&
          /^(?:push|unshift)$/.test(node.name.text)))) ||
    !!ts.forEachChild(node, (child) =>
      leaves(child, inner || ts.isFunctionLike(node)),
    );
  for (const statement of changed) {
    if (leaves(statement, false)) return undefined;
    if (ts.isExpressionStatement(statement)) {
      if (ts.isCallExpression(statement.expression))
        calls.push(statement.expression);
    } else if (
      !ts.isVariableStatement(statement) ||
      !(statement.declarationList.flags & ts.NodeFlags.BlockScoped) ||
      [...namesIn(statement, isVariable)].some((name) => others.has(name))
    )
      return undefined;
  }
  return calls;
}
