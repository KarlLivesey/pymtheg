// SPDX-License-Identifier: MIT
import ts from "typescript";
import { count } from "../../work.js";
import type { ExtractionState } from "./extract-context.js";

/** The checker's diagnostics for chosen nodes (public on the object, not typed). */
export interface NodeDiagnostics {
  getDiagnostics(
    file: ts.SourceFile,
    token: undefined,
    nodes: readonly ts.Node[],
  ): readonly ts.Diagnostic[];
  getSymbolAtLocation(node: ts.Node): ts.Symbol | undefined;
}
/**
 * C-42 (review N1): a second checker of `program` that type-checks
 * declaration files (`skipLibCheck` and `skipDefaultLibCheck` off), one per
 * program, so the compiler itself reports its diagnostics there (any code:
 * deny by default, review round 3). It shares the
 * program's parsed and bound files; only its type caches are its own.
 */
// program-reader: typings-conflicts (scoped-readers.ts PROGRAM_READERS)
export const declarationCheckers = new WeakMap<ts.Program, NodeDiagnostics>();
/** C-42: what the units of a program conflict in, found once per program. */
export interface UnitConflicts {
  /** The units that declare each global name two or more of them declare. */
  declaring: Map<string, Set<string>>;
  /** The units in conflict over each such name. */
  faults: Map<string, Set<string>>;
}
// program-reader: typings-conflicts (scoped-readers.ts PROGRAM_READERS)
export const unitConflictsByProgram = new WeakMap<ts.Program, UnitConflicts>();
export function checkingDeclarations(program: ts.Program): NodeDiagnostics {
  let known = declarationCheckers.get(program);
  if (!known) {
    const options = {
      ...program.getCompilerOptions(),
      skipLibCheck: false,
      skipDefaultLibCheck: false,
      noCheck: false,
    };
    const host = Object.create(program, {
      getCompilerOptions: { value: () => options },
    }) as ts.Program;
    known = (
      ts as unknown as {
        createTypeChecker(host: ts.Program): NodeDiagnostics;
      }
    ).createTypeChecker(host);
    declarationCheckers.set(program, known);
  }
  return known;
}

/** C-42: library units whose global declarations conflict, and environment declarations. */
export function unitConflictReaders(state: ExtractionState) {
  const { checker, importer, program } = state;

  /**
   * C-42 (narrowed D23; reviews N1, N1b, rounds 2 and 3): the library units
   * the compiler finds a fault with in their global declarations. A set is
   * judged by every name that two of its own units declare: a fault in a
   * declaration of one of these, touching one of its units, makes them
   * alternatives, so no merged global of theirs is marked, whatever kind of
   * symbol it is (`Request`, `fetch`, `RequestInit`, `reader.cancel`). A
   * fault anywhere else says nothing of the set: in a name that only one of
   * them declares, or shares with a unit outside the set, or in no global.
   *
   * The answer is the compiler's own. `skipLibCheck` suppresses these checks
   * in declaration files, so a second checker of the same program, told
   * `skipLibCheck` is off, checks every declaration of each global name that
   * two or more units declare: variables (`var`, `let`, `const`), functions,
   * classes, interfaces with their members, type aliases, enums and
   * namespaces. They are read in every global scope: a script file,
   * `declare global`, and `global {}` inside an ambient `declare module "x"`
   * (how `@types/node` declares `URL`, `Buffer`, `console` and `process`).
   * Deny by default (review round 3): any diagnostic of that checker counts,
   * whatever its code. No code is listed and no spelling compared. It is of
   * the names of the global declarations that it and its related locations
   * lie in (one about a whole file, of every name two of its sides declare).
   * It says which units disagree only where these locations name two. The
   * compiler compares with a name's first declaration, and reports some
   * faults only there: that can be a third unit's, or the checkout's, whose
   * own declarations of a shared name are checked for this reason. So with
   * one unit or none, the diagnostic counts for every unit that declares the
   * name. One with related locations, all on one side, is dropped: a link's
   * target names the key, the same for both of two installed versions of
   * `@types/node`, or `lib.dom` and `lib.webworker`.
   * A position's unit is its recorded global's, the one its library
   * candidate names (its `targetOf` unit: `node:url` for a `global` block
   * inside `declare module "url"`), else its file's; every `node:*` unit
   * counts as the one package `@types/node`. Computed once per program
   * (cached by program, as the second checker is), when a merged global is
   * first met; `typescript.conflictScans` counts the computations and
   * `typescript.conflictChecks` the statements submitted to the checker (a
   * `var a: number, b: number` is one).
   */
  // Conflicts are between typings packages: every `node:*` unit is one
  // package, `@types/node` (its modules' globals are one environment).
  const unitKey = (unit: { ecosystem: string; unit: string }): string =>
    unit.ecosystem === "node"
      ? "npm\0@types/node"
      : `${unit.ecosystem}\0${unit.unit}`;
  /** The side of the checkout's own files, which are in no unit. */
  const CHECKOUT = "";
  interface GlobalDeclaration {
    name: string;
    /** Its unit's key, or `CHECKOUT`. */
    side: string;
    /** The span diagnostics are matched against. */
    node: ts.Node;
    /** The statement the second checker checks. */
    statement: ts.Statement;
  }
  function unitConflicts(): UnitConflicts {
    const known = unitConflictsByProgram.get(program);
    if (known) return known;
    const declaring = new Map<string, Set<string>>();
    const faults = new Map<string, Set<string>>();
    const conflicts: UnitConflicts = { declaring, faults };
    // Every declaration file of a typings unit, by its unit key: a
    // diagnostic outside a recorded global still lies in its file's unit.
    const fileUnits = new Map<ts.SourceFile, string>();
    const checkoutNames = new Set<string>();
    count("typescript.conflictScans");
    const byFile = new Map<ts.SourceFile, GlobalDeclaration[]>();
    // program-reader: typings-conflicts (scoped-readers.ts PROGRAM_READERS)
    for (const source of program.getSourceFiles()) {
      const fileUnit = importer.declarationUnit(source);
      if (fileUnit) fileUnits.set(source, unitKey(fileUnit));
      const sideOf = (declaration: ts.Declaration) => {
        if (!fileUnit) return CHECKOUT;
        const target = importer.targetOf(declaration, fileUnit, checker);
        return unitKey(target ?? fileUnit);
      };
      const record = (
        name: ts.Node | undefined,
        node: ts.Declaration,
        statement: ts.Statement,
      ) => {
        if (!name || !ts.isIdentifier(name)) return;
        const entry = { name: name.text, side: sideOf(node), node, statement };
        if (entry.side === CHECKOUT) checkoutNames.add(entry.name);
        else
          declaring.set(
            entry.name,
            (declaring.get(entry.name) ?? new Set()).add(entry.side),
          );
        const inFile = byFile.get(source) ?? [];
        inFile.push(entry);
        byFile.set(source, inFile);
      };
      const globalStatement = (statement: ts.Statement): void => {
        if (ts.isVariableStatement(statement))
          for (const declaration of statement.declarationList.declarations)
            record(declaration.name, declaration, statement);
        else if (
          ts.isFunctionDeclaration(statement) ||
          ts.isClassDeclaration(statement) ||
          ts.isInterfaceDeclaration(statement) ||
          ts.isTypeAliasDeclaration(statement) ||
          ts.isEnumDeclaration(statement)
        )
          record(statement.name, statement, statement);
        else if (ts.isModuleDeclaration(statement)) {
          if (statement.flags & ts.NodeFlags.GlobalAugmentation)
            globalBlock(statement);
          else if (ts.isIdentifier(statement.name))
            record(statement.name, statement, statement);
        }
      };
      const globalBlock = (block: ts.ModuleDeclaration) => {
        if (block.body && ts.isModuleBlock(block.body))
          block.body.statements.forEach(globalStatement);
      };
      // `global {}` blocks inside an ambient `declare module "x"`.
      const ambient = (statement: ts.Statement): void => {
        if (!ts.isModuleDeclaration(statement)) return;
        if (statement.flags & ts.NodeFlags.GlobalAugmentation)
          return globalBlock(statement);
        if (
          ts.isStringLiteral(statement.name) &&
          statement.body &&
          ts.isModuleBlock(statement.body)
        )
          statement.body.statements.forEach(ambient);
      };
      if (!ts.isExternalModule(source))
        source.statements.forEach(globalStatement);
      else source.statements.forEach(ambient);
      if (!ts.isExternalModule(source))
        for (const statement of source.statements)
          if (
            ts.isModuleDeclaration(statement) &&
            ts.isStringLiteral(statement.name)
          )
            ambient(statement);
    }
    for (const [name, units] of declaring)
      if (units.size < 2) declaring.delete(name);
    if (!declaring.size) {
      unitConflictsByProgram.set(program, conflicts);
      return conflicts;
    }
    const declarationChecker = checkingDeclarations(program);
    // The innermost recorded declaration of a shared name at a position.
    const at = (file: ts.SourceFile | undefined, start: number | undefined) => {
      if (!file || start === undefined) return undefined;
      let found: GlobalDeclaration | undefined;
      for (const entry of byFile.get(file) ?? [])
        if (
          declaring.has(entry.name) &&
          entry.node.getStart(file) <= start &&
          start < entry.node.end &&
          (!found || entry.node.getStart(file) >= found.node.getStart(file))
        )
          found = entry;
      return found;
    };
    const declares = (side: string, name: string) =>
      side === CHECKOUT
        ? checkoutNames.has(name)
        : declaring.get(name)!.has(side);
    // Statements submitted to the second checker (`typescript.conflictChecks`).
    let checked = 0;
    const files: ts.SourceFile[] = [];
    for (const [file, entries] of byFile) {
      const statements = [
        ...new Set(
          entries
            .filter(({ name }) => declaring.has(name))
            .map(({ statement }) => statement),
        ),
      ];
      if (!statements.length) continue;
      checked += statements.length;
      files.push(file);
      declarationChecker.getDiagnostics(file, undefined, statements);
    }
    // Checking one file can find a fault in another, and the checker answers
    // with every fault it has found in a file so far, whichever statement was
    // asked about. So all are read once all is checked, and each is told by
    // where it lies.
    for (const file of files)
      for (const {
        start,
        relatedInformation = [],
      } of declarationChecker.getDiagnostics(file, undefined, [])) {
        let names = new Set<string>();
        const sides = new Set<string>();
        let wholeFile = false;
        for (const place of [{ file, start }, ...relatedInformation]) {
          if (!place.file) continue;
          // A position's side is its recorded global's (the unit its library
          // candidate names), else its file's.
          const declared = at(place.file, place.start);
          if (declared) names.add(declared.name);
          wholeFile ||= place.start === place.file.getStart();
          sides.add(declared?.side ?? fileUnits.get(place.file) ?? CHECKOUT);
        }
        // Between two declarations of one side.
        if (relatedInformation.length && sides.size === 1) continue;
        // Two files that conflict in many names have one fault between them,
        // at their start: it is of each name both sides declare. The
        // declaration that happens to come first there has no part in it.
        if (wholeFile && sides.size > 1)
          names = new Set(
            [...declaring.keys()].filter(
              (name) =>
                [...sides].filter((side) => declares(side, name)).length > 1,
            ),
          );
        sides.delete(CHECKOUT);
        for (const name of names)
          faults.set(
            name,
            new Set([
              ...(faults.get(name) ?? []),
              ...(sides.size > 1 ? sides : declaring.get(name)!),
            ]),
          );
      }
    count("typescript.conflictChecks", checked);
    // Cached only once complete: an exception leaves no partial answer.
    unitConflictsByProgram.set(program, conflicts);
    return conflicts;
  }
  /** Whether two of `units` are in conflict (see unitConflicts). */
  function unitsConflict(
    units: readonly { ecosystem: string; unit: string }[],
  ): boolean {
    const keys = [...new Set(units.map(unitKey))];
    if (keys.length < 2) return false;
    const { declaring, faults } = unitConflicts();
    return [...faults].some(
      ([name, touched]) =>
        keys.some((key) => touched.has(key)) &&
        keys.filter((key) => declaring.get(name)!.has(key)).length > 1,
    );
  }
  /** The compiler's (merged) symbol of a declaration, from its name. */
  function declaredSymbol(declaration: ts.Declaration): ts.Symbol | undefined {
    const name = ts.getNameOfDeclaration(declaration);
    const symbol = name && checker.getSymbolAtLocation(name);
    return symbol && !(symbol.flags & ts.SymbolFlags.Alias)
      ? symbol
      : undefined;
  }
  /**
   * Whether a declaration is in the global scope (C-42): in a script file
   * (such as `lib.dom.d.ts`) or inside `declare global` / `global {}`, and
   * not inside an ambient module (`declare module "x"`) or a module file.
   */
  function environmentDeclaration(declaration: ts.Node): boolean {
    for (let node = declaration.parent; node; node = node.parent) {
      if (ts.isModuleDeclaration(node)) {
        if (node.flags & ts.NodeFlags.GlobalAugmentation) return true;
        if (ts.isStringLiteral(node.name)) return false;
      }
      if (ts.isSourceFile(node)) return !ts.isExternalModule(node);
    }
    return false;
  }
  return { unitsConflict, declaredSymbol, environmentDeclaration };
}
