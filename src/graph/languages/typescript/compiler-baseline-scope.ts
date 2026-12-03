// SPDX-License-Identifier: MIT
import ts from "typescript";

/**
 * Global scope shared by the sections of one compiler test program.
 *
 * A transcript's input files form one program. Script files, global
 * augmentations and ambient modules merge same-named declarations across
 * files: two `interface I` become one, and `namespace N` in one file adds
 * members that a name inside `namespace N` of another file finds first.
 * Recovery analyses each section alone, so an answer that rests on such a
 * declaration can differ in the real program. A declaration in a function
 * or (unless hoisted) a block never merges, so answers about it stand.
 */
export interface SectionScope {
  /** Whether it declares a string-named module, which can augment others. */
  augments: boolean;
  /** Names it declares where another section's declarations can merge. */
  names: ReadonlySet<string>;
}

/** A declaration another section can merge with or shadow. */
export interface Mergeable {
  /** Its name and the names of the declarations enclosing it. */
  names: readonly string[];
  /** Only another section's augmentation of this module can reach it. */
  moduleLevel: boolean;
}

/** Whether the binder (run by the checker) found a script, not a module. */
export const isScript = (source: ts.SourceFile): boolean =>
  !ts.isExternalModule(source) &&
  !(source as { commonJsModuleIndicator?: ts.Node }).commonJsModuleIndicator;

/**
 * What a section declares where others can merge. `restore` spells names
 * the compiler saw renamed (rename.ts) as the source does.
 */
export function sectionScope(
  source: ts.SourceFile,
  restore: (name: string) => string,
): SectionScope {
  const script = isScript(source);
  const names = new Set<string>();
  let augments = false;
  const visit = (node: ts.Node): void => {
    if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name))
      augments = true;
    const declared = declaredName(node);
    if (declared !== undefined && sharedScope(node, script) === "global")
      names.add(restore(declared));
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { augments, names };
}

/**
 * Each symbol whose declaration another section can merge with, by key,
 * given the file's symbol keys (symbols.ts keysOf) and `restore` as above.
 */
export function mergeableDeclarations(
  source: ts.SourceFile,
  keys: ReadonlyMap<ts.Node, string>,
  restore: (name: string) => string,
): Map<string, Mergeable> {
  const script = isScript(source);
  const mergeable = new Map<string, Mergeable>();
  for (const [node, key] of keys) {
    const scope = ts.isSourceFile(node) ? undefined : sharedScope(node, script);
    if (scope)
      mergeable.set(key, {
        names: enclosingNames(node).map(restore),
        moduleLevel: scope === "module",
      });
  }
  return mergeable;
}

/**
 * Whether a declaration can merge across files: "global" in a script's
 * global scope, a global augmentation, an ambient module or a namespace in
 * one of those; "module" at a module's top level, where only an
 * augmentation of the module reaches it; undefined in a local scope.
 */
function sharedScope(
  declaration: ts.Node,
  script: boolean,
): "global" | "module" | undefined {
  const scope = scopeOf(declaration);
  if (ts.isSourceFile(scope)) return script ? "global" : "module";
  if (!ts.isModuleBlock(scope)) return undefined;
  const namespace = scope.parent;
  if (
    (namespace.flags & ts.NodeFlags.GlobalAugmentation) !== 0 ||
    ts.isStringLiteral(namespace.name)
  )
    return "global";
  return sharedScope(namespace, script);
}

/**
 * The scope that holds a declaration's binding: the source file, a module
 * block, a function or a block. `var` and function declarations belong to
 * the enclosing function or file wherever they are written (block-level
 * functions as in sloppy JavaScript, the conservative reading); `let`,
 * `const`, classes and the rest belong to their block. A member belongs
 * where the declaration that holds it does.
 */
function scopeOf(declaration: ts.Node): ts.Node {
  let hoisted = isHoisted(declaration);
  for (let node = declaration.parent; ; node = node.parent) {
    if (
      ts.isSourceFile(node) ||
      ts.isModuleBlock(node) ||
      ts.isFunctionLike(node) ||
      ts.isClassStaticBlockDeclaration(node)
    )
      return node;
    if (!hoisted && isBlockScope(node)) return node;
    if (
      ts.isVariableDeclaration(node) ||
      ts.isClassLike(node) ||
      ts.isEnumDeclaration(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isModuleDeclaration(node)
    )
      hoisted = isHoisted(node);
  }
}

const isHoisted = (node: ts.Node) =>
  ts.isFunctionDeclaration(node) ||
  (ts.isVariableDeclaration(node) &&
    ts.isVariableDeclarationList(node.parent) &&
    (node.parent.flags & ts.NodeFlags.BlockScoped) === 0);

const isBlockScope = (node: ts.Node) =>
  ts.isBlock(node) ||
  ts.isCaseBlock(node) ||
  ts.isForStatement(node) ||
  ts.isForInStatement(node) ||
  ts.isForOfStatement(node) ||
  ts.isCatchClause(node);

/** The name a declaration binds in its scope, if it is a plain name. */
function declaredName(node: ts.Node): string | undefined {
  if (
    (ts.isVariableDeclaration(node) || ts.isBindingElement(node)) &&
    ts.isIdentifier(node.name)
  )
    return node.name.text;
  if (
    (ts.isFunctionDeclaration(node) ||
      ts.isClassDeclaration(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isEnumDeclaration(node) ||
      ts.isImportEqualsDeclaration(node) ||
      ts.isModuleDeclaration(node)) &&
    node.name &&
    ts.isIdentifier(node.name) &&
    (node.flags & ts.NodeFlags.GlobalAugmentation) === 0
  )
    return node.name.text;
  return undefined;
}

/** The names of a declaration and of every declaration that encloses it. */
function enclosingNames(declaration: ts.Node): string[] {
  const names: string[] = [];
  for (let node = declaration; !ts.isSourceFile(node); node = node.parent) {
    const name = ts.getNameOfDeclaration(node as ts.Declaration);
    if (
      name &&
      (ts.isIdentifier(name) ||
        ts.isPrivateIdentifier(name) ||
        ts.isStringLiteralLike(name) ||
        ts.isNumericLiteral(name))
    )
      names.push(name.text);
  }
  return names;
}

const emittedExtension = /\.(?:d\.[cm]?ts|[cm]?jsx?)$/i;
const sourceStem = (name: string) =>
  name.replace(/(?:\.d)?\.[cm]?[jt]sx?$/i, "");

/**
 * The program each section belongs to. A harness baseline lists its input
 * files, then the JavaScript and declarations emitted from them, which are
 * not compiled with the inputs. Output starts at the first section emitted
 * from an earlier one (`a.js` after `a.ts`). Other formats hold inputs only.
 */
export function programOf(
  names: readonly string[],
  withOutput: boolean,
): string[] {
  const output = withOutput
    ? names.findIndex(
        (name, index) =>
          emittedExtension.test(name) &&
          names
            .slice(0, index)
            .some(
              (earlier) =>
                earlier !== name && sourceStem(earlier) === sourceStem(name),
            ),
      )
    : -1;
  return names.map((name, index) =>
    output < 0 || index < output
      ? "input"
      : /\.d\.[cm]?ts$/i.test(name)
        ? "declarations"
        : "javascript",
  );
}
