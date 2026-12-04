// SPDX-License-Identifier: MIT
import ts from "typescript";

/**
 * Lookup ownership across the sections of one compiler test program.
 *
 * A transcript's input files form one program. Declarations in a script's
 * global scope, a global augmentation, an ambient module, a namespace or an
 * enum merge with same-named declarations of other files: two
 * `interface I` become one, and `namespace N` in another file adds members
 * that a name inside `namespace N` finds before an outer one. Recovery
 * analyses each section alone. So an answer from a reference to its target
 * stands only when no other section can declare the same name in a merged
 * scope that the lookup searches up to the target, or merge with the
 * target or a declaration enclosing it.
 *
 * A merged scope is named by its key: "" for the global scope, "N" or
 * "N.M" for a namespace or enum reached from it, and "module" (and
 * "module.N") for a module's own scope and module bodies, which only an
 * augmentation reaches. Function and block scopes never merge, so answers
 * that lookup finds there stand.
 */
export interface SectionScope {
  /** Whether it declares a string-named module, which can augment others. */
  augments: boolean;
  /** `scope key \0 name` for each name it declares in a merged scope. */
  declared: ReadonlySet<string>;
}

/** Names whose declaration in one merged scope would change an answer. */
export interface Risk {
  scope: string;
  names: readonly string[];
}

const MODULE = "module";
/** Whether the scope with this key is reached only by an augmentation. */
export const moduleLevel = (scope: string): boolean =>
  scope === MODULE || scope.startsWith(`${MODULE}.`);

/** Whether the binder (run by the checker) found a script, not a module. */
const isScript = (source: ts.SourceFile): boolean =>
  !ts.isExternalModule(source) &&
  !(source as { commonJsModuleIndicator?: ts.Node }).commonJsModuleIndicator;

/**
 * What a section declares where other sections can merge. `restore` spells
 * names the compiler saw renamed (rename.ts) as the source does.
 */
export function sectionScope(
  source: ts.SourceFile,
  restore: (name: string) => string,
): SectionScope {
  const script = isScript(source);
  const declared = new Set<string>();
  let augments = false;
  const visit = (node: ts.Node): void => {
    if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name))
      augments = true;
    const name = declaredName(node);
    if (name !== undefined) {
      const scope = declarationScope(node, script);
      if (scope !== undefined) declared.add(`${scope}\0${restore(name)}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { augments, declared };
}

/**
 * What another section would have to declare to change the answer from
 * `reference` (looked up by the names in `lookedUp`) to `target`:
 *
 * - the name of the target, or of a declaration enclosing it, in the merged
 *   scope where it is declared (up to the first one declared locally);
 * - a looked-up name in each merged scope the lookup searches until it
 *   reaches a scope that holds the target.
 *
 * `restore` is as above.
 */
export function lookupRisks(
  reference: ts.Node,
  target: ts.Node,
  lookedUp: readonly string[],
  restore: (name: string) => string,
): Risk[] {
  const script = isScript(reference.getSourceFile());
  const risks: Risk[] = [];
  for (let node = target; !ts.isSourceFile(node); node = node.parent) {
    if (
      declaredName(node) === undefined &&
      !ts.isClassElement(node) &&
      !ts.isTypeElement(node)
    )
      continue;
    const name = ts.getNameOfDeclaration(node as ts.Declaration);
    if (!name || !hasText(name)) continue;
    const scope = declarationScope(node, script);
    if (scope === undefined) break;
    risks.push({ scope, names: [restore(name.text)] });
  }
  const names = lookedUp.map(restore);
  for (let node: ts.Node = reference; ; node = node.parent) {
    const scope = scopeKey(node, script);
    if (scope !== undefined) risks.push({ scope, names });
    if (encloses(node, target) || ts.isSourceFile(node)) return risks;
  }
}

const hasText = (
  name: ts.DeclarationName,
): name is
  | ts.Identifier
  | ts.PrivateIdentifier
  | ts.StringLiteralLike
  | ts.NumericLiteral =>
  ts.isIdentifier(name) ||
  ts.isPrivateIdentifier(name) ||
  ts.isStringLiteralLike(name) ||
  ts.isNumericLiteral(name);

const encloses = (outer: ts.Node, inner: ts.Node) => {
  for (let node: ts.Node | undefined = inner; node; node = node.parent)
    if (node === outer) return true;
  return false;
};

/** The key of the merged scope a declaration binds its name in, if any. */
function declarationScope(
  declaration: ts.Node,
  script: boolean,
): string | undefined {
  // An enum member's scope is its enum, merged with the enum's other bodies.
  if (ts.isEnumMember(declaration)) return scopeKey(declaration.parent, script);
  return scopeKey(scopeOf(declaration), script);
}

/**
 * The key of a scope that can gain declarations from another file, or
 * undefined for a function, block or other local scope.
 */
function scopeKey(scope: ts.Node, script: boolean): string | undefined {
  if (ts.isSourceFile(scope)) return script ? "" : MODULE;
  if (ts.isEnumDeclaration(scope)) return qualified(scope, scope, script);
  if (!ts.isModuleBlock(scope)) return undefined;
  const innermost = scope.parent;
  if ((innermost.flags & ts.NodeFlags.GlobalAugmentation) !== 0) return "";
  if (ts.isStringLiteral(innermost.name)) return MODULE;
  // `namespace A.B {}` nests one declaration per name.
  let outermost = innermost;
  while (ts.isModuleDeclaration(outermost.parent)) outermost = outermost.parent;
  return qualified(outermost, innermost, script);
}

/** The key of the scope `inner` opens, from `outer` (its outermost name). */
function qualified(
  outer: ts.ModuleDeclaration | ts.EnumDeclaration,
  inner: ts.ModuleDeclaration | ts.EnumDeclaration,
  script: boolean,
): string | undefined {
  const base = declarationScope(outer, script);
  if (base === undefined) return undefined;
  const names: string[] = [];
  for (let node = inner; ; node = node.parent as ts.ModuleDeclaration) {
    names.unshift(node.name.text);
    if (node === outer) break;
  }
  return [base, ...names].filter(Boolean).join(".");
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
    (ts.isVariableDeclaration(node) ||
      ts.isBindingElement(node) ||
      ts.isEnumMember(node)) &&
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

const typeScriptSource = /(?<!\.d)\.[cm]?tsx?$/i;
const javaScript = /\.[cm]?jsx?$/i;
const stem = (name: string) => name.replace(/(?:\.d)?\.[cm]?[jt]sx?$/i, "");

/**
 * The program each section belongs to. A harness baseline lists its input
 * files, then the JavaScript and declarations emitted from them, which are
 * not compiled with the inputs. Output starts only where there is
 * affirmative evidence: JavaScript emitted from an earlier TypeScript
 * source (`a.js` after `a.ts`). A declaration file alone could be an input
 * (`a.d.ts` beside `a.ts`), so it never starts the output. Other formats
 * hold inputs only.
 */
export function programOf(
  names: readonly string[],
  withOutput: boolean,
): string[] {
  const output = withOutput
    ? names.findIndex(
        (name, index) =>
          javaScript.test(name) &&
          names
            .slice(0, index)
            .some(
              (earlier) =>
                typeScriptSource.test(earlier) && stem(earlier) === stem(name),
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
