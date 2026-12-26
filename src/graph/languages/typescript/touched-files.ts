// SPDX-License-Identifier: MIT
// Which files an edit that others see touches, by declarations: a file whose
// answers can change uses a declaration that the edit changed, or one that
// says such a one outward, and so on, through any number of files.
import ts from "typescript";
import {
  changedNames,
  type Declared,
  declaredIn,
  EVERY_NAME,
  JSX_NAMESPACE,
  namesWritten,
} from "./touched-declarations.js";
import { declaresGlobalsOtherwise } from "./analysis-workspace.js";

/** What the compiler keeps on a file and a program, and does not declare. */
type Source = ts.SourceFile & {
  imports?: readonly ts.StringLiteralLike[];
  identifiers: ReadonlyMap<string, string>;
};
type Program = ts.Program & {
  getResolvedModuleFromModuleSpecifier(
    name: ts.StringLiteralLike,
  ): ts.ResolvedModuleWithFailedLookupLocations | undefined;
};

export interface TouchingEdit {
  /** The program with the edited file's previous text. */
  readonly before: ts.Program;
  readonly now: ts.Program;
  /** The edited file, by its name in both. */
  readonly file: string;
  /** Whether what the checker infers of a file's exports is as it was. */
  readonly inferredSame: (file: string) => boolean;
}

/** The names a file hands to others that are touched. */
interface Outward {
  /** Certainly, or as far as is known. */
  readonly sure: Set<string>;
  /** Where only an inferred type leads on: not, if that came out the same. */
  readonly inferred: Set<string>;
}

const ALIAS_TEXT =
  ts.TypeFormatFlags.NoTruncation |
  ts.TypeFormatFlags.InTypeAlias |
  ts.TypeFormatFlags.UseFullyQualifiedType;

/**
 * The files of `now`, by their names in it, whose answers the edit can have
 * changed. Undefined where one can be reached that writes no name of it: by a
 * member the compiler asks for itself (`then`, an index), or a global that is
 * no declaration (analysis-workspace.ts).
 */
export function touchedFiles(edit: TouchingEdit): Set<string> | undefined {
  const { before, now, file: edited, inferredSame } = edit;
  const previous = before.getSourceFile(edited);
  const current = now.getSourceFile(edited);
  if (!previous || !current) return undefined;
  const program = now as Program;
  // Both bound: the compiler notes there what is a CommonJS module.
  before.getTypeChecker();
  const checker = now.getTypeChecker();
  const sources = now.getSourceFiles() as readonly Source[];
  /** The file a module name leads to: a project reference's output is given as
   * its source. */
  const target = (name: ts.StringLiteralLike): string | undefined => {
    const resolved =
      program.getResolvedModuleFromModuleSpecifier(name)?.resolvedModule
        ?.resolvedFileName;
    return resolved && (now.getSourceFile(resolved)?.fileName ?? resolved);
  };
  const importers = new Map<string, Set<string>>();
  for (const source of sources)
    for (const name of source.imports ?? []) {
      const to = target(name);
      if (to === undefined) continue;
      const known = importers.get(to);
      if (known) known.add(source.fileName);
      else importers.set(to, new Set([source.fileName]));
    }

  const outward = new Map<string, Outward>();
  const outOf = (file: string) => {
    let known = outward.get(file);
    if (!known)
      outward.set(file, (known = { sure: new Set(), inferred: new Set() }));
    return known;
  };
  /** Names of a file's own that are touched from outside it: the edit's, and
   * those another file's declaration merges with. */
  const inside = new Map<string, Map<string, boolean>>();
  const changed = changedNames(previous, current);
  inside.set(edited, new Map(changed.inside));
  const globals = new Set<string>();
  const touched = new Set([edited]);
  const queue = new Set([edited]);
  const again = (file: string) => {
    for (const importer of importers.get(file) ?? []) queue.add(importer);
  };

  const sameInferred = new Map<string, boolean>();
  const settled = (file: string) => {
    if (file === edited) return false;
    let same = sameInferred.get(file);
    if (same === undefined) sameInferred.set(file, (same = inferredSame(file)));
    return same;
  };
  const sameAliases = new Map<ts.Node, boolean>();
  /** Whether a type alias that takes the type of a value is what it was. */
  const aliasSame = (file: string, { node }: Declared) => {
    if (!ts.isTypeAliasDeclaration(node) || file === edited) return false;
    let same = sameAliases.get(node);
    if (same === undefined) {
      const text = (of: ts.Program) => {
        const types = of.getTypeChecker();
        const type = types.getTypeAtLocation(node.name);
        // Each part of a union by itself: `keyof typeof all` is what its
        // names are, and prints with all that they lead to.
        return (type.isUnion() ? type.types : [type])
          .map((part) => types.typeToString(part, undefined, ALIAS_TEXT))
          .join("\n");
      };
      // Both programs hold this very file: only the edited one differs.
      sameAliases.set(node, (same = text(before) === text(now)));
    }
    return same;
  };

  /** The touched names a file writes: those of its own, and what it imports. */
  function namesIn(source: Source): Map<string, boolean> {
    const names = new Map(inside.get(source.fileName));
    for (const name of globals) names.set(name, true);
    /** `sure` wins where a name is touched in two ways. */
    const add = (name: string, sure: boolean) =>
      names.set(name, sure || !!names.get(name));
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement)) continue;
      const { importClause: clause, moduleSpecifier } = statement;
      const from = outward.get(
        target(moduleSpecifier as ts.StringLiteralLike) ?? "",
      );
      if (!clause || !from) continue;
      const take = (name: string, as: string) => {
        if (from.sure.has(EVERY_NAME) || from.sure.has(name)) add(as, true);
        else if (from.inferred.has(name)) add(as, false);
      };
      if (clause.name) take("default", clause.name.text);
      const { namedBindings: bindings } = clause;
      if (bindings && ts.isNamespaceImport(bindings)) {
        if (from.sure.size || from.inferred.size)
          add(bindings.name.text, from.sure.size > 0);
      } else
        for (const element of bindings?.elements ?? [])
          take((element.propertyName ?? element.name).text, element.name.text);
    }
    const declared = declaredIn(source);
    const topLevelNodes = new Set<ts.Node>([
      ...source.statements,
      source.endOfFileToken,
    ]);
    // `import("…")` and `require("…")` in a declaration touch it as a whole.
    for (const name of source.imports ?? []) {
      const statement = topLevel(name);
      if (!statement || !topLevelNodes.has(statement)) {
        // Written by no one: what the compiler imports for elements.
        const from = outward.get(target(name) ?? "");
        if (from?.sure.has(JSX_NAMESPACE) || from?.sure.has(EVERY_NAME))
          add(JSX_NAMESPACE, true);
        else if (from?.inferred.has(JSX_NAMESPACE)) add(JSX_NAMESPACE, false);
        continue;
      }
      if (
        ts.isImportDeclaration(statement) ||
        ts.isExportDeclaration(statement) ||
        !outward.has(target(name) ?? "")
      )
        continue;
      touched.add(source.fileName);
      for (const each of declared)
        if (each.statement === statement)
          for (const own of each.names) add(own, true);
    }
    /** Whether a declaration says a touched name: for certain, or only where
     * its type is inferred, which that file's description shows. */
    const saidOf = (each: Declared): boolean | undefined => {
      let inferred = false;
      let typeOfValue = false;
      for (const name of each.types) {
        const sure = names.get(name);
        if (sure) return true;
        if (sure === false) typeOfValue = true;
      }
      for (const name of each.values) {
        const sure = names.get(name);
        if (sure) return true;
        if (sure === false) inferred = true;
      }
      if (typeOfValue && !aliasSame(source.fileName, each)) return true;
      return inferred ? false : undefined;
    };
    for (let more = true; more; ) {
      more = false;
      for (const each of declared) {
        let found = saidOf(each);
        // Others' descriptions show of a class only which one it is: what it
        // infers has changed for certain, or not at all.
        if (found === false && each.makesClass) {
          if (settled(source.fileName)) continue;
          found = true;
        }
        if (found === undefined) continue;
        for (const name of each.names) {
          const known = names.get(name);
          if (known === undefined || (found && !known)) {
            names.set(name, found);
            more = true;
          }
        }
      }
    }
    return names;
  }

  /** Marks what a file hands on; whether any of it is new. */
  function handOn(source: Source, names: ReadonlyMap<string, boolean>) {
    const { fileName } = source;
    const out = outOf(fileName);
    let news = false;
    const mark = (name: string, sure: boolean) => {
      if (out.sure.has(name) || (!sure && out.inferred.has(name))) return;
      (sure ? out.sure : out.inferred).add(name);
      news = true;
    };
    for (const { names: own, exported } of declaredIn(source))
      if (exported)
        for (const name of own) {
          const sure = names.get(name);
          if (sure === undefined || (!sure && settled(fileName))) continue;
          mark(name, sure);
        }
    // Passed on from another file: this one's description says nothing of it.
    for (const statement of source.statements) {
      if (!ts.isExportDeclaration(statement)) continue;
      const { exportClause: clause, moduleSpecifier } = statement;
      if (!moduleSpecifier) {
        if (clause && ts.isNamedExports(clause))
          for (const element of clause.elements) {
            const own = (element.propertyName ?? element.name).text;
            const sure = names.get(own);
            if (sure === undefined) continue;
            const here = declaredIn(source).some((each) =>
              each.names.includes(own),
            );
            if (!sure && here && settled(fileName)) continue;
            mark(element.name.text, sure);
          }
        continue;
      }
      const from = outward.get(
        target(moduleSpecifier as ts.StringLiteralLike) ?? "",
      );
      if (!from) continue;
      if (!clause) {
        for (const name of from.sure) mark(name, true);
        for (const name of from.inferred) mark(name, false);
      } else if (ts.isNamespaceExport(clause)) {
        if (from.sure.size || from.inferred.size)
          mark(clause.name.text, from.sure.size > 0);
      } else
        for (const element of clause.elements) {
          const name = (element.propertyName ?? element.name).text;
          if (from.sure.has(EVERY_NAME) || from.sure.has(name))
            mark(element.name.text, true);
          else if (from.inferred.has(name)) mark(element.name.text, false);
        }
    }
    if (fileName === edited)
      for (const [name, sure] of changed.passedOn) mark(name, sure);
    return news;
  }

  const ofTheLibrary = (source: ts.SourceFile) =>
    now.isSourceFileDefaultLibrary(source);
  /** Marks a name of another file's own as touched. */
  const touchIn = (file: string, name: string) => {
    const known = inside.get(file) ?? new Map<string, boolean>();
    inside.set(file, known.set(name, true));
    queue.add(file);
  };
  const reach = (name: string) => {
    if (globals.has(name)) return;
    globals.add(name);
    for (const other of sources)
      if (
        // An edit changes nothing in the library's own files. Their types name
        // each other so much that one touched would touch them all.
        !ofTheLibrary(other) &&
        (other.identifiers.has(name) ||
          (name === JSX_NAMESPACE &&
            other.languageVariant === ts.LanguageVariant.JSX))
      )
        queue.add(other.fileName);
  };
  const seenOtherwise = new Set<string>();
  while (queue.size) {
    const file = queue.values().next().value!;
    queue.delete(file);
    const source = now.getSourceFile(file) as Source | undefined;
    if (!source) continue;
    const names = namesIn(source);
    const writes = namesWritten(source);
    if ([...names.keys()].some((name) => writes.has(name))) touched.add(file);
    if (handOn(source, names)) {
      const umd = source.statements.find(ts.isNamespaceExportDeclaration);
      if (umd) reach(umd.name.text);
      else if (declaresGlobalsOtherwise(source)) return undefined;
      touched.add(file);
      again(file);
    }
    for (const { names: own, node, global, merges } of declaredIn(source)) {
      if (!global && !merges) continue;
      for (const name of own) {
        const sure = names.get(name);
        if (sure === undefined || (!sure && settled(file))) continue;
        if (merges) {
          const key = `${file}\0${name}`;
          if (seenOtherwise.has(key)) continue;
          seenOtherwise.add(key);
          const at = (node as ts.NamedDeclaration).name ?? node;
          for (const declaration of checker.getSymbolAtLocation(at)
            ?.declarations ?? []) {
            const other = declaration.getSourceFile().fileName;
            if (other === file) continue;
            touchIn(other, name);
          }
        } else {
          reach(name);
          const key = `${file}\0${name}`;
          if (seenOtherwise.has(key)) continue;
          seenOtherwise.add(key);
          const at = (node as ts.NamedDeclaration).name ?? node;
          const ofLibrary = checker
            .getSymbolAtLocation(at)
            ?.declarations?.some((each) => ofTheLibrary(each.getSourceFile()));
          if (!ofLibrary) continue;
          // What this adds to a type of the library: a value of it is had
          // without writing its name (`[]`, `document.defaultView`), and what
          // was added only by writing the member's.
          const added =
            file === edited ? undefined : membersOf(node, [before, now]);
          if (!added) return undefined;
          for (const member of added.names) reach(member);
          for (const constant of added.constants) {
            const { name: own } = constant as ts.NamedDeclaration;
            if (!own || !ts.isIdentifier(own)) return undefined;
            touchIn(constant.getSourceFile().fileName, own.text);
          }
        }
      }
    }
  }
  return touched;
}

/** Members that the compiler asks a value for by itself, with no name written. */
const ASKED_FOR = new Set(["then", "next", "return", "throw", "done", "value"]);
/**
 * The names of the members a global declaration adds to a type: those it
 * writes, and those of what it extends, before and after the edit (both
 * programs hold its very file). Undefined where one is had without a name.
 */
function membersOf(
  node: ts.Node,
  programs: readonly ts.Program[],
): { names: Set<string>; constants: ts.Declaration[] } | undefined {
  // Only an interface adds members to a type. A variable or a function is had
  // by its own name.
  if (ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node))
    return { names: new Set(), constants: [] };
  if (!ts.isInterfaceDeclaration(node)) return undefined;
  const names = new Set<string>();
  const constants: ts.Declaration[] = [];
  for (const { name } of node.members) {
    if (!name) return undefined;
    if (ts.isIdentifier(name) || ts.isStringLiteral(name)) {
      names.add(name.text);
      continue;
    }
    // Named by a constant: whoever has the member writes that, or its value.
    if (!ts.isComputedPropertyName(name) || !ts.isIdentifier(name.expression))
      return undefined;
    const checker = programs.at(-1)!.getTypeChecker();
    const value = checker.getTypeAtLocation(name.expression);
    let symbol = checker.getSymbolAtLocation(name.expression);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    if (!value.isStringLiteral() || !symbol?.valueDeclaration) return undefined;
    names.add(value.value);
    constants.push(symbol.valueDeclaration);
  }
  const bases = (node.heritageClauses ?? []).flatMap(({ types }) => types);
  for (const checker of programs.map((program) => program.getTypeChecker()))
    for (const base of bases) {
      const type = checker.getTypeAtLocation(base);
      if (
        type.flags & ts.TypeFlags.Any ||
        checker.getIndexInfosOfType(type).length ||
        type.getCallSignatures().length ||
        type.getConstructSignatures().length
      )
        return undefined;
      for (const { escapedName } of checker.getPropertiesOfType(type)) {
        const name = ts.unescapeLeadingUnderscores(escapedName);
        if (name.startsWith("__@")) return undefined;
        names.add(name);
      }
    }
  return [...names].some((name) => ASKED_FOR.has(name))
    ? undefined
    : { names, constants };
}

/** The top-level statement (or the end of the file, for a comment there) that
 * `node` is written in. */
function topLevel(node: ts.Node): ts.Node | undefined {
  let at: ts.Node | undefined = node;
  while (at && !(at.parent && ts.isSourceFile(at.parent))) at = at.parent;
  return at;
}
