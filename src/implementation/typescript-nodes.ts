// SPDX-License-Identifier: MIT
// Turns one declaration into an observed node with its identity, signature
// and body hashes, and records the containing edge.
import ts from "typescript";
import { hash } from "../shared/identity.js";
import { type ObservedGraph } from "./schema.js";
import { type TsObservation } from "./typescript-observation.js";
import {
  commonjsName,
  print,
  sourceModule,
  span,
  unwrap,
} from "./typescript-syntax.js";

type NodeKind = ObservedGraph["nodes"][number]["kind"];

/** The kind, name and body of a declaration this reader observes, if any. */
function declarationShape(
  node: ts.Node,
  file: ts.SourceFile,
): { kind: NodeKind; name: string; body: ts.ConciseBody | undefined } | null {
  let kind: NodeKind | undefined;
  let name: string | undefined;
  let body: ts.ConciseBody | undefined;
  if (ts.isFunctionDeclaration(node)) {
    kind = "function";
    name = node.name?.text ?? "default";
    body = node.body;
  } else if (
    ts.isMethodDeclaration(node) ||
    ts.isMethodSignature(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  ) {
    kind = "method";
    name = ts.isConstructorDeclaration(node)
      ? "constructor"
      : node.name.getText(file);
    body = "body" in node ? node.body : undefined;
  } else if (
    (ts.isVariableDeclaration(node) ||
      ts.isPropertyDeclaration(node) ||
      ts.isPropertyAssignment(node)) &&
    node.initializer &&
    (ts.isArrowFunction(node.initializer) ||
      ts.isFunctionExpression(node.initializer))
  ) {
    kind = ts.isVariableDeclaration(node) ? "function" : "method";
    name = node.name.getText(file);
    body = node.initializer.body;
  } else if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken
  ) {
    const value = unwrap(node.right);
    if (ts.isFunctionExpression(value) || ts.isArrowFunction(value)) {
      name = commonjsName(node.left, value) ?? undefined;
      kind = "function";
      body = value.body;
    }
  } else if (
    (ts.isVariableDeclaration(node) &&
      node.initializer &&
      ts.isVariableStatement(node.parent.parent) &&
      ts.isSourceFile(node.parent.parent.parent) &&
      ts.isIdentifier(node.name)) ||
    (ts.isPropertyDeclaration(node) && !!node.initializer)
  ) {
    kind = "binding";
    name = node.name.getText(file);
    body = node.initializer;
  } else if (ts.isBindingElement(node) && ts.isIdentifier(node.name)) {
    let root: ts.Node = node.parent;
    while (
      ts.isBindingElement(root) ||
      ts.isObjectBindingPattern(root) ||
      ts.isArrayBindingPattern(root)
    )
      root = root.parent;
    if (
      ts.isVariableDeclaration(root) &&
      root.initializer &&
      ts.isVariableStatement(root.parent.parent) &&
      ts.isSourceFile(root.parent.parent.parent)
    ) {
      kind = "binding";
      name = node.name.text;
      body = root.initializer;
    }
  } else if (ts.isEnumDeclaration(node)) {
    kind = "binding";
    name = node.name.text;
  } else if (ts.isClassDeclaration(node)) {
    kind = "class";
    name = node.name?.text ?? "default";
  } else if (ts.isInterfaceDeclaration(node)) {
    kind = "interface";
    name = node.name.text;
  } else if (ts.isTypeAliasDeclaration(node)) {
    kind = "type";
    name = node.name.text;
  }
  return kind && name ? { kind, name, body } : null;
}

export function addDeclaration(
  obs: TsObservation,
  node: ts.Node,
  file: ts.SourceFile,
  owner: string,
  scope: string[],
) {
  const shape = declarationShape(node, file);
  if (!shape) return null;
  const { kind, name, body } = shape;
  const qualifiedName = [...scope, name].join(".");
  const base = `${file.fileName.slice(1)}#${kind}:${qualifiedName}`;
  const ordinal = obs.names.get(base) ?? 0;
  obs.names.set(base, ordinal + 1);
  const id = ordinal ? base + "@" + ordinal : base;
  const unparsed = obs.parseFailures.has(file.fileName);
  const signature = unparsed
    ? "Unparsed declaration — inspect the retained source and parse diagnostics"
    : body
      ? file.text.slice(node.getStart(file), body.getStart(file)).trim()
      : print(obs, node, file);
  const printedBody = body ? print(obs, body, file) : null;
  let bodyKind: ObservedGraph["nodes"][number]["body"] = body
    ? "present"
    : "declaration-only";
  if (kind === "class" || ts.isEnumDeclaration(node)) bodyKind = "present";
  if (body && ts.isBlock(body)) {
    if (!body.statements.length)
      bodyKind =
        ts.isConstructorDeclaration(node) &&
        node.parameters.some((parameter) =>
          ts.isParameterPropertyDeclaration(parameter, node),
        )
          ? "present"
          : "empty";
    else if (
      body.statements.length === 1 &&
      ts.isThrowStatement(body.statements[0]!) &&
      /["'`]Not implemented["'`]/i.test(print(obs, body.statements[0], file))
    )
      bodyKind = "fail-fast";
  }
  if (unparsed) bodyKind = "unparsed";
  let moduleScoped = !!sourceModule(obs, file);
  for (
    let ancestor: ts.Node | undefined = node.parent;
    ancestor && moduleScoped;
    ancestor = ancestor.parent
  )
    if (
      ts.isModuleDeclaration(ancestor) &&
      (ts.isStringLiteral(ancestor.name) ||
        ancestor.flags & ts.NodeFlags.GlobalAugmentation)
    )
      moduleScoped = false;
  if (
    moduleScoped &&
    (ts.isFunctionDeclaration(node) ||
      ts.isClassDeclaration(node) ||
      (ts.isVariableDeclaration(node) &&
        !!node.initializer &&
        (ts.isArrowFunction(node.initializer) ||
          ts.isFunctionExpression(node.initializer))))
  )
    obs.originIndependentTargets.add(id);
  obs.nodes.push({
    id,
    name,
    qualifiedName,
    ...(moduleScoped ? { moduleScoped: true } : {}),
    kind,
    span: span(node, file),
    signature,
    declarationHash: hash(signature),
    body: bodyKind,
    bodyHash:
      bodyKind === "unparsed"
        ? null
        : ts.isEnumDeclaration(node)
          ? hash(print(obs, node, file))
          : printedBody === null
            ? null
            : hash(printedBody),
  });
  obs.nodeIds.set(node, id);
  if (kind === "binding") obs.bindingIds.add(id);
  if (body || kind === "class") obs.implemented.add(id);
  if (
    (ts.isVariableDeclaration(node) ||
      ts.isPropertyDeclaration(node) ||
      ts.isPropertyAssignment(node)) &&
    node.initializer
  )
    obs.nodeIds.set(node.initializer, id);
  if (ts.isBinaryExpression(node)) {
    obs.nodeIds.set(node.left, id);
    obs.nodeIds.set(node.right, id);
    obs.nodeIds.set(unwrap(node.right), id);
  }
  obs.edges.push({
    from: owner,
    to: id,
    targetName: name,
    kind: "contains",
    resolution: "resolved",
    span: span(node, file),
  });
  return { id, scope: [...scope, name] };
}
