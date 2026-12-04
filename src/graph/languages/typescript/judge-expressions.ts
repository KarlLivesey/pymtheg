// SPDX-License-Identifier: MIT
import ts from "typescript";
import {
  type Judged,
  type Env,
  DENY_EXPRESSION,
  DENY_DECLARATION,
  CLEAN,
  EMPTY,
  NONE,
  failed,
  table,
  kindName,
  HANDLED,
} from "./judge-model.js";
import { type JudgeScope } from "./judge-scope.js";

/** Expressions judged by kind. */
export function createJudgeExpressions(
  judge: JudgeScope,
): Pick<JudgeScope, "expression" | "valueOf"> {
  const { checker } = judge;

  // ---------------- expressions ----------------
  const expressions = new Map<ts.Node, Judged>();
  const inProgress = new Map<ts.Node, number>();
  function expression(node: ts.Expression | ts.QualifiedName): Judged {
    const known = expressions.get(node);
    if (known) return known;
    const at = inProgress.get(node);
    if (at !== undefined) {
      judge.hit(at);
      return failed("an expression that depends on itself");
    }
    const index = judge.flight++;
    inProgress.set(node, index);
    try {
      const handler = EXPRESSIONS.get(node.kind);
      const judged = judge.settled(index, () =>
        handler
          ? judge.nested(() => handler(node, undefined))
          : judge.unhandled(DENY_EXPRESSION, "expression", kindName(node.kind)),
      );
      if (judged.final) expressions.set(node, judged.value);
      return judged.value;
    } finally {
      inProgress.delete(node);
      judge.flight--;
    }
  }
  const clean = () => CLEAN;
  const through = (node: ts.Node) =>
    expression(
      (node as ts.Expression & { expression: ts.Expression }).expression,
    );
  const EXPRESSIONS = table<ts.Node, undefined>({
    Identifier: (node) => identifier(node as ts.Identifier),
    ThisKeyword: (node) => thisKeyword(node),
    SuperKeyword: (node) => superKeyword(node),
    QualifiedName: (node) => {
      const name = node as ts.QualifiedName;
      return judge.member(
        expression(name.left),
        name.right,
        name.right.text,
        name,
      );
    },
    PropertyAccessExpression: (node) => {
      const access = node as ts.PropertyAccessExpression;
      return judge.member(
        expression(access.expression),
        access.name,
        access.name.text,
        access,
      );
    },
    ElementAccessExpression: (node) =>
      elementAccess(node as ts.ElementAccessExpression),
    CallExpression: (node) => judge.callExpression(node as ts.CallExpression),
    NewExpression: (node) => judge.newExpression(node as ts.NewExpression),
    TaggedTemplateExpression: (node) => {
      const tagged = node as ts.TaggedTemplateExpression;
      return judge.invoke(expression(tagged.tag), tagged, false);
    },
    AwaitExpression: (node) => judge.awaited(through(node)),
    ParenthesizedExpression: through,
    NonNullExpression: through,
    // The asserted type replaces the expression's: it alone decides.
    AsExpression: (node) => asserted(node as ts.AsExpression),
    TypeAssertionExpression: (node) => asserted(node as ts.TypeAssertion),
    // `e satisfies T` has e's own type.
    SatisfiesExpression: through,
    ConditionalExpression: (node) => {
      const conditional = node as ts.ConditionalExpression;
      return judge.join([
        expression(conditional.whenTrue),
        expression(conditional.whenFalse),
      ]);
    },
    BinaryExpression: (node) => binary(node as ts.BinaryExpression),
    ArrayLiteralExpression: (node) =>
      arrayLiteral(node as ts.ArrayLiteralExpression),
    ObjectLiteralExpression: (node) => ({
      k: "objectLiteral",
      node: node as ts.ObjectLiteralExpression,
    }),
    FunctionExpression: (node) => ({
      k: "function",
      decls: [node as ts.FunctionExpression],
      env: EMPTY,
    }),
    ArrowFunction: (node) => ({
      k: "function",
      decls: [node as ts.ArrowFunction],
      env: EMPTY,
    }),
    ClassExpression: (node) => {
      const symbol =
        judge.symbolAt(node) ?? (node as { symbol?: ts.Symbol }).symbol;
      return symbol
        ? { k: "static", symbol }
        : judge.unhandled(DENY_EXPRESSION, "expression", "anonymous class");
    },
    StringLiteral: clean,
    NumericLiteral: clean,
    BigIntLiteral: clean,
    NoSubstitutionTemplateLiteral: clean,
    TemplateExpression: clean,
    RegularExpressionLiteral: clean,
    TrueKeyword: clean,
    FalseKeyword: clean,
    NullKeyword: clean,
    // An operator's result type follows its operand's (`-x` is `bigint` or
    // `number`): only a plain clean operand keeps.
    PrefixUnaryExpression: (node) =>
      operands([(node as ts.PrefixUnaryExpression).operand]),
    PostfixUnaryExpression: (node) =>
      operands([(node as ts.PostfixUnaryExpression).operand]),
    TypeOfExpression: clean,
    VoidExpression: clean,
    DeleteExpression: clean,
    MetaProperty: clean,
  });
  HANDLED.expressions = [...EXPRESSIONS.keys()].map(kindName);
  function identifier(node: ts.Identifier): Judged {
    const symbol0 = judge.symbolAt(node);
    if (!symbol0 || judge.unknownSymbol(symbol0))
      return judge.unread(node.text)
        ? failed(`name ${node.text} declared in the failed file`)
        : CLEAN;
    if (judge.seed(symbol0)) return failed(`binding ${symbol0.name}`);
    const symbol = judge.resolved(symbol0);
    if (!symbol.declarations?.length)
      return judge.unread(node.text)
        ? failed(`name ${node.text} declared in the failed file`)
        : CLEAN;
    return valueOf(symbol, EMPTY, undefined, node);
  }
  function valueOf(
    symbol: ts.Symbol,
    env: Env,
    self: Judged | undefined,
    at: ts.Node | undefined,
  ): Judged {
    if (symbol.flags & ts.SymbolFlags.Class) return { k: "static", symbol };
    if (symbol.flags & ts.SymbolFlags.Enum) return CLEAN;
    if (symbol.flags & (ts.SymbolFlags.Function | ts.SymbolFlags.Method)) {
      const decls = (symbol.declarations ?? []).filter(ts.isFunctionLike);
      if (decls.length) return { k: "function", decls, env, self };
    }
    if (
      symbol.flags & ts.SymbolFlags.Module &&
      !(symbol.flags & ts.SymbolFlags.Variable)
    )
      return { k: "static", symbol };
    const declared = symbol.valueDeclaration ?? symbol.declarations?.[0];
    return declared
      ? judge.declaration(declared, env, self, at)
      : judge.unhandled(DENY_DECLARATION, "declaration", "none");
  }
  function asserted(node: ts.AsExpression | ts.TypeAssertion): Judged {
    if (
      ts.isTypeReferenceNode(node.type) &&
      ts.isIdentifier(node.type.typeName) &&
      node.type.typeName.text === "const"
    )
      return expression(node.expression);
    return judge.type(node.type, { env: EMPTY, visiting: NONE, at: node });
  }
  /** An operator's result: clean only when every operand is plainly clean. */
  function operands(nodes: readonly ts.Expression[]): Judged {
    const judged = judge.join(nodes.map((node) => expression(node)));
    return judged.k === "clean"
      ? CLEAN
      : judged.k === "failed"
        ? judged
        : failed("an operator over an operand that is not plainly clean");
  }
  function binary(node: ts.BinaryExpression): Judged {
    switch (node.operatorToken.kind) {
      case ts.SyntaxKind.BarBarToken:
      case ts.SyntaxKind.QuestionQuestionToken:
      case ts.SyntaxKind.AmpersandAmpersandToken:
      case ts.SyntaxKind.BarBarEqualsToken:
      case ts.SyntaxKind.QuestionQuestionEqualsToken:
      case ts.SyntaxKind.AmpersandAmpersandEqualsToken:
        return judge.join([expression(node.left), expression(node.right)]);
      case ts.SyntaxKind.CommaToken:
      case ts.SyntaxKind.EqualsToken:
        return expression(node.right);
      default:
        // Arithmetic, comparison, `instanceof`, `in`, bitwise and their
        // assignments: a primitive whose type follows the operands' (`any +
        // 1` is `any`), so only plain clean operands keep.
        return operands([node.left, node.right]);
    }
  }
  function arrayLiteral(node: ts.ArrayLiteralExpression): Judged {
    const elements = node.elements.map((element) =>
      ts.isSpreadElement(element)
        ? judge.elementOf(expression(element.expression))
        : ts.isOmittedExpression(element)
          ? CLEAN
          : expression(element),
    );
    let tuple: boolean;
    try {
      tuple = checker.isTupleType(judge.typeAt(node));
    } catch (error) {
      judge.overflow(error);
      tuple = false;
    }
    return tuple
      ? { k: "tuple", elements }
      : judge.container("Array", () => judge.join(elements));
  }
  function thisKeyword(node: ts.Node): Judged {
    for (let at = node.parent; at; at = at.parent) {
      if (ts.isArrowFunction(at)) continue;
      if (ts.isFunctionDeclaration(at) || ts.isFunctionExpression(at)) {
        const first = at.parameters[0];
        if (
          first &&
          ts.isIdentifier(first.name) &&
          first.name.text === "this" &&
          first.type
        )
          return judge.type(first.type, { env: EMPTY, visiting: NONE });
        return judge.unhandled(
          DENY_EXPRESSION,
          "expression",
          "this in a function",
        );
      }
      if (
        ts.isMethodDeclaration(at) ||
        ts.isConstructorDeclaration(at) ||
        ts.isGetAccessorDeclaration(at) ||
        ts.isSetAccessorDeclaration(at) ||
        ts.isPropertyDeclaration(at) ||
        ts.isClassStaticBlockDeclaration(at)
      ) {
        const owner = at.parent;
        if (ts.isObjectLiteralExpression(owner))
          return { k: "objectLiteral", node: owner };
        const symbol =
          ts.isClassLike(owner) && owner.name
            ? judge.symbolAt(owner.name)
            : (owner as { symbol?: ts.Symbol }).symbol;
        if (!symbol)
          return judge.unhandled(
            DENY_EXPRESSION,
            "expression",
            "this of an anonymous class",
          );
        const isStatic =
          ts.isClassStaticBlockDeclaration(at) ||
          (ts.canHaveModifiers(at) &&
            !!ts
              .getModifiers(at)
              ?.some(
                (modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword,
              ));
        return isStatic
          ? { k: "static", symbol }
          : { k: "object", symbol, env: EMPTY };
      }
      if (ts.isSourceFile(at) || ts.isModuleDeclaration(at)) return CLEAN;
    }
    return CLEAN;
  }
  function superKeyword(node: ts.Node): Judged {
    const self = thisKeyword(node);
    for (let at = node.parent; at; at = at.parent)
      if (ts.isClassLike(at)) {
        const heritage = at.heritageClauses?.find(
          (clause) => clause.token === ts.SyntaxKind.ExtendsKeyword,
        )?.types[0];
        if (!heritage)
          return judge.unhandled(
            DENY_EXPRESSION,
            "expression",
            "super without a base",
          );
        const base0 = judge.symbolAt(heritage.expression);
        if (!base0) return CLEAN;
        if (judge.seed(base0)) return failed(`binding ${base0.name}`);
        const base = judge.resolved(base0);
        if (self.k === "static") return { k: "static", symbol: base };
        return {
          k: "object",
          symbol: base,
          env: judge.bind(
            judge.typeParametersOf(base),
            heritage.typeArguments,
            { env: EMPTY, visiting: NONE, self },
            EMPTY,
          ),
          self,
        };
      }
    return judge.unhandled(
      DENY_EXPRESSION,
      "expression",
      "super outside a class",
    );
  }
  function elementAccess(node: ts.ElementAccessExpression): Judged {
    const object = expression(node.expression);
    const key = node.argumentExpression;
    // A computed key keeps only when the key itself is plainly clean.
    if (
      !ts.isStringLiteralLike(key) &&
      !ts.isNumericLiteral(key) &&
      expression(key).k !== "clean"
    )
      return failed("element access with a key that is not plainly clean");
    if (!ts.isStringLiteralLike(key) && !ts.isNumericLiteral(key))
      return object.k === "clean" || object.k === "checked"
        ? object.k === "clean"
          ? CLEAN
          : judge.fromType(judge.typeAt(node))
        : failed("element access with a computed key");
    if (ts.isNumericLiteral(key) && object.k === "tuple")
      return judge.tupleElement(object, Number(key.text));
    const property = judge.symbolAt(key);
    if (property?.declarations?.length)
      return judge.member(object, key, key.text, node, property);
    // No property of that name: the index signature that answers it.
    let declarations: ts.Declaration[] = [];
    try {
      const infos = checker.getIndexInfosOfType(judge.typeAt(node.expression));
      const wanted = ts.isNumericLiteral(key)
        ? [ts.TypeFlags.NumberLike, ts.TypeFlags.StringLike]
        : [ts.TypeFlags.StringLike];
      for (const flags of wanted) {
        const info = infos.find((candidate) => candidate.keyType.flags & flags);
        if (info?.declaration) {
          declarations = [info.declaration];
          break;
        }
      }
    } catch (error) {
      judge.overflow(error);
      declarations = [];
    }
    return judge.memberOf(object, declarations, key.text, node);
  }
  return { expression, valueOf };
}
