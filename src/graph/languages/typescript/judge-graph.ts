// SPDX-License-Identifier: MIT
import ts from "typescript";
import { isDynamicImportCallee } from "./import-syntax.js";
import { aliasChain, causesOfSymbol, taintUnknown } from "./taint.js";
import {
  GRAPH_BUDGET,
  GRAPH_PROGRAM_BUDGET,
  graphBudgetsFor,
  judgeStatistics,
  JudgeLimit,
} from "./judge-model.js";
import { type JudgeScope } from "./judge-scope.js";

type CauseBits = Map<number, Uint32Array>;

/** Dependence on a failed file, at any depth (the gate (i) and O2). */
export function createJudgeGraph(
  judge: JudgeScope,
): Pick<JudgeScope, "reachesGraph" | "signatureDependsOnFailed"> {
  const { checker, failedNames, input, taint } = judge;

  // ---------------- dependence on a failed file, at any depth ----------------
  const graphBudgets = graphBudgetsFor.get(checker);
  const graphBudget = graphBudgets?.steps ?? GRAPH_BUDGET;
  const graphProgramBudget = graphBudgets?.programSteps ?? GRAPH_PROGRAM_BUDGET;
  let graphSpent = 0;
  let graphProgramSpent = 0;
  const graphCharge = (steps: number) => {
    if (
      steps > graphBudget - graphSpent ||
      steps > graphProgramBudget - graphProgramSpent
    ) {
      judgeStatistics.graphBudgetRefusals++;
      throw new JudgeLimit("steps");
    }
    graphSpent += steps;
    graphProgramSpent += steps;
  };
  const graphStep = () => graphCharge(1);
  const blockWords = 8;
  const blockBits = blockWords * 32;
  /**
   * A dependency graph over symbols, built lazily and once per program:
   * each symbol's direct failed files and the symbols its declarations name
   * (which parts of a declaration count is `partsOf`). Failed files are
   * propagated to dependents over reverse edges by a worklist, so every
   * answer is the complete union over everything reachable, whatever the
   * order of the questions.
   */
  function dependenceGraph(partsOf: (symbol: ts.Symbol) => Iterable<ts.Node>) {
    // Intern paths once. Allocate only populated blocks, so dense sets keep
    // the bitset compression without a prefix of zeros for sparse sets.
    const fileIndex = new Map<string, number>();
    const fileNames: string[] = [];
    const allocate = () => {
      judgeStatistics.causeWordsAllocated += blockWords;
      return new Uint32Array(blockWords);
    };
    const bitsOf = (files: Iterable<string>): CauseBits => {
      const bits: CauseBits = new Map();
      for (const file of files) {
        graphStep();
        let index = fileIndex.get(file);
        if (index === undefined) {
          index = fileNames.length;
          fileNames.push(file);
          fileIndex.set(file, index);
        }
        const block = Math.floor(index / blockBits);
        let words = bits.get(block);
        if (!words) bits.set(block, (words = allocate()));
        const word = index % blockBits >>> 5;
        words[word] = words[word]! | (1 << (index & 31));
      }
      return bits;
    };
    function addNames(bits: CauseBits, files: Set<string>): void {
      for (const [block, words] of bits) {
        graphStep();
        for (let word = 0; word < blockWords; word++) {
          let value = words[word]!;
          while (value) {
            graphStep();
            const bit = 31 - Math.clz32(value & -value);
            files.add(fileNames[block * blockBits + word * 32 + bit]!);
            value &= value - 1;
          }
        }
      }
    }
    function merge(target: CauseBits, source: CauseBits): boolean {
      let changed = false;
      for (const [block, words] of source) {
        graphStep();
        let into = target.get(block);
        if (!into) {
          into = allocate();
          into.set(words);
          target.set(block, into);
          changed = true;
          continue;
        }
        for (let word = 0; word < blockWords; word++) {
          const added = words[word]! & ~into[word]!;
          if (added) {
            into[word] = into[word]! | added;
            changed = true;
          }
        }
      }
      return changed;
    }
    const explored = new Map<ts.Symbol, CauseBits>();
    /** The failed files and symbols a node names directly. */
    const direct = (
      node: ts.Node,
      files: Set<string>,
      symbols: Set<ts.Symbol>,
    ) => {
      const addFiles = (paths: Iterable<string>) => {
        for (const path of paths) {
          graphStep();
          files.add(path);
        }
      };
      const visit = (child: ts.Node): void => {
        graphStep();
        const specifier =
          ts.isCallExpression(child) &&
          (isDynamicImportCallee(child.expression) ||
            (ts.isIdentifier(child.expression) &&
              child.expression.text === "require"))
            ? child.arguments[0]
            : ts.isImportTypeNode(child) && ts.isLiteralTypeNode(child.argument)
              ? child.argument.literal
              : undefined;
        const module = specifier && input.failedModule(specifier);
        if (module) {
          graphStep();
          files.add(module);
        }
        // `this` and `super` name their class (its heritage and members).
        if (
          child.kind === ts.SyntaxKind.ThisKeyword ||
          child.kind === ts.SyntaxKind.SuperKeyword
        ) {
          const owner = ts.findAncestor(child.parent, (ancestor) => {
            graphStep();
            return ts.isClassLike(ancestor);
          });
          const symbol = owner?.name ? judge.symbolAt(owner.name) : undefined;
          if (symbol) symbols.add(symbol);
          return;
        }
        if (ts.isShorthandPropertyAssignment(child)) {
          const value = checker.getShorthandAssignmentValueSymbol(child);
          if (value) symbols.add(judge.resolved(value));
        }
        if (ts.isIdentifier(child) || ts.isPrivateIdentifier(child)) {
          const symbol0 = judge.symbolAt(child);
          if (!symbol0 || judge.unknownSymbol(symbol0)) {
            if (ts.isIdentifier(child))
              addFiles(failedNames.get(child.text) ?? []);
            return;
          }
          for (const step of aliasChain(checker, symbol0, graphStep)) {
            addFiles(taint.seeds.get(step) ?? []);
            for (const file of causesOfSymbol(taint.all, step, graphStep))
              files.add(file);
            for (const file of causesOfSymbol(taint.weak, step, graphStep))
              files.add(file);
          }
          symbols.add(judge.resolved(symbol0));
          return;
        }
        ts.forEachChild(child, visit);
      };
      visit(node);
    };
    /** Explores everything reachable from `roots` (iteratively), then propagates. */
    function explore(roots: Iterable<ts.Symbol>): void {
      const stack = [...roots];
      const fresh = new Map<ts.Symbol, CauseBits>();
      const dependents = new Map<ts.Symbol, ts.Symbol[]>();
      const touched = new Set<ts.Symbol>();
      while (stack.length) {
        graphStep();
        const symbol = stack.pop()!;
        if (explored.has(symbol) || fresh.has(symbol)) continue;
        const files = new Set<string>();
        const symbols = new Set<ts.Symbol>();
        for (const part of partsOf(symbol)) direct(part, files, symbols);
        fresh.set(symbol, bitsOf(files));
        for (const next of symbols) {
          graphStep();
          if (next === symbol) continue;
          const list = dependents.get(next) ?? [];
          list.push(symbol);
          dependents.set(next, list);
          if (explored.has(next)) touched.add(next);
          else if (!fresh.has(next)) stack.push(next);
        }
      }
      // Completed symbols already cover all their outgoing dependencies.
      // Only fresh symbols can gain causes, and a bound discards this batch
      // before any of its incomplete facts enter the cache.
      const queue = touched;
      for (const [symbol, files] of fresh) {
        graphStep();
        if (files.size) queue.add(symbol);
      }
      for (const symbol of queue) {
        graphStep();
        queue.delete(symbol);
        const files = (fresh.get(symbol) ?? explored.get(symbol))!;
        if (!files.size) continue;
        for (const dependent of dependents.get(symbol) ?? []) {
          graphStep();
          if (merge(fresh.get(dependent)!, files)) queue.add(dependent);
        }
      }
      graphCharge(fresh.size);
      for (const [symbol, files] of fresh) explored.set(symbol, files);
    }
    return (parts: Iterable<ts.Node>): string[] => {
      judgeStatistics.graphQueries++;
      graphSpent = 0;
      try {
        const files = new Set<string>();
        const symbols = new Set<ts.Symbol>();
        for (const part of parts) direct(part, files, symbols);
        explore(symbols);
        for (const symbol of symbols) {
          graphStep();
          addNames(explored.get(symbol)!, files);
        }
        return [...files].sort();
      } catch (error) {
        judge.overflow(error);
        throw error;
      }
    };
  }
  /** Everything a symbol's value can depend on (the gate (i)). */
  function* valueParts(symbol: ts.Symbol): Generator<ts.Node> {
    for (const declaration of symbol.declarations ?? []) {
      graphStep();
      if (judge.library(declaration)) continue;
      yield declaration;
      // A destructured name: the whole declaration it comes from.
      let root: ts.Node = declaration;
      while (
        ts.isBindingElement(root) ||
        ts.isObjectBindingPattern(root) ||
        ts.isArrayBindingPattern(root)
      ) {
        graphStep();
        root = root.parent;
      }
      if (root !== declaration) yield root;
      // A `for … of` / `for … in` variable: the iterated expression.
      const loop = ts.isVariableDeclaration(root)
        ? root.parent?.parent
        : undefined;
      if (loop && (ts.isForOfStatement(loop) || ts.isForInStatement(loop)))
        yield loop.expression;
      // An untyped callback parameter: what types it contextually (the
      // call, variable or property its function is given to).
      if (
        ts.isParameter(root) &&
        !root.type &&
        (ts.isArrowFunction(root.parent) ||
          ts.isFunctionExpression(root.parent) ||
          (ts.isMethodDeclaration(root.parent) &&
            ts.isObjectLiteralExpression(root.parent.parent)))
      ) {
        let holder: ts.Node = root.parent.parent;
        while (
          ts.isParenthesizedExpression(holder) ||
          ts.isPropertyAssignment(holder) ||
          ts.isObjectLiteralExpression(holder) ||
          ts.isArrayLiteralExpression(holder) ||
          ts.isSpreadElement(holder) ||
          ts.isConditionalExpression(holder) ||
          ts.isBinaryExpression(holder)
        ) {
          graphStep();
          holder = holder.parent;
        }
        yield holder;
      }
    }
  }
  /** The type-level parts of a class, interface or alias (O2). */
  function* typeParts(symbol: ts.Symbol): Generator<ts.Node> {
    if (
      !(
        symbol.flags &
        (ts.SymbolFlags.Class |
          ts.SymbolFlags.Interface |
          ts.SymbolFlags.TypeAlias |
          ts.SymbolFlags.TypeParameter)
      )
    )
      return;
    for (const declaration of symbol.declarations ?? []) {
      graphStep();
      if (judge.library(declaration)) continue;
      if (ts.isTypeAliasDeclaration(declaration)) yield declaration.type;
      if (ts.isTypeParameterDeclaration(declaration)) {
        if (declaration.constraint) yield declaration.constraint;
        if (declaration.default) yield declaration.default;
      }
      if (
        ts.isClassLike(declaration) ||
        ts.isInterfaceDeclaration(declaration)
      ) {
        yield* declaration.heritageClauses ?? [];
        for (const member of declaration.members) {
          graphStep();
          yield* judge.typeNodesOf(member, graphStep);
        }
      }
      yield* (declaration as { typeParameters?: ts.NodeArray<ts.Node> })
        .typeParameters ?? [];
    }
  }
  // Under an unknown taint (the walk stopped at its budget) these graphs are
  // not explored, for cost: on microsoft/TypeScript one exploration from
  // the global `Object` exhausted the heap (docs/changes/C-26.md). A link
  // whose receiver reaches a failed file only at depth is then
  // `taint-budget-exhausted` without a cause, where an explored graph gives
  // `invalid-code` with one; links that bind a failed file directly are
  // still answered from the direct causes. Within the budget, unchanged.
  const unknown = taintUnknown(taint);
  const reachesGraph = unknown ? () => [] : dependenceGraph(valueParts);
  const typesGraph = unknown ? () => [] : dependenceGraph(typeParts);
  function* signatureParts(
    signature: ts.SignatureDeclaration,
  ): Generator<ts.Node> {
    for (const parameter of signature.parameters) {
      graphStep();
      if (parameter.type) yield parameter.type;
    }
    yield* signature.typeParameters ?? [];
  }
  const signatureDependsOnFailed = (signature: ts.SignatureDeclaration) =>
    typesGraph(signatureParts(signature));
  return { reachesGraph, signatureDependsOnFailed };
}
