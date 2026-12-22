// SPDX-License-Identifier: MIT
import { NestingLimit, parsedWithinLimit } from "./nesting-limit.js";
import ts from "typescript";
import { createBuiltins, MODULE } from "./rename-builtins.js";
import { scanModuleNames } from "./rename-dynamic.js";
import {
  NAMES,
  contains,
  createScope,
  isConstBinding,
  type Name,
} from "./rename-scope.js";

/**
 * Same-length renaming of locally bound module-system names in JavaScript.
 *
 * The compiler treats `require("x")`, `module.exports` and `exports.x` in a JS
 * file as CommonJS by name alone, even where the name is bound to the file's
 * own declaration. Instead of chasing values afterwards, every occurrence of
 * `require`/`module`/`exports` is classified with JavaScript's scoping rules
 * (checked against Node itself by test/graph-typescript-scope-oracle.test.mjs):
 *
 * - `real`: the module system's binding: the CommonJS wrapper parameter, a
 *   free name in an ES module, or `const require = createRequire(...)` whose
 *   `createRequire` provably comes from Node's `module`. Left unchanged.
 * - `local`: bound to the file's own declaration. Renamed, in the text handed
 *   to the compiler, to a fresh identifier of the same length.
 * - `uncertain`: decided only at run time (`with`, direct `eval`, or a
 *   reassigned CommonJS wrapper parameter). Renamed to a second fresh name that
 *   is never declared, so the compiler infers nothing through it; the module
 *   reports such calls as unresolved `dynamic-scope`.
 *
 * Offsets are unchanged, so positions stay valid. Fresh names are chosen once
 * per program from all captured texts, so files that import and export a
 * renamed name agree and nothing can collide. Facts restore the original names.
 */
export { NAMES, type Name } from "./rename-scope.js";
export type Classification = "real" | "local" | "uncertain";
export interface Occurrence {
  name: Name;
  start: number;
  end: number;
  classification: Classification;
  /** Why an `uncertain` occurrence is uncertain (default `dynamic-scope`). */
  reason?: string;
  /** A `real` free `require` in an ES module: a bundler assumption, not Node. */
  assumed?: boolean;
}
/** Program-wide replacement names. */
export interface FreshNames {
  local: Record<Name, string>;
  uncertain: Record<Name, string>;
}
export interface Renamed {
  text: string;
  /** Original names renamed in this file. */
  renamed: Name[];
  /** Start offsets of `uncertain` occurrences. */
  uncertain: number[];
  /** Reason per uncertain offset (`dynamic-scope` or `createrequire-base`). */
  reasons: Record<string, string>;
  /** Start offsets of free `require` in ES modules (bundler assumption). */
  assumed: number[];
  /** Set when the file must fail rather than be misread. */
  error?: string;
}

/**
 * What a JS file's text alone decides about its names, whatever fresh names
 * replace them: the occurrences that are renamed or recorded (every one but
 * a plain `real`), read as an ES module or as a script.
 */
export interface ModuleNames {
  esm: boolean;
  occurrences: Occurrence[];
}

const isJs = (path: string) => /\.(c|m)?jsx?$/.test(path);
const LETTERS = "fghjkqvwxzbcdpuyamnorstlei";

/** Fresh same-length names that occur in none of the given texts. */
export function freshNames(texts: readonly string[]): FreshNames {
  const used = new Set<string>();
  const free = (candidate: string) =>
    !used.has(candidate) && !texts.some((text) => text.includes(candidate));
  const swap = (value: string, at: number, letter: string) =>
    value.slice(0, at) + letter + value.slice(at + 1);
  const pick = (name: string): string => {
    for (let first = name.length - 1; first > 0; first--)
      for (const a of LETTERS) {
        const one = swap(name, first, a);
        if (one !== name && free(one)) return (used.add(one), one);
      }
    for (let first = name.length - 1; first > 0; first--)
      for (let second = first - 1; second > 0; second--)
        for (const a of LETTERS)
          for (const b of LETTERS) {
            const two = swap(swap(name, first, a), second, b);
            if (two !== name && free(two)) return (used.add(two), two);
          }
    throw Error(`No fresh identifier of the same length as "${name}"`);
  };
  const local = {} as Record<Name, string>;
  const uncertain = {} as Record<Name, string>;
  for (const name of NAMES) {
    local[name] = pick(name);
    uncertain[name] = pick(name);
  }
  return { local, uncertain };
}

/** Raw prefilter, aware of escaped spellings. */
export const mayMention = (path: string, text: string) =>
  isJs(path) && /require|module|exports|\\u/.test(text);

const parseJs = (path: string, text: string) =>
  parsedWithinLimit(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith(".jsx") ? ts.ScriptKind.JSX : ts.ScriptKind.JS,
  );
/** Whether a JS file is an ES module by its name or its own statements. */
const isEsModule = (path: string, file: ts.SourceFile) =>
  path.endsWith(".mjs") ||
  (!path.endsWith(".cjs") &&
    file.statements.some(
      (statement) =>
        ts.isImportDeclaration(statement) ||
        ts.isExportDeclaration(statement) ||
        ts.isExportAssignment(statement) ||
        (ts.canHaveModifiers(statement) &&
          !!ts
            .getModifiers(statement)
            ?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)),
    ));

/** Classifies every occurrence of the three names in one JS file. */
export function classify(
  path: string,
  text: string,
  options: { esm?: boolean } = {},
): Occurrence[] {
  const file = parseJs(path, text);
  return classifyIn(file, options.esm ?? isEsModule(path, file));
}

/** The `ModuleNames` of a JS file parsed with parent nodes. */
export function moduleNames(
  path: string,
  file: ts.SourceFile,
  esm = isEsModule(path, file),
): ModuleNames {
  return {
    esm,
    occurrences: classifyIn(file, esm).filter(
      ({ classification, assumed }) => classification !== "real" || assumed,
    ),
  };
}

function classifyIn(file: ts.SourceFile, esm: boolean): Occurrence[] {
  const scope = createScope(file, esm);
  const { isStrict, resolve, varScopeOf } = scope;
  const { directEvals, withs, reassigned, names } = scanModuleNames(scope);
  const { isBuiltin, tamperedWith, baseIsThisFile } = createBuiltins(
    scope,
    reassigned,
    (callee) => classification(callee, "require") === "real",
  );

  // ----- classification -----
  const reasons = new Map<ts.Identifier, string>();
  const assumed = new Set<ts.Identifier>();
  const memo = new Map<ts.Identifier, Classification>();
  const pending = new Set<ts.Identifier>();
  function classification(
    occurrence: ts.Identifier,
    name: Name,
  ): Classification {
    const known = memo.get(occurrence);
    if (known) return known;
    // A cycle (createRequire origin through itself) is not provably real.
    if (pending.has(occurrence)) return "local";
    pending.add(occurrence);
    let result: Classification;
    try {
      result = compute(occurrence, name);
    } finally {
      pending.delete(occurrence);
    }
    memo.set(occurrence, result);
    return result;
  }
  function compute(occurrence: ts.Identifier, name: Name): Classification {
    const binding = resolve(occurrence, name);
    for (const statement of withs)
      if (
        contains(statement.statement, occurrence) &&
        contains(binding.scope, statement)
      )
        return "uncertain";
    for (const call of directEvals) {
      const scope = varScopeOf(call);
      // Sloppy direct eval can add a nearer `var` to its function scope.
      const injects =
        !isStrict(call) &&
        contains(scope, occurrence) &&
        contains(binding.scope, scope);
      // Any direct eval can assign a mutable binding it can see.
      const reassigns = binding.mutable && contains(binding.scope, call);
      if (injects || reassigns) return "uncertain";
    }
    if (binding.wrapper) return reassigned.has(name) ? "uncertain" : "real";
    if (binding.free) {
      if (esm && (name === "require" || name === "module"))
        assumed.add(occurrence);
      return "real";
    }
    const declaration = binding.declaration!;
    if (
      name === "require" &&
      ts.isVariableDeclaration(declaration) &&
      isConstBinding(declaration) &&
      ts.isIdentifier(declaration.name) &&
      declaration.initializer &&
      ts.isCallExpression(declaration.initializer) &&
      isBuiltin(declaration.initializer.expression, "createRequire", MODULE)
    ) {
      // The factory could have been replaced in this file.
      if (tamperedWith("createRequire", MODULE)) return "uncertain";
      // The base decides where it resolves: only this file's own location is modelled.
      if (!baseIsThisFile(declaration.initializer.arguments[0])) {
        reasons.set(occurrence, "createrequire-base");
        return "uncertain";
      }
      return "real";
    }
    return "local";
  }

  // ----- occurrences -----
  const isDeclarationName = (node: ts.Identifier) => {
    const parent = node.parent;
    return (
      ((ts.isVariableDeclaration(parent) ||
        ts.isBindingElement(parent) ||
        ts.isParameter(parent)) &&
        parent.name === node) ||
      ((ts.isFunctionDeclaration(parent) ||
        ts.isFunctionExpression(parent) ||
        ts.isClassDeclaration(parent) ||
        ts.isClassExpression(parent)) &&
        parent.name === node)
    );
  };
  const isPropertyName = (node: ts.Identifier) => {
    const parent = node.parent;
    return (
      (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
      (ts.isQualifiedName(parent) && parent.right === node) ||
      (ts.isPropertyAssignment(parent) && parent.name === node) ||
      ((ts.isMethodDeclaration(parent) ||
        ts.isPropertyDeclaration(parent) ||
        ts.isGetAccessorDeclaration(parent) ||
        ts.isSetAccessorDeclaration(parent) ||
        ts.isPropertySignature(parent) ||
        ts.isMethodSignature(parent)) &&
        parent.name === node) ||
      (ts.isBindingElement(parent) && parent.propertyName === node) ||
      ts.isJsxAttribute(parent) ||
      ts.isLabeledStatement(parent) ||
      ts.isBreakOrContinueStatement(parent) ||
      ts.isMetaProperty(parent)
    );
  };
  const occurrences: Occurrence[] = [];
  for (const { node, name } of names) {
    if (isPropertyName(node)) continue;
    const parent = node.parent;
    const start = node.getStart(file);
    // An ES import/export specifier NAME (not a local reference) is renamed
    // uniformly in every JS file, so exporter and importer agree.
    const exportName =
      (ts.isImportSpecifier(parent) && parent.propertyName === node) ||
      (ts.isExportSpecifier(parent) &&
        (parent.parent.parent.moduleSpecifier
          ? true
          : parent.name === node && !!parent.propertyName));
    let kind: Classification;
    if (exportName) kind = "local";
    else {
      kind = classification(node, name);
      // A declaration's own name never stays "real" and never takes the
      // undeclared uncertain name (that name must stay undeclared).
      if (isDeclarationName(node) && kind !== "local") kind = "local";
      if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent))
        if (kind === "uncertain") kind = "local";
    }
    const reason = kind === "uncertain" ? reasons.get(node) : undefined;
    occurrences.push({
      name,
      start,
      end: node.end,
      classification: kind,
      ...(reason ? { reason } : {}),
      ...(kind === "real" && assumed.has(node) ? { assumed: true } : {}),
    });
  }
  return occurrences;
}

/**
 * Renames one JS file's locally bound and uncertain occurrences. Escaped
 * spellings (`require`) cannot be replaced at the same length: such a file
 * fails with a diagnostic instead of being misread. `known` spares the
 * parse, unless it was read as the other kind of module than `esm` says.
 */
export function renameShadowed(
  path: string,
  text: string,
  names: FreshNames,
  options: { esm?: boolean; known?: ModuleNames | undefined } = {},
): Renamed {
  const empty = { renamed: [], uncertain: [], reasons: {}, assumed: [] };
  if (!mayMention(path, text)) return { text, ...empty };
  let occurrences: Occurrence[];
  try {
    const { esm, known } = options;
    ({ occurrences } =
      known && (esm ?? known.esm) === known.esm
        ? known
        : moduleNames(path, parseJs(path, text), esm));
  } catch (error) {
    return {
      text,
      ...empty,
      // Past the nesting limit: its fixed reason (nesting-limit.ts).
      error:
        error instanceof NestingLimit
          ? error.message
          : `Scope analysis of require/module/exports failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  // Declaration names of a real binding stay (e.g. `var require;` alone).
  const renaming = occurrences.filter((o) => o.classification !== "real");
  for (const occurrence of renaming)
    if (occurrence.end - occurrence.start !== occurrence.name.length)
      return {
        text,
        ...empty,
        error: `"${occurrence.name}" at offset ${occurrence.start} is written with an escape sequence; it cannot be renamed in place, and the compiler would misread it as CommonJS`,
      };
  const renamed = new Set<Name>();
  const uncertain: number[] = [];
  const reasons: Record<string, string> = {};
  const assumed = occurrences
    .filter((o) => o.classification === "real" && o.assumed)
    .map((o) => o.start);
  // Each replacement has its name's length, so all of them apply at their
  // original offsets; the text is copied once, not once per occurrence.
  const replacements = new Map<number, string>();
  for (const occurrence of renaming) {
    replacements.set(
      occurrence.start,
      occurrence.classification === "local"
        ? names.local[occurrence.name]
        : names.uncertain[occurrence.name],
    );
    renamed.add(occurrence.name);
    if (occurrence.classification === "uncertain") {
      uncertain.push(occurrence.start);
      if (occurrence.reason) reasons[occurrence.start] = occurrence.reason;
    }
  }
  const parts: string[] = [];
  let from = 0;
  for (const start of [...replacements.keys()].sort((a, b) => a - b)) {
    const replacement = replacements.get(start)!;
    parts.push(text.slice(from, start), replacement);
    from = start + replacement.length;
  }
  parts.push(text.slice(from));
  return {
    text: parts.join(""),
    renamed: [...renamed],
    uncertain,
    reasons,
    assumed,
  };
}

/** Restorers made by `nameRestorer` (for tests: what is stored per file). */
const restorers = new WeakSet<(text: string) => string>();
/**
 * C-64: `restoreNames` over a copy of `names`, for storing beside a source
 * file. Made here, at module level, it closes over the copied strings only:
 * a function made inside the extraction would close over its scope, and so
 * over the program and checker, and lib files outlive every program.
 */
export function nameRestorer(names: FreshNames): (text: string) => string {
  const copy: FreshNames = {
    local: { ...names.local },
    uncertain: { ...names.uncertain },
  };
  for (const table of [copy.local, copy.uncertain])
    for (const value of Object.values(table))
      if (typeof value !== "string")
        throw TypeError("fresh names must be strings");
  const restore = (text: string) => restoreNames(text, copy);
  restorers.add(restore);
  return restore;
}
/** Whether `restore` was made by `nameRestorer` (tests). */
export const isNameRestorer = (restore: unknown): boolean =>
  typeof restore === "function" &&
  restorers.has(restore as (text: string) => string);

/** Puts the original names back into a name or message derived from a renamed file. */
export function restoreNames(value: string, names: FreshNames): string {
  let result = value;
  for (const name of NAMES)
    for (const replacement of [names.local[name], names.uncertain[name]])
      if (result.includes(replacement))
        result = result.replace(
          new RegExp(`(?<![\\w$])${replacement}(?![\\w$])`, "g"),
          name,
        );
  return result;
}
