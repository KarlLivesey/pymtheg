// SPDX-License-Identifier: MIT
import ts from "typescript";
import { aliasChain } from "./taint.js";
import {
  type Judged,
  type Env,
  DENY_TYPE,
  JUDGE_BUDGET,
  JUDGE_PROGRAM_BUDGET,
  JUDGE_DEPTH,
  judgeBudgetFor,
  judgeProgramBudgetFor,
  judgeStatistics,
  JudgeLimit,
  CLEAN,
  failed,
  type TypeContext,
} from "./judge-model.js";
import { type JudgeScope } from "./judge-scope.js";

export interface Settled<T> {
  value: T;
  /** Nothing that began before `start` was consulted. */
  final: boolean;
  low: number;
  lowValue: number;
}

/** The judgement's budgets, cycle bookkeeping and shared helpers. */
export function createJudgeCore(
  judge: JudgeScope,
): Pick<
  JudgeScope,
  | "charge"
  | "nested"
  | "deeper"
  | "entry"
  | "library"
  | "overflow"
  | "symbolAt"
  | "unknownSymbol"
  | "resolved"
  | "seed"
  | "unread"
  | "unhandled"
  | "join"
  | "hit"
  | "settled"
  | "lazy"
  | "typeParametersOf"
  | "bind"
  | "failedAll"
  | "container"
  | "firstArgument"
> {
  const { checker, failedNames, program, taint } = judge;
  // C-47: steps spent by the current judgement, its nesting, and whether a
  // public entry point is running (nested entries share one count).
  const budget = judgeBudgetFor.get(checker) ?? JUDGE_BUDGET;
  const programBudget =
    judgeProgramBudgetFor.get(checker) ?? JUDGE_PROGRAM_BUDGET;
  let programSpent = 0;
  let spent = 0;
  let depth = 0;
  let entries = 0;
  const charge = (steps: number) => {
    spent += steps;
    programSpent += steps;
    if (spent > budget || programSpent > programBudget)
      throw new JudgeLimit("steps");
  };
  function nested<T>(run: () => T): T {
    charge(1);
    return deeper(run);
  }
  // Every recursive path of the judgement counts its nesting here (type,
  // expression, taint and key), so the bound, not the engine's stack, ends
  // a deep judgement.
  function deeper<T>(run: () => T): T {
    if (++depth > judgeStatistics.maxDepth) judgeStatistics.maxDepth = depth;
    if (depth > JUDGE_DEPTH) {
      depth--;
      throw new JudgeLimit("depth");
    }
    try {
      return run();
    } finally {
      depth--;
    }
  }
  function entry<A extends unknown[], T>(run: (...args: A) => T) {
    return (...args: A): T => {
      if (entries++ === 0) {
        spent = 0;
        depth = 0;
        judge.flight = 0;
        lowest = Infinity;
        lowestValue = Infinity;
        judgeStatistics.judgements++;
      }
      try {
        return run(...args);
      } catch (error) {
        if (error instanceof JudgeLimit && entries === 1)
          judgeStatistics.exhausted++;
        throw error;
      } finally {
        if (--entries === 0)
          judgeStatistics.maxSteps = Math.max(judgeStatistics.maxSteps, spent);
      }
    };
  }
  const library = (node: ts.Node) =>
    program.isSourceFileDefaultLibrary(node.getSourceFile());
  // A stack overflow is not an answer (its point depends on the engine): it
  // ends the judgement, or the dependence graph's answer, as a bound does.
  const overflow = (error: unknown) => {
    if (error instanceof JudgeLimit) throw error;
    if (error instanceof RangeError) throw new JudgeLimit("depth");
  };
  const symbolAt = (node: ts.Node): ts.Symbol | undefined => {
    try {
      return checker.getSymbolAtLocation(node);
    } catch (error) {
      overflow(error);
      return undefined;
    }
  };
  const unknownSymbol = (symbol: ts.Symbol) =>
    !symbol.declarations?.length && !(symbol.flags & ts.SymbolFlags.Alias);
  const resolved = (symbol: ts.Symbol): ts.Symbol => {
    if (!(symbol.flags & ts.SymbolFlags.Alias)) return symbol;
    try {
      return checker.getAliasedSymbol(symbol);
    } catch (error) {
      overflow(error);
      return symbol;
    }
  };
  const seed = (symbol: ts.Symbol): boolean =>
    aliasChain(checker, symbol).some(
      (step) => (taint.seeds.get(step)?.size ?? 0) > 0,
    );
  const unread = (name: string) => (failedNames.get(name)?.length ?? 0) > 0;
  const unhandled = (deny: boolean, which: string, what: string): Judged =>
    deny ? failed(`unhandled ${which} ${what} (default)`) : CLEAN;

  function join(parts: readonly Judged[]): Judged {
    const flat: Judged[] = [];
    let failure: (Judged & { k: "failed" }) | undefined;
    for (const part of parts) {
      // C-60: of several failed parts, the one whose reason sorts first (in
      // code-point order), so the stored explanation does not depend on the
      // order of the parts.
      if (part.k === "failed") {
        if (!failure || part.why < failure.why) failure = part;
      } else if (part.k === "union") flat.push(...part.parts);
      else if (part.k !== "clean") flat.push(part);
    }
    if (failure) return failure;
    if (!flat.length) return CLEAN;
    return flat.length === 1 ? flat[0]! : { k: "union", parts: flat };
  }
  /** The lowest index the current computation consulted (Infinity: none). */
  let lowest = Infinity;
  /** The same, counting only provisional answers other than the taint check's "not tainted". */
  let lowestValue = Infinity;
  const hit = (index: number, taintOnly = false) => {
    lowest = Math.min(lowest, index);
    if (!taintOnly) lowestValue = Math.min(lowestValue, index);
  };
  /** Runs a computation that began at depth `start`. */
  function settled<T>(start: number, run: () => T): Settled<T> {
    const outer = lowest;
    const outerValue = lowestValue;
    lowest = Infinity;
    lowestValue = Infinity;
    try {
      const value = run();
      return {
        value,
        final: lowest >= start,
        low: lowest,
        lowValue: lowestValue,
      };
    } finally {
      lowest = Math.min(outer, lowest >= start ? Infinity : lowest);
      lowestValue = Math.min(
        outerValue,
        lowestValue >= start ? Infinity : lowestValue,
      );
    }
  }
  function lazy(compute: () => Judged): () => Judged {
    let state = 0;
    let value: Judged = CLEAN;
    let index = -1;
    return () => {
      if (state === 2) return value;
      if (state === 1) {
        hit(index);
        return failed("a type that depends on itself");
      }
      state = 1;
      index = judge.flight++;
      let computed: Settled<Judged>;
      try {
        computed = settled(index, compute);
      } catch (error) {
        state = 0;
        throw error;
      } finally {
        judge.flight--;
      }
      if (computed.final) {
        value = computed.value;
        state = 2;
      } else state = 0;
      return computed.value;
    };
  }
  const typeParametersOf = (
    symbol: ts.Symbol,
  ): readonly ts.TypeParameterDeclaration[] => {
    for (const declaration of symbol.declarations ?? [])
      if (
        (ts.isClassLike(declaration) ||
          ts.isInterfaceDeclaration(declaration) ||
          ts.isTypeAliasDeclaration(declaration)) &&
        declaration.typeParameters?.length
      )
        return declaration.typeParameters;
    return [];
  };
  function bind(
    parameters: readonly ts.TypeParameterDeclaration[],
    args: readonly ts.TypeNode[] | undefined,
    context: TypeContext,
    base: Env,
  ): Env {
    const env = new Map(base);
    parameters.forEach((parameter, index) => {
      const symbol = symbolAt(parameter.name);
      if (!symbol) return;
      const argument = args?.[index];
      env.set(
        symbol,
        lazy(() =>
          argument
            ? judge.type(argument, { ...context, at: undefined })
            : parameter.default
              ? judge.type(parameter.default, {
                  env,
                  self: context.self,
                  visiting: context.visiting,
                })
              : CLEAN,
        ),
      );
    });
    return env;
  }
  const failedAll = (symbol: ts.Symbol, why: string): Env => {
    const env = new Map<ts.Symbol, () => Judged>();
    for (const parameter of typeParametersOf(symbol)) {
      const parameterSymbol = symbolAt(parameter.name);
      if (parameterSymbol) env.set(parameterSymbol, () => failed(why));
    }
    return env;
  };
  const globals = new Map<string, ts.Symbol | undefined>();
  function globalInterface(name: string): ts.Symbol | undefined {
    if (globals.has(name)) return globals.get(name);
    let found: ts.Symbol | undefined;
    // program-reader: default-lib (scoped-readers.ts PROGRAM_READERS)
    for (const source of program.getSourceFiles()) {
      if (!program.isSourceFileDefaultLibrary(source)) continue;
      for (const statement of source.statements)
        if (
          ts.isInterfaceDeclaration(statement) &&
          statement.name.text === name
        )
          found ??= symbolAt(statement.name);
      if (found) break;
    }
    globals.set(name, found);
    return found;
  }
  const container = (name: string, element: () => Judged): Judged => {
    const symbol = globalInterface(name);
    if (!symbol) return unhandled(DENY_TYPE, "type", `missing ${name}`);
    const parameter = typeParametersOf(symbol)[0];
    const parameterSymbol = parameter && symbolAt(parameter.name);
    const env = new Map<ts.Symbol, () => Judged>();
    if (parameterSymbol) env.set(parameterSymbol, lazy(element));
    return { k: "object", symbol, env };
  };
  const firstArgument = (judged: Judged & { k: "object" }): Judged => {
    const parameter = typeParametersOf(judged.symbol)[0];
    const symbol = parameter && symbolAt(parameter.name);
    return (symbol && judged.env.get(symbol)?.()) ?? CLEAN;
  };
  return {
    charge,
    nested,
    deeper,
    entry,
    library,
    overflow,
    symbolAt,
    unknownSymbol,
    resolved,
    seed,
    unread,
    unhandled,
    join,
    hit,
    settled,
    lazy,
    typeParametersOf,
    bind,
    failedAll,
    container,
    firstArgument,
  };
}
