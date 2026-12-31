// SPDX-License-Identifier: MIT
/** Results of calls through a module's single-assignment JavaScript let. */
import ts from "typescript";
import { identifiersNamed } from "./identifier-index.js";
import { preservesMethods, stableDeclaration } from "./receiver-arms-fresh.js";
import {
  declarationsOf,
  keptAnswers,
  type Walk,
} from "./receiver-arms-walk.js";

function methodCall(receiver: ts.Expression) {
  const access = receiver.parent;
  return ts.isPropertyAccessExpression(access) &&
    access.expression === receiver &&
    ts.isCallExpression(access.parent) &&
    access.parent.expression === access
    ? { call: access.parent, name: access.name.text }
    : undefined;
}

/** One private helper, called directly after the assignment. A function
 * declaration's own source position says nothing about when it runs. */
function runsAfter(
  use: ts.Identifier,
  assignment: ts.ExpressionStatement,
  checked: Set<ts.Node>,
) {
  const file = use.getSourceFile();
  const fn = ts.findAncestor(use, ts.isFunctionLike);
  if (!fn) return use.pos >= assignment.end;
  if (
    !ts.isFunctionDeclaration(fn) ||
    !fn.name ||
    fn.parent !== file ||
    ts.getCombinedModifierFlags(fn) & ts.ModifierFlags.Export
  )
    return false;
  if (checked.has(fn)) return true;
  let called = false;
  for (const node of identifiersNamed(file, [fn.name.text])) {
    if (node === fn.name) continue;
    const call = node.parent;
    if (
      !ts.isCallExpression(call) ||
      call.expression !== node ||
      node.pos < assignment.end ||
      ts.findAncestor(call, ts.isFunctionLike)
    )
      return false;
    called = true;
  }
  if (called) checked.add(fn);
  return called;
}

/** The class or factory cannot be exported, aliased or used elsewhere:
 * another instance could expose the same prototype. */
function privateProducer(w: Walk, name: ts.Expression) {
  const own = stableDeclaration(w, name);
  if (
    !own?.name ||
    own.getSourceFile() !== name.getSourceFile() ||
    ts.getCombinedModifierFlags(own) & ts.ModifierFlags.Export ||
    identifiersNamed(own.getSourceFile(), [own.name.text]).some(
      (node) => node !== own.name && node !== name,
    )
  )
    return undefined;
  return own;
}

function singleReturn(body: ts.Block | undefined) {
  const statement = body?.statements[0];
  if (
    !statement ||
    body.statements.length !== 1 ||
    !ts.isReturnStatement(statement)
  )
    return undefined;
  return statement.expression;
}

function instance(w: Walk, value: ts.Expression, called: ReadonlySet<string>) {
  if (!ts.isNewExpression(value)) return undefined;
  const cls = privateProducer(w, value.expression);
  if (
    !cls ||
    !ts.isClassDeclaration(cls) ||
    cls.members.some(
      (member) =>
        !!(ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static) ||
        (member.name &&
          ts.isIdentifier(member.name) &&
          member.name.text === "then"),
    ) ||
    !preservesMethods(w, cls.members, called, "chain")
  )
    return undefined;
  return cls;
}

function results(w: Walk, binding: ts.VariableDeclaration) {
  const file = binding.getSourceFile();
  const list = binding.parent;
  if (
    !ts.isIdentifier(binding.name) ||
    binding.initializer ||
    !ts.isVariableDeclarationList(list) ||
    !(list.flags & ts.NodeFlags.Let) ||
    !ts.isVariableStatement(list.parent) ||
    list.parent.parent !== file ||
    !ts.isExternalModule(file) ||
    ts.getCombinedModifierFlags(binding) & ts.ModifierFlags.Export
  )
    return undefined;

  // Only direct method calls can use the binding. A chained result must
  // itself be called immediately, never stored or handed to another writer.
  const checked = new Set<ts.Node>();
  let assignment: ts.ExpressionStatement | undefined;
  let value: ts.Expression | undefined;
  const calls = new Map<string, Set<string>>();
  for (const use of identifiersNamed(file, [binding.name.text])) {
    if (use === binding.name) continue;
    const parent = use.parent;
    if (
      ts.isBinaryExpression(parent) &&
      parent.left === use &&
      parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isExpressionStatement(parent.parent) &&
      parent.parent.parent === file
    ) {
      if (assignment || use.pos < binding.end) return undefined;
      assignment = parent.parent;
      value = parent.right;
      continue;
    }
    const inner = methodCall(use);
    if (!inner || !assignment || !runsAfter(use, assignment, checked))
      return undefined;
    const names = calls.get(inner.name) ?? new Set<string>();
    calls.set(inner.name, names);
    if (ts.isExpressionStatement(inner.call.parent)) continue;
    const outer = methodCall(inner.call);
    if (!outer) return undefined;
    names.add(outer.name);
  }
  if (!value) return undefined;
  if (ts.isAwaitExpression(value) && ts.isCallExpression(value.expression)) {
    const fn = privateProducer(w, value.expression.expression);
    if (!fn || !ts.isFunctionDeclaration(fn) || fn.asteriskToken)
      return undefined;
    value = singleReturn(fn.body);
  }
  const cls = value && instance(w, value, new Set(calls.keys()));
  if (!cls) return undefined;
  const found = new Map<string, ts.NewExpression>();
  for (const method of cls.members) {
    if (
      !ts.isMethodDeclaration(method) ||
      !ts.isIdentifier(method.name) ||
      method.asteriskToken ||
      ts.getCombinedModifierFlags(method) & ts.ModifierFlags.Async
    )
      continue;
    const names = calls.get(method.name.text);
    const result = singleReturn(method.body);
    if (
      names?.size &&
      result &&
      ts.isNewExpression(result) &&
      instance(w, result, names)
    )
      found.set(method.name.text, result);
  }
  return found;
}

export function assignedResults(w: Walk) {
  const answers = keptAnswers<
    ts.Node,
    Map<string, ts.NewExpression> | undefined
  >();
  return (call: ts.CallExpression) => {
    const access = call.expression;
    if (
      !ts.isPropertyAccessExpression(access) ||
      !ts.isIdentifier(access.expression) ||
      !methodCall(call) ||
      !(call.getSourceFile().flags & ts.NodeFlags.JavaScriptFile)
    )
      return undefined;
    const declarations = declarationsOf(
      w.checker.getSymbolAtLocation(access.expression),
    );
    const [binding] = declarations;
    if (
      declarations.length !== 1 ||
      !binding ||
      !ts.isVariableDeclaration(binding)
    )
      return undefined;
    const known = w.guarded(answers, binding, () => results(w, binding));
    const result = known?.get(access.name.text);
    return result && w.arms(result);
  };
}
