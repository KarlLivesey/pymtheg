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
  /** The units a fault touches, by the names of the declarations it lies in. */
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
   * whatever its code. No code is listed and no spelling compared. It touches
   * each unit in whose declaration files it or its related information lies,
   * and the names of the global declarations there (one about a whole file,
   * every name its units share). A diagnostic with related locations,
   * all in one unit key, is dropped; one with no related location always
   * counts against its unit. ("All" is the diagnostic's own location and
   * each related one; a location in no unit, such as a checkout file, is not
   * counted.) A link's target names the key, the same for both sides of a
   * dropped diagnostic: two installed versions of `@types/node`, `lib.dom`
   * and `lib.webworker`. Any diagnostic that touches two units counts for
   * both.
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
  interface GlobalDeclaration {
    name: string;
    unit: string;
    /** The span diagnostics are matched against. */
    node: ts.Node;
    /** The statement the second checker checks. */
    statement: ts.Statement;
  }
  function unitConflicts(): UnitConflicts {
    const known = unitConflictsByProgram.get(program);
    if (known) return known;
    const conflicts: UnitConflicts = {
      declaring: new Map(),
      faults: new Map(),
    };
    // Every declaration file of a typings unit, by its unit key: a
    // diagnostic outside a recorded global still lies in its file's unit.
    const fileUnits = new Map<ts.SourceFile, string>();
    count("typescript.conflictScans");
    const byName = new Map<string, GlobalDeclaration[]>();
    const byFile = new Map<ts.SourceFile, GlobalDeclaration[]>();
    // program-reader: typings-conflicts (scoped-readers.ts PROGRAM_READERS)
    for (const source of program.getSourceFiles()) {
      const fileUnit = importer.declarationUnit(source);
      if (!fileUnit) continue;
      fileUnits.set(source, unitKey(fileUnit));
      const keyOf = (declaration: ts.Declaration) => {
        const target = importer.targetOf(declaration, fileUnit, checker);
        return unitKey(target ?? fileUnit);
      };
      const record = (
        name: ts.Node | undefined,
        node: ts.Declaration,
        statement: ts.Statement,
      ) => {
        if (!name || !ts.isIdentifier(name)) return;
        const entry = { name: name.text, unit: keyOf(node), node, statement };
        const list = byName.get(entry.name) ?? [];
        list.push(entry);
        byName.set(entry.name, list);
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
    const { declaring: shared, faults } = conflicts;
    for (const [name, list] of byName) {
      const units = new Set(list.map(({ unit }) => unit));
      if (units.size > 1) shared.set(name, units);
    }
    if (!shared.size) {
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
          shared.has(entry.name) &&
          entry.node.getStart(file) <= start &&
          start < entry.node.end &&
          (!found || entry.node.getStart(file) >= found.node.getStart(file))
        )
          found = entry;
      return found;
    };
    const declaredByTwo = (name: string, units: ReadonlySet<string>) =>
      [...units].filter((unit) => shared.get(name)!.has(unit)).length > 1;
    // Statements submitted to the second checker (`typescript.conflictChecks`).
    let checked = 0;
    const files: ts.SourceFile[] = [];
    for (const [file, entries] of byFile) {
      const statements = [
        ...new Set(
          entries
            .filter(({ name }) => shared.has(name))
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
        const units = new Set<string>();
        let wholeFile = false;
        for (const place of [{ file, start }, ...relatedInformation]) {
          // A position's unit is its recorded global's (the unit its library
          // candidate names), else its file's.
          const declared = at(place.file, place.start);
          if (declared) names.add(declared.name);
          wholeFile ||= !!place.file && place.start === place.file.getStart();
          const unit =
            declared?.unit ?? (place.file && fileUnits.get(place.file));
          if (unit !== undefined) units.add(unit);
        }
        // Between two sides of one unit key: a link's target names the key,
        // the same for both.
        if (relatedInformation.length && units.size === 1) continue;
        // Two files that conflict in many names have one fault between them,
        // at their start: it counts for each name both units declare.
        // The declaration that happens to come first there has no part in it.
        if (wholeFile && units.size > 1)
          names = new Set(
            [...shared.keys()].filter((name) => declaredByTwo(name, units)),
          );
        for (const name of names)
          faults.set(name, new Set([...(faults.get(name) ?? []), ...units]));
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
