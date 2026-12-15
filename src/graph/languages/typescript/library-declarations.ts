// SPDX-License-Identifier: MIT
/** The library symbol path a declaration names, read from its owners. */
import ts from "typescript";

const nameOf = (node: ts.Node): string | undefined => {
  const name = (node as ts.NamedDeclaration).name;
  return name &&
    (ts.isIdentifier(name) ||
      ts.isStringLiteralLike(name) ||
      ts.isNumericLiteral(name))
    ? name.text
    : undefined;
};
const globalObjectInterfaces = new Set(["Math", "JSON", "Atomics", "Reflect"]);

/** Whether `child` is an operand of the type `parent` composes (not a condition). */
const isTypeOperand = (parent: ts.Node, child: ts.Node): boolean =>
  ts.isParenthesizedTypeNode(parent) ||
  ts.isIntersectionTypeNode(parent) ||
  ts.isUnionTypeNode(parent) ||
  (ts.isConditionalTypeNode(parent) &&
    (child === parent.trueType || child === parent.falseType));

/** How many members named `name` the type literals among a type's operands declare. */
function literalMembers(type: ts.TypeNode, name: string): number {
  if (ts.isTypeLiteralNode(type))
    return type.members.filter((member) => nameOf(member) === name).length;
  if (ts.isParenthesizedTypeNode(type)) return literalMembers(type.type, name);
  if (ts.isIntersectionTypeNode(type) || ts.isUnionTypeNode(type))
    return type.types.reduce(
      (sum, part) => sum + literalMembers(part, name),
      0,
    );
  if (ts.isConditionalTypeNode(type))
    return (
      literalMembers(type.trueType, name) + literalMembers(type.falseType, name)
    );
  return 0;
}

export function inModuleAugmentation(declaration: ts.Declaration): boolean {
  return !!ts.findAncestor(
    declaration.parent,
    (node) =>
      ts.isModuleDeclaration(node) &&
      ts.isStringLiteral(node.name) &&
      ts.isSourceFile(node.parent) &&
      ts.isExternalModule(node.parent),
  );
}

/** Compute the path from the selected declaration, never from the receiver spelling. */
export function declaredSymbol(declaration: ts.Declaration, bundled: boolean) {
  const name = nameOf(declaration);
  if (name === undefined) return undefined;
  let symbol = name;
  let member = false;
  let namedOwner: ts.NamedDeclaration | undefined;
  let literal = false;
  for (let owner = declaration.parent; owner; owner = owner.parent) {
    if (ts.isInterfaceDeclaration(owner) || ts.isClassDeclaration(owner)) {
      const prefix = nameOf(owner);
      if (!prefix) return undefined;
      const staticMember =
        (ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Static) !==
        0;
      const constructor = bundled && /^(.+)Constructor$/.exec(prefix);
      if (constructor) symbol = `${constructor[1]}.${symbol}`;
      else if (bundled && globalObjectInterfaces.has(prefix))
        symbol = `${prefix}.${symbol}`;
      else symbol = `${prefix}${staticMember ? "" : ".prototype"}.${symbol}`;
      member = true;
      namedOwner = owner;
    } else if (ts.isEnumDeclaration(owner)) {
      symbol = `${owner.name.text}.${symbol}`;
      member = true;
      namedOwner = owner;
    } else if (ts.isModuleDeclaration(owner)) {
      if (
        ts.isIdentifier(owner.name) &&
        !(owner.flags & ts.NodeFlags.GlobalAugmentation)
      ) {
        symbol = `${owner.name.text}.${symbol}`;
        member = true;
        namedOwner = owner;
      }
    } else if (ts.isTypeLiteralNode(owner)) {
      // The literal is the alias's (or const's) type, or one operand of it
      // through intersections, unions, conditional branches and parentheses
      // (`type Screen = Bound<Q> & { debug(): void }`), where it is the only
      // literal member of that name: `Screen.debug` names one declaration.
      let child: ts.Node = owner;
      let parent = owner.parent;
      while (isTypeOperand(parent, child)) {
        child = parent;
        parent = parent.parent;
      }
      const prefix =
        (ts.isTypeAliasDeclaration(parent) ||
          (ts.isVariableDeclaration(parent) &&
            parent.parent.flags & ts.NodeFlags.Const)) &&
        parent.type &&
        literalMembers(parent.type, name) === 1 &&
        nameOf(parent);
      if (!prefix) return undefined;
      symbol = `${prefix}.${symbol}`;
      owner = parent;
      member = true;
      literal = true;
    } else if (
      ts.isMappedTypeNode(owner) ||
      ts.isFunctionLike(owner) ||
      ts.isObjectLiteralExpression(owner)
    )
      return undefined;
  }
  return { symbol, member, namedOwner, literal };
}

/** A member of an inline type in an installed alias or factory return. */
export function inlineMemberName(
  declaration: ts.Declaration,
  checker: ts.TypeChecker,
): string | undefined {
  if (
    !ts.isPropertySignature(declaration) &&
    !ts.isMethodSignature(declaration)
  )
    return undefined;
  const type = declaration.parent;
  const member = nameOf(declaration);
  if (!member || !ts.isTypeLiteralNode(type)) return undefined;
  const parent = type.parent;
  if (ts.isTypeReferenceNode(parent)) {
    // A wrapper can nest or replace its argument's properties. Name the
    // alias only when it exposes this very declaration as its own member.
    const alias = parent.parent;
    if (
      !ts.isTypeAliasDeclaration(alias) ||
      alias.type !== parent ||
      !ts.isSourceFile(alias.parent) ||
      !ts.isExternalModule(alias.parent)
    )
      return undefined;
    const owner = checker.getSymbolAtLocation(alias.name);
    if (owner?.declarations?.length !== 1) return undefined;
    const selected = checker.getPropertyOfType(
      checker.getDeclaredTypeOfSymbol(owner),
      member,
    )?.declarations;
    return selected?.length === 1 && selected[0] === declaration
      ? `${alias.name.text}.${member}`
      : undefined;
  }
  const factory = parent;
  if (
    !ts.isFunctionDeclaration(factory) ||
    type !== factory.type ||
    !factory.name ||
    !ts.isSourceFile(factory.parent) ||
    !(ts.getCombinedModifierFlags(factory) & ts.ModifierFlags.Export)
  )
    return undefined;
  const owner = checker.getSymbolAtLocation(factory.name);
  const property = checker.getSymbolAtLocation(declaration.name);
  if (owner?.declarations?.length !== 1 || property?.declarations?.length !== 1)
    return undefined;
  return `ReturnType<typeof ${factory.name.text}>.${member}`;
}

/** Whether a source file exports a declaration's owner, by its own
 * modifiers, a local export alias or `export =` (cached per file). */
export function moduleExportsOwner(
  checker: ts.TypeChecker,
  source: ts.SourceFile,
  owner: ts.NamedDeclaration,
  exportedOwners: WeakMap<ts.SourceFile, ReadonlySet<string>>,
) {
  if (ts.getCombinedModifierFlags(owner) & ts.ModifierFlags.Export) return true;
  const name = nameOf(owner);
  if (name === undefined) return false;
  let owners = exportedOwners.get(source);
  if (!owners) {
    const names = new Set<string>();
    for (const statement of source.statements) {
      // Local names may be exposed by an alias or by `export = Namespace`.
      if (
        ts.isExportDeclaration(statement) &&
        !statement.moduleSpecifier &&
        statement.exportClause &&
        ts.isNamedExports(statement.exportClause)
      )
        for (const binding of statement.exportClause.elements)
          names.add((binding.propertyName ?? binding.name).text);
      else if (
        ts.isExportAssignment(statement) &&
        ts.isIdentifier(statement.expression)
      )
        names.add(statement.expression.text);
    }
    for (const exported of checker
      .getSymbolAtLocation(source)
      ?.exports?.values() ?? []) {
      if (exported.flags & ts.SymbolFlags.Alias) continue;
      for (const declaration of exported.declarations ?? []) {
        if (declaration.getSourceFile() !== source) continue;
        const local = nameOf(declaration);
        if (local !== undefined) names.add(local);
      }
    }
    owners = names;
    exportedOwners.set(source, owners);
  }
  return owners.has(name);
}

/**
 * The non-generic type alias of a mapped type that alone supplies `name` on
 * a receiver:
 * a mapped member has no declaration of its own, so the alias declaring the
 * mapping, with the key, names it. A union receiver is dispatch, and a member
 * another intersection part also supplies is not this one alone.
 */
export function mappedMemberOwner(
  checker: ts.TypeChecker,
  receiver: ts.Type,
  name: string,
): ts.TypeAliasDeclaration | undefined {
  const type = checker.getApparentType(checker.getNonNullableType(receiver));
  if (type.isUnion()) return undefined;
  const owners = (type.isIntersection() ? type.types : [type]).filter((part) =>
    checker.getPropertyOfType(part, name),
  );
  const [owner] = owners;
  if (
    owners.length !== 1 ||
    !owner ||
    !(owner.flags & ts.TypeFlags.Object) ||
    !((owner as ts.ObjectType).objectFlags & ts.ObjectFlags.Mapped)
  )
    return undefined;
  // A generic alias (`Record<K, V>`) takes its keys from the use site's type
  // arguments: the alias does not declare them.
  if (owner.aliasTypeArguments?.length) return undefined;
  const declarations = owner.aliasSymbol?.declarations;
  const declaration = declarations?.length === 1 ? declarations[0] : undefined;
  return declaration &&
    ts.isTypeAliasDeclaration(declaration) &&
    ts.isMappedTypeNode(declaration.type)
    ? declaration
    : undefined;
}
