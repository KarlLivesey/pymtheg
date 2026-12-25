// SPDX-License-Identifier: MIT
// What a file declares, and which names each declaration says outward: what a
// file that uses it can come to read through it.
import ts from "typescript";
import { moduleKindOf } from "./analysis-common.js";

/** Stands for every name: of a module whose exports are not written singly. */
export const EVERY_NAME = "*";

/** The namespace that says what elements are, global or of the module that the
 * compiler imports for them. */
export const JSX_NAMESPACE = "JSX";

export interface Declared {
  readonly names: readonly string[];
  /** The top-level statement it is written in. */
  readonly statement: ts.Node;
  readonly node: ts.Node;
  readonly exported: boolean;
  /** A type, or what changes one: the checker's surface (scoped-checker.ts)
   * describes only what is inferred. */
  readonly type: boolean;
  /** Seen without an import. */
  readonly global: boolean;
  /** Merges with a declaration of the module it is written for. */
  readonly merges: boolean;
  /** The names it says where a type is written, or what one is made of. */
  readonly types: ReadonlySet<string>;
  /** Those in a value or a body that its type is inferred from. */
  readonly values: ReadonlySet<string>;
  /** It is or makes a class, which others know by its place alone. */
  readonly makesClass: boolean;
}

const hasModifier = (node: ts.Node, kind: ts.SyntaxKind) =>
  ts.canHaveModifiers(node) &&
  !!ts.getModifiers(node)?.some((modifier) => modifier.kind === kind);

const jsDocOf = (node: ts.Node) =>
  (node as ts.Node & { jsDoc?: readonly ts.JSDoc[] }).jsDoc ?? [];

/** A name that is written to declare, or that only its own type, object,
 * parameter list or pattern knows. */
function isOwnName(name: ts.Identifier): boolean {
  const { parent } = name as { parent?: ts.Node };
  if (!parent) return false;
  if (ts.isBindingElement(parent)) return parent.propertyName === name;
  return (
    (ts.isPropertySignature(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isAccessor(parent) ||
      ts.isEnumMember(parent) ||
      ts.isParameter(parent) ||
      ts.isTypeParameterDeclaration(parent) ||
      ts.isNamedTupleMember(parent) ||
      ts.isInterfaceDeclaration(parent) ||
      ts.isTypeAliasDeclaration(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isEnumDeclaration(parent) ||
      ts.isModuleDeclaration(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isVariableDeclaration(parent) ||
      ts.isJsxAttribute(parent)) &&
    parent.name === name
  );
}
/** The name `node` is, where that can be another declaration's. A name after a
 * dot or in brackets can: a global is a member of `globalThis`. */
function nameOf(node: ts.Node): string | undefined {
  if (ts.isIdentifier(node)) return isOwnName(node) ? undefined : node.text;
  // An element's type is looked up in a namespace of this name.
  if (
    ts.isJsxOpeningElement(node) ||
    ts.isJsxSelfClosingElement(node) ||
    ts.isJsxFragment(node)
  )
    return JSX_NAMESPACE;
  if (!ts.isStringLiteralLike(node)) return undefined;
  const { parent } = node as { parent?: ts.Node };
  return parent &&
    (ts.isElementAccessExpression(parent) || ts.isLiteralTypeNode(parent))
    ? node.text
    : undefined;
}

/** Every name written in `node`, the types of a comment among them. */
function everyName(node: ts.Node, into: Set<string>): void {
  const name = nameOf(node);
  if (name !== undefined) into.add(name);
  for (const comment of jsDocOf(node)) everyName(comment, into);
  ts.forEachChild(node, (child) => everyName(child, into));
}
const written = new WeakMap<ts.SourceFile, ReadonlySet<string>>();
/** Every name a file writes that can be another declaration's. */
export function namesWritten(source: ts.SourceFile): ReadonlySet<string> {
  let known = written.get(source);
  if (!known) {
    const names = new Set<string>();
    everyName(source, names);
    written.set(source, (known = names));
  }
  return known;
}

/**
 * The names a declaration says outward: the types it writes, and the body or
 * the value where no type is written. A function with a written result says
 * nothing of its body.
 */
function said(node: ts.Node, into: Said, inType: boolean): void {
  for (const comment of jsDocOf(node)) everyName(comment, into.types);
  const own = nameOf(node);
  if (own !== undefined) (inType ? into.types : into.values).add(own);
  const within =
    inType ||
    ts.isTypeNode(node) ||
    ts.isHeritageClause(node) ||
    ts.isComputedPropertyName(node);
  const say = (part: ts.Node) => said(part, into, within);
  if (ts.isClassLike(node)) into.makesClass = true;
  if (ts.isFunctionLike(node)) {
    node.typeParameters?.forEach(say);
    node.parameters.forEach(say);
    if (node.name && !ts.isIdentifier(node.name)) say(node.name);
    const rest =
      node.type ?? (node as ts.SignatureDeclaration & { body?: ts.Node }).body;
    if (rest) say(rest);
  } else if (
    (ts.isVariableDeclaration(node) ||
      ts.isPropertyDeclaration(node) ||
      ts.isParameter(node)) &&
    node.type
  ) {
    // The name can be a pattern, or read another file's constant.
    if (!ts.isIdentifier(node.name)) say(node.name);
    say(node.type);
  } else ts.forEachChild(node, say);
}
interface Said {
  readonly types: Set<string>;
  readonly values: Set<string>;
  makesClass: boolean;
}
const nothingSaid = (): Said => ({
  types: new Set(),
  values: new Set(),
  makesClass: false,
});

const namesOf = (name: ts.BindingName): string[] =>
  ts.isIdentifier(name)
    ? [name.text]
    : name.elements.flatMap((element) =>
        ts.isOmittedExpression(element) ? [] : namesOf(element.name),
      );

/** The name an assignment outside a function puts something on
 * (`f.member = …`), or every one where it is the module's exports. */
function assigned(statement: ts.Statement): string | undefined {
  if (
    !ts.isExpressionStatement(statement) ||
    !ts.isBinaryExpression(statement.expression) ||
    statement.expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken
  )
    return undefined;
  let left: ts.Expression = statement.expression.left;
  while (
    ts.isPropertyAccessExpression(left) ||
    ts.isElementAccessExpression(left)
  )
    left = left.expression;
  if (!ts.isIdentifier(left)) return undefined;
  return left.text === "exports" || left.text === "module"
    ? EVERY_NAME
    : left.text;
}

const isType = (statement: ts.Node) =>
  ts.isInterfaceDeclaration(statement) ||
  ts.isTypeAliasDeclaration(statement) ||
  ts.isClassDeclaration(statement) ||
  ts.isEnumDeclaration(statement) ||
  ts.isModuleDeclaration(statement);

function list(source: ts.SourceFile): Declared[] {
  const found: Declared[] = [];
  const walk = (
    statements: readonly ts.Statement[],
    global: boolean,
    merges: boolean,
    outer?: ts.Statement,
  ) => {
    for (const each of statements) {
      const statement = outer ?? each;
      const exported = hasModifier(each, ts.SyntaxKind.ExportKeyword);
      const one = (
        names: readonly string[],
        node: ts.Node,
        kind: { exported?: boolean; type?: boolean } = {},
      ) => {
        const says = nothingSaid();
        for (const comment of jsDocOf(each)) everyName(comment, says.types);
        // The surface shows what a class infers, of these what is in values.
        said(node, says, !!kind.type && !ts.isClassDeclaration(node));
        found.push({
          names,
          statement,
          node,
          exported: kind.exported ?? exported,
          type: kind.type ?? false,
          global,
          merges,
          ...says,
        });
      };
      if (ts.isVariableStatement(each)) {
        for (const declaration of each.declarationList.declarations)
          one(namesOf(declaration.name), declaration);
      } else if (
        ts.isModuleDeclaration(each) &&
        each.body &&
        ts.isModuleBlock(each.body) &&
        (ts.isStringLiteral(each.name) ||
          each.flags & ts.NodeFlags.GlobalAugmentation)
      ) {
        const named = ts.isStringLiteral(each.name);
        walk(each.body.statements, !named, named, statement);
      } else if (ts.isExportAssignment(each)) {
        one(["default", ...(each.isExportEquals ? [EVERY_NAME] : [])], each, {
          exported: true,
        });
      } else if (ts.isImportEqualsDeclaration(each)) {
        one([each.name.text], each, { type: true });
      } else if (ts.isFunctionDeclaration(each) || isType(each)) {
        const { name } = each as ts.DeclarationStatement;
        const byDefault = hasModifier(each, ts.SyntaxKind.DefaultKeyword);
        one(
          [
            ...(name && ts.isIdentifier(name) ? [name.text] : []),
            ...(byDefault ? ["default"] : []),
          ],
          each,
          { type: isType(each) },
        );
      } else {
        const name = assigned(each);
        if (name)
          one([name], (each as ts.ExpressionStatement).expression, {
            exported: name === EVERY_NAME,
            type: true,
          });
      }
    }
  };
  walk(source.statements, !moduleKindOf(source), false);
  // Types written in comments: a JavaScript file exports them.
  for (const statement of [...source.statements, source.endOfFileToken])
    for (const comment of jsDocOf(statement))
      for (const tag of comment.tags ?? [])
        if (
          (ts.isJSDocTypedefTag(tag) || ts.isJSDocCallbackTag(tag)) &&
          tag.name
        ) {
          const says = nothingSaid();
          everyName(tag, says.types);
          found.push({
            names: [tag.name.text],
            statement,
            node: tag,
            exported: true,
            type: true,
            global: false,
            merges: false,
            ...says,
          });
        }
  return found;
}

const lists = new WeakMap<ts.SourceFile, readonly Declared[]>();
/** What `source` declares at its top level, in program order. */
export function declaredIn(source: ts.SourceFile): readonly Declared[] {
  let known = lists.get(source);
  if (!known) lists.set(source, (known = list(source)));
  return known;
}

/** The names a file's own text gives a new meaning between two versions. */
export interface Changed {
  /** Of its declarations and imports; whether a type is among each. */
  readonly inside: ReadonlyMap<string, boolean>;
  /** That it hands on beside those: from other modules (`EVERY_NAME`: by
   * `export *`), or that it exports no more; whether a type is among each. */
  readonly passedOn: ReadonlyMap<string, boolean>;
}
export function changedNames(
  before: ts.SourceFile,
  now: ts.SourceFile,
): Changed {
  const inside = new Map<string, boolean>();
  const passedOn = new Map<string, boolean>();
  const [old, fresh] = [before, now].map(versions) as [Version, Version];
  for (const kind of ["declared", "imported"] as const)
    for (const name of new Set([...old[kind].keys(), ...fresh[kind].keys()]))
      if (old[kind].get(name) !== fresh[kind].get(name))
        inside.set(
          name,
          kind === "imported" || old.types.has(name) || fresh.types.has(name),
        );
  for (const name of new Set([
    ...old.passedOn.keys(),
    ...fresh.passedOn.keys(),
  ]))
    if (old.passedOn.get(name) !== fresh.passedOn.get(name))
      passedOn.set(name, true);
  // One it no longer exports, or no longer has, was read by others.
  for (const name of old.exported)
    if (!fresh.exported.has(name) && !passedOn.has(name))
      passedOn.set(name, old.types.has(name));
  // A statement that declares nothing can narrow, or assign, any of them.
  if (old.rest !== fresh.rest)
    for (const name of [...old.declared.keys(), ...fresh.declared.keys()])
      inside.set(name, true);
  return { inside, passedOn };
}
type Version = ReturnType<typeof versions>;
function versions(source: ts.SourceFile) {
  const declared = new Map<string, string>();
  const imported = new Map<string, string>();
  const passedOn = new Map<string, string>();
  const types = new Set<string>();
  const exported = new Set<string>();
  const add = (to: Map<string, string>, name: string, text: string) =>
    to.set(name, `${to.get(name) ?? ""}\n${text}`);
  const declaring = new Set<ts.Node>();
  for (const each of declaredIn(source)) {
    const { names, node, statement, type } = each;
    declaring.add(statement);
    // With what stands before the names of a variable (`export`, `const` or
    // `let`, a comment that says its type), and before any other (`@internal`).
    const { parent } = node;
    const text =
      ts.isVariableDeclaration(node) && ts.isVariableDeclarationList(parent)
        ? source.text.slice(
            parent.parent.getStart(source, true),
            parent.declarations[0]!.getStart(source),
          ) + node.getText(source)
        : source.text.slice(node.getStart(source, true), node.end);
    for (const name of names) {
      add(declared, name, text);
      if (type) types.add(name);
      if (each.exported) exported.add(name);
    }
  }
  const rest: string[] = [];
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement)) {
      const from = statement.moduleSpecifier.getText(source);
      const { importClause: clause } = statement;
      if (clause?.name) add(imported, clause.name.text, `${from} default`);
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings))
        add(imported, bindings.name.text, `${from} ${EVERY_NAME}`);
      else
        for (const element of bindings?.elements ?? [])
          add(
            imported,
            element.name.text,
            `${from} ${(element.propertyName ?? element.name).text}`,
          );
    } else if (ts.isExportDeclaration(statement)) {
      const from = statement.moduleSpecifier?.getText(source) ?? "";
      const { exportClause: clause } = statement;
      if (clause && ts.isNamedExports(clause))
        for (const element of clause.elements)
          add(
            passedOn,
            element.name.text,
            `${from} ${(element.propertyName ?? element.name).text}`,
          );
      else add(passedOn, clause?.name.text ?? EVERY_NAME, from);
    } else if (!declaring.has(statement)) rest.push(statement.getText(source));
  }
  return {
    declared,
    exported,
    imported,
    passedOn,
    types,
    rest: rest.join("\n"),
  };
}
