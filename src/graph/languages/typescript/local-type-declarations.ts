// SPDX-License-Identifier: MIT
import ts from "typescript";

type LocalTypeDeclaration = ts.TypeAliasDeclaration | ts.InterfaceDeclaration;
type Scope = ts.Block | ts.CaseBlock;

function scopeOf(declaration: ts.Node): Scope | undefined {
  const parent = declaration.parent;
  if (ts.isBlock(parent)) return parent;
  if (ts.isCaseClause(parent) || ts.isDefaultClause(parent))
    return parent.parent;
  return undefined;
}

/** The same SwitchStatement case block owns declarations from every clause. */
const byScope = new WeakMap<Scope, Map<string, ts.Node[]>>();

function namesIn(scope: Scope): Map<string, ts.Node[]> {
  const cached = byScope.get(scope);
  if (cached) return cached;
  const names = new Map<string, ts.Node[]>();
  const add = (name: string, node: ts.Node) => {
    const entries = names.get(name);
    if (entries) entries.push(node);
    else names.set(name, [node]);
  };
  if (ts.isBlock(scope) && ts.isFunctionLike(scope.parent))
    for (const parameter of scope.parent.typeParameters ?? [])
      add(parameter.name.text, parameter);
  const statements = ts.isBlock(scope)
    ? scope.statements
    : scope.clauses.flatMap((clause) => clause.statements);
  for (const statement of statements)
    if (
      ts.isTypeAliasDeclaration(statement) ||
      ts.isInterfaceDeclaration(statement) ||
      ts.isClassDeclaration(statement) ||
      ts.isEnumDeclaration(statement) ||
      ts.isModuleDeclaration(statement) ||
      ts.isImportEqualsDeclaration(statement)
    ) {
      if (statement.name && ts.isIdentifier(statement.name))
        add(statement.name.text, statement);
    }
  byScope.set(scope, names);
  return names;
}

/**
 * Declarations that may share one name in a block: interfaces merged with
 * each other and with at most one class, or enums merged with each other.
 * Any other pair is an invalid duplicate.
 */
function compatible(declarations: readonly ts.Node[]): boolean {
  if (declarations.length <= 1) return true;
  if (declarations.every(ts.isEnumDeclaration)) return true;
  return (
    declarations.filter(ts.isClassDeclaration).length <= 1 &&
    declarations.every(
      (node) => ts.isInterfaceDeclaration(node) || ts.isClassDeclaration(node),
    )
  );
}

/** The block that holds a type name's declaration; none outside a body. */
function localScope(declaration: ts.Declaration): Scope | undefined {
  if (ts.isTypeParameterDeclaration(declaration)) {
    const owner = declaration.parent;
    const body = ts.isFunctionLike(owner)
      ? (owner as { body?: ts.Node }).body
      : undefined;
    return body && ts.isBlock(body) ? body : undefined;
  }
  if (
    ts.isTypeAliasDeclaration(declaration) ||
    ts.isInterfaceDeclaration(declaration) ||
    ts.isClassDeclaration(declaration) ||
    ts.isEnumDeclaration(declaration)
  )
    return scopeOf(declaration);
  return undefined;
}

/**
 * The checker can return only the first declaration of an invalid duplicate
 * as the symbol at a use. Check the whole lexical scope before offering it.
 */
export function hasLocalTypeAnchor(declaration: LocalTypeDeclaration): boolean {
  const scope = scopeOf(declaration);
  return (
    scope !== undefined &&
    compatible(namesIn(scope).get(declaration.name.text) ?? [])
  );
}

/**
 * Whether a type name's declarations include one in a block that also holds
 * an incompatible declaration of the same name. A type reference to that name
 * is then unproven, whichever declaration the checker returned.
 */
export function inDuplicateLocalType(
  declarations: readonly ts.Declaration[] | undefined,
): boolean {
  return (declarations ?? []).some((declaration) => {
    const scope = localScope(declaration);
    const name = (declaration as { name?: ts.Node }).name;
    return (
      scope !== undefined &&
      name !== undefined &&
      ts.isIdentifier(name) &&
      !compatible(namesIn(scope).get(name.text) ?? [])
    );
  });
}
