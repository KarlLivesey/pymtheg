// SPDX-License-Identifier: MIT
import ts from "typescript";

type LocalTypeDeclaration = ts.TypeAliasDeclaration | ts.InterfaceDeclaration;
type Scope = ts.Block | ts.CaseBlock;

function scopeOf(declaration: LocalTypeDeclaration): Scope | undefined {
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
 * The checker can return only the first declaration of an invalid duplicate
 * as the symbol at a use. Check the whole lexical scope before offering it.
 */
export function hasLocalTypeAnchor(declaration: LocalTypeDeclaration): boolean {
  const scope = scopeOf(declaration);
  if (!scope) return false;
  const declarations = namesIn(scope).get(declaration.name.text);
  if (declarations?.length === 1) return true;
  // Interfaces can merge with each other and with a single class. Their
  // multiple declarations stay visible to the ordinary candidate-set rules.
  return (
    ts.isInterfaceDeclaration(declaration) &&
    declarations !== undefined &&
    declarations.filter(ts.isClassDeclaration).length <= 1 &&
    declarations.every(
      (node) => ts.isInterfaceDeclaration(node) || ts.isClassDeclaration(node),
    )
  );
}
