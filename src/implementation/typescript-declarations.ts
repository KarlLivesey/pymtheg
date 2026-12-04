// SPDX-License-Identifier: MIT
// The declaration pass: module nodes, declarations, export forwards, class
// families and every write that can change a receiver or CommonJS export.
import ts from "typescript";
import { hash } from "../shared/identity.js";
import { importedTarget } from "./typescript-import-targets.js";
import { addDeclaration } from "./typescript-nodes.js";
import {
  beginFile,
  budgetDiagnostic,
  checkBudget,
  rethrowUnlessBudget,
  type TsObservation,
} from "./typescript-observation.js";
import { requireOrigin, requireOrigins } from "./typescript-origins.js";
import { markInstanceMember, markReceiver } from "./typescript-receivers.js";
import {
  commonjsName,
  resolveModule,
  symbolAt,
  unwrap,
  writesModuleExportsMember,
} from "./typescript-syntax.js";

/** Records a `module.exports`/`exports` assignment under its export key. */
function recordCommonjsExport(
  obs: TsObservation,
  file: ts.SourceFile,
  node: ts.BinaryExpression,
  key: string,
) {
  for (const source of key === ""
    ? requireOrigins(obs, node.right)
        .filter((o) => o.name === undefined)
        .map((o) => o.path)
    : []) {
    obs.forwardedModuleObjects.add(file.fileName);
    for (const [a, b] of [
      [file.fileName, source],
      [source, file.fileName],
    ]) {
      const group = obs.exportObjectAliases.get(a!) ?? new Set<string>();
      group.add(b!);
      obs.exportObjectAliases.set(a!, group);
    }
  }
  for (const origin of requireOrigins(obs, node.right))
    if (
      (key && !key.includes(".")) ||
      (key === "" && origin.name !== undefined)
    )
      obs.moduleMemberAliases.push({
        file: file.fileName.slice(1),
        name: key || "*",
        target: origin.path.slice(1),
        ...(origin.name !== undefined ? { targetName: origin.name } : {}),
      });
  const object = unwrap(node.right);
  if (ts.isObjectLiteralExpression(object))
    for (const property of object.properties) {
      if (
        !ts.isShorthandPropertyAssignment(property) &&
        !ts.isPropertyAssignment(property)
      )
        continue;
      const name = property.name;
      if (
        !ts.isIdentifier(name) &&
        !ts.isStringLiteralLike(name) &&
        !ts.isNumericLiteral(name)
      )
        continue;
      const value = ts.isShorthandPropertyAssignment(property)
        ? property.name
        : property.initializer;
      for (const origin of requireOrigins(obs, value))
        obs.moduleMemberAliases.push({
          file: file.fileName.slice(1),
          name: key ? key.split(".")[0]! : name.text,
          target: origin.path.slice(1),
          ...(origin.name !== undefined ? { targetName: origin.name } : {}),
        });
    }
  const forwarded = requireOrigin(obs, node.right);
  if (forwarded?.file) {
    const sources = obs.exportForwards.get(file) ?? new Set<ts.SourceFile>();
    sources.add(forwarded.file);
    obs.exportForwards.set(file, sources);
  }
  const writes = obs.exportWrites.get(file) ?? new Map<string, number>();
  if (
    (key === "" && writes.size > 0) ||
    !(
      ts.isExpressionStatement(node.parent) &&
      ts.isSourceFile(node.parent.parent)
    )
  )
    obs.ambiguousExports.add(file);
  writes.set(key, (writes.get(key) ?? 0) + 1);
  if (key === "" && ts.isObjectLiteralExpression(unwrap(node.right))) {
    for (const property of (unwrap(node.right) as ts.ObjectLiteralExpression)
      .properties)
      if (
        property.name &&
        (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
      )
        writes.set(
          property.name.text,
          (writes.get(property.name.text) ?? 0) + 1,
        );
  }
  if ([...writes.values()].some((count) => count > 1))
    obs.ambiguousExports.add(file);
  obs.exportWrites.set(file, writes);
}

/** Records `export ... from` and local `export { }` forwards for inheritance. */
function recordExportForwards(
  obs: TsObservation,
  file: ts.SourceFile,
  node: ts.ExportDeclaration,
) {
  if (node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
    const resolved = resolveModule(
      obs,
      node.moduleSpecifier.text,
      file.fileName,
    )?.resolvedFileName;
    if (resolved && obs.sourcePaths.has(resolved)) {
      if (node.exportClause && ts.isNamedExports(node.exportClause)) {
        for (const item of node.exportClause.elements)
          if (!item.isTypeOnly) {
            checkBudget(obs);
            obs.inheritanceForwards.push({
              file: file.fileName.slice(1),
              name: item.name.text,
              target: resolved.slice(1),
              targetName: (item.propertyName ?? item.name).text,
            });
          }
      } else if (!node.exportClause)
        obs.inheritanceForwards.push({
          file: file.fileName.slice(1),
          name: "*",
          target: resolved.slice(1),
        });
    }
  } else if (node.exportClause && ts.isNamedExports(node.exportClause)) {
    for (const item of node.exportClause.elements)
      if (!item.isTypeOnly) {
        checkBudget(obs);
        const imported = importedTarget(
          obs,
          item.propertyName ?? item.name,
          true,
          obs.checker.getExportSpecifierLocalTargetSymbol(item),
        );
        if (imported)
          obs.inheritanceForwards.push({
            file: file.fileName.slice(1),
            name: item.name.text,
            target: imported.file,
            targetName: imported.name,
          });
      }
  }
}

/** Records class families and constructors that replace their instance. */
function recordClassFacts(obs: TsObservation, node: ts.Node) {
  if (ts.isClassLike(node)) {
    const bases = (node.heritageClauses ?? [])
      .filter((c) => c.token === ts.SyntaxKind.ExtendsKeyword)
      .flatMap((c) => c.types.map((t) => t.expression));
    if (bases.length) obs.inheritanceFamilies.push({ owner: node, bases });
  }
  if (ts.isClassDeclaration(node))
    for (const clause of node.heritageClauses ?? []) {
      if (clause.token !== ts.SyntaxKind.ExtendsKeyword) continue;
      for (const base of clause.types) {
        let symbol = symbolAt(obs, base.expression);
        if (symbol && symbol.flags & ts.SymbolFlags.Alias)
          symbol = obs.checker.getAliasedSymbol(symbol);
        if (symbol) obs.extendedClasses.add(symbol);
      }
    }
  if (
    ts.isReturnStatement(node) &&
    node.expression &&
    node.expression.kind !== ts.SyntaxKind.ThisKeyword
  ) {
    let enclosing: ts.Node | undefined = node.parent;
    while (enclosing && !ts.isFunctionLike(enclosing))
      enclosing = enclosing.parent;
    if (
      enclosing &&
      ts.isConstructorDeclaration(enclosing) &&
      ts.isClassLike(enclosing.parent)
    ) {
      const owner = enclosing.parent;
      const symbol =
        symbolAt(obs, owner.name ?? owner) ??
        obs.checker.getTypeAtLocation(owner).getSymbol();
      if (symbol) obs.mutated.add(symbol);
    }
  }
}

/** Records assignments, updates and deletes and the receivers they change. */
function recordWrites(obs: TsObservation, file: ts.SourceFile, node: ts.Node) {
  const assigned =
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
      ? node.left
      : (ts.isPrefixUnaryExpression(node) ||
            ts.isPostfixUnaryExpression(node)) &&
          [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(
            node.operator,
          )
        ? node.operand
        : ts.isDeleteExpression(node)
          ? node.expression
          : null;
  if (
    assigned &&
    (writesModuleExportsMember(assigned) ||
      (ts.isIdentifier(assigned) && assigned.text === "exports"))
  )
    obs.exportObjectWrites.add(file.fileName);
  const written = assigned ? symbolAt(obs, assigned) : undefined;
  const definition =
    ts.isBinaryExpression(node) &&
    commonjsName(node.left, unwrap(node.right)) !== null;
  if (ts.isBinaryExpression(node) && assigned) {
    const key = commonjsName(node.left, unwrap(node.right), true);
    if (key !== null) recordCommonjsExport(obs, file, node, key);
  }
  if (written && !definition) obs.mutated.add(written);
  if (
    assigned &&
    !definition &&
    (ts.isPropertyAccessExpression(assigned) ||
      ts.isElementAccessExpression(assigned)) &&
    commonjsName(assigned, assigned, true) === null
  ) {
    const tracked = markInstanceMember(obs, assigned);
    markReceiver(obs, assigned.expression, new Set(), tracked);
  }
  if (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    ts.isIdentifier(node.expression.expression) &&
    ["Object", "Reflect"].includes(node.expression.expression.text) &&
    [
      "assign",
      "defineProperty",
      "defineProperties",
      "setPrototypeOf",
      "set",
      "deleteProperty",
    ].includes(node.expression.name.text) &&
    node.arguments[0]
  )
    markReceiver(obs, node.arguments[0]);
}

function observeFile(obs: TsObservation, file: ts.SourceFile) {
  const fileDiagnostics = obs.program.getSyntacticDiagnostics(file);
  if (fileDiagnostics.length) obs.parseFailures.add(file.fileName);
  const id = `file:${file.fileName.slice(1)}`;
  obs.nodes.push({
    id,
    name: file.fileName.slice(1),
    qualifiedName: file.fileName.slice(1),
    kind: "module",
    span: { file: file.fileName.slice(1), start: 0, end: file.end },
    signature: "module",
    declarationHash: hash("module"),
    body: fileDiagnostics.length ? "unparsed" : "present",
    bodyHash: hash(file.text),
  });
  obs.nodeIds.set(file, id);
  for (const diagnostic of fileDiagnostics)
    obs.diagnostics.push({
      span: {
        file: file.fileName.slice(1),
        start: diagnostic.start ?? 0,
        end: (diagnostic.start ?? 0) + (diagnostic.length ?? 0),
      },
      severity: "error",
      message: ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
    });
  const visit = (node: ts.Node, owner: string, scope: string[]) => {
    checkBudget(obs);
    if (ts.isExportDeclaration(node) && !node.isTypeOnly)
      recordExportForwards(obs, file, node);
    recordClassFacts(obs, node);
    recordWrites(obs, file, node);
    const added =
      node === file ? null : addDeclaration(obs, node, file, owner, scope);
    const currentOwner = added?.id ?? owner;
    obs.owners.set(node, currentOwner);
    const objectBinding =
      (ts.isVariableDeclaration(node) ||
        ts.isPropertyAssignment(node) ||
        ts.isPropertyDeclaration(node)) &&
      node.initializer &&
      ts.isObjectLiteralExpression(unwrap(node.initializer))
        ? node.name.getText(file)
        : ts.isBinaryExpression(node) &&
            ts.isObjectLiteralExpression(unwrap(node.right))
          ? commonjsName(node.left, unwrap(node.right), true)
          : null;
    const childScope =
      added?.scope ?? (objectBinding ? [...scope, objectBinding] : scope);
    ts.forEachChild(node, (child) => visit(child, currentOwner, childScope));
  };
  beginFile(obs, file);
  const firstNode = obs.nodes.length,
    firstEdge = obs.edges.length;
  try {
    visit(file, id, []);
  } catch (error) {
    rethrowUnlessBudget(obs, error);
    obs.declarationFailures.add(file.fileName);
    obs.relationshipFailures.add(file.fileName);
    obs.nodes.splice(firstNode);
    obs.edges.splice(firstEdge);
    obs.nodes[firstNode - 1]!.body = "unparsed";
    obs.nodes[firstNode - 1]!.bodyHash = null;
    budgetDiagnostic(obs, file, "declarations");
  }
}

/** Observes every captured file's declarations and write facts. */
export function observeDeclarations(obs: TsObservation) {
  for (const file of obs.virtual.values()) observeFile(obs, file);
}
