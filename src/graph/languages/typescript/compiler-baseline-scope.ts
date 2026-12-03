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
 * declaration can differ in the real program. Declarations inside a
 * function, block or callback never merge, so answers about them stand.
 */
export interface SectionScope {
  /** Whether the section's own top-level declarations are global. */
  exposed: boolean;
  /** Whether it declares a string-named module, which can augment others. */
  augments: boolean;
  /** Names it declares where another section's declarations can merge. */
  names: ReadonlySet<string>;
}

export function sectionScope(source: ts.SourceFile): SectionScope {
  const names = new Set<string>();
  let augments = false;
  let global = false;
  const collect = (statements: readonly ts.Statement[], shared: boolean) => {
    for (const statement of statements) {
      if (!ts.isModuleDeclaration(statement)) {
        if (shared) declaredNames(statement, names);
        continue;
      }
      const isGlobal =
        (statement.flags & ts.NodeFlags.GlobalAugmentation) !== 0;
      const isNamed = ts.isStringLiteral(statement.name);
      augments ||= isNamed;
      global ||= isGlobal;
      const inside = shared || isGlobal || isNamed;
      // `namespace A.B {}` nests one declaration per name.
      let declaration = statement;
      for (;;) {
        if (inside && !isGlobal && ts.isIdentifier(declaration.name))
          names.add(declaration.name.text);
        const body = declaration.body;
        if (body && ts.isModuleDeclaration(body)) declaration = body;
        else {
          if (body && ts.isModuleBlock(body)) collect(body.statements, inside);
          break;
        }
      }
    }
  };
  // The binder (run by the checker) marks a CommonJS file as a module.
  const script =
    !ts.isExternalModule(source) &&
    !(source as { commonJsModuleIndicator?: ts.Node }).commonJsModuleIndicator;
  collect(source.statements, script);
  return { exposed: script || global, augments, names };
}

function declaredNames(statement: ts.Statement, names: Set<string>): void {
  const bind = (name: ts.BindingName) => {
    if (ts.isIdentifier(name)) names.add(name.text);
    else
      for (const element of name.elements)
        if (!ts.isOmittedExpression(element)) bind(element.name);
  };
  if (ts.isVariableStatement(statement))
    for (const declaration of statement.declarationList.declarations)
      bind(declaration.name);
  else if (
    (ts.isFunctionDeclaration(statement) ||
      ts.isClassDeclaration(statement) ||
      ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      ts.isEnumDeclaration(statement) ||
      ts.isImportEqualsDeclaration(statement)) &&
    statement.name
  )
    names.add(statement.name.text);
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

// Identity segments for a function body, block, case clause or callback
// (symbols.ts scopeOf): what is declared there is never merged.
const localScope = /\[(?:local\]|callback:|block:|case:)/;

/**
 * Whether the declaration with this identity (symbols.ts identityOf) can
 * merge with, or be shadowed by, a declaration named in `others`; "any"
 * when another section's declarations are unknown.
 */
export function mayMerge(
  identity: string,
  others: ReadonlySet<string> | "any",
): boolean {
  return (
    !localScope.test(identity) &&
    (others === "any" || identity.split(".").some((part) => others.has(part)))
  );
}
