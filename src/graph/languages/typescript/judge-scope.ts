// SPDX-License-Identifier: MIT
import ts from "typescript";
import { type Taint } from "./taint.js";
import {
  type Judged,
  type Env,
  type JudgeInput,
  type TypeContext,
} from "./judge-model.js";
import { type Settled } from "./judge-core.js";

/**
 * What the parts of one judge share: its input, the state of the judgement
 * in progress and each part's functions that the others call.
 */
export interface JudgeScope {
  readonly input: JudgeInput;
  readonly checker: ts.TypeChecker;
  readonly program: ts.Program;
  readonly taint: Taint;
  readonly failedNames: ReadonlyMap<string, readonly string[]>;
  flight: number;
  // judge-core.ts
  readonly charge: (steps: number) => void;
  readonly nested: <T>(run: () => T) => T;
  readonly deeper: <T>(run: () => T) => T;
  readonly entry: <A extends unknown[], T>(
    run: (...args: A) => T,
  ) => (...args: A) => T;
  readonly library: (node: ts.Node) => boolean;
  readonly overflow: (error: unknown) => void;
  readonly symbolAt: (node: ts.Node) => ts.Symbol | undefined;
  readonly unknownSymbol: (symbol: ts.Symbol) => boolean;
  readonly resolved: (symbol: ts.Symbol) => ts.Symbol;
  readonly seed: (symbol: ts.Symbol) => boolean;
  readonly unread: (name: string) => boolean;
  readonly unhandled: (deny: boolean, which: string, what: string) => Judged;
  readonly join: (parts: readonly Judged[]) => Judged;
  readonly hit: (index: number, taintOnly?: boolean) => void;
  readonly settled: <T>(start: number, run: () => T) => Settled<T>;
  readonly lazy: (compute: () => Judged) => () => Judged;
  readonly typeParametersOf: (
    symbol: ts.Symbol,
  ) => readonly ts.TypeParameterDeclaration[];
  readonly bind: (
    parameters: readonly ts.TypeParameterDeclaration[],
    args: readonly ts.TypeNode[] | undefined,
    context: TypeContext,
    base: Env,
  ) => Env;
  readonly failedAll: (symbol: ts.Symbol, why: string) => Env;
  readonly container: (name: string, element: () => Judged) => Judged;
  readonly firstArgument: (judged: Judged & { k: "object" }) => Judged;
  // judge-taint.ts
  readonly idOf: (value: object | undefined) => number;
  readonly relevant: (
    env: Env,
    nodes: readonly ts.Node[] | undefined,
  ) => [ts.Symbol, () => Judged][];
  readonly cycleKey: (judged: Judged) => Judged | string;
  readonly tainted: (judged: Judged) => boolean;
  readonly typeNodesOf: (node: ts.Node, step?: () => void) => ts.TypeNode[];
  // judge-graph.ts
  readonly reachesGraph: (parts: Iterable<ts.Node>) => string[];
  readonly signatureDependsOnFailed: (
    signature: ts.SignatureDeclaration,
  ) => string[];
  // judge-types.ts
  readonly type: (node: ts.TypeNode, context: TypeContext) => Judged;
  readonly valueKeyOf: (value: Judged) => string;
  readonly typeAt: (node: ts.Node) => ts.Type;
  readonly fromType: (target: ts.Type) => Judged;
  // judge-expressions.ts
  readonly expression: (node: ts.Expression | ts.QualifiedName) => Judged;
  readonly valueOf: (
    symbol: ts.Symbol,
    env: Env,
    self: Judged | undefined,
    at: ts.Node | undefined,
  ) => Judged;
  // judge-members.ts
  readonly tupleElement: (
    tuple: Judged & { k: "tuple" },
    index: number,
  ) => Judged;
  readonly member: (
    object: Judged,
    name: ts.Node,
    text: string,
    at: ts.Node,
    known?: ts.Symbol,
  ) => Judged;
  readonly memberOf: (
    object: Judged,
    declarations: readonly ts.Declaration[],
    name: string,
    at: ts.Node,
  ) => Judged;
  readonly elementOf: (judged: Judged) => Judged;
  readonly awaited: (judged: Judged) => Judged;
  // judge-declarations.ts
  readonly declaration: (
    node: ts.Node,
    env: Env,
    self: Judged | undefined,
    at?: ts.Node,
  ) => Judged;
  readonly callSignatures: (
    judged: Judged & { k: "object" | "literal" },
  ) => ts.SignatureDeclaration[];
  // judge-calls.ts
  readonly callExpression: (node: ts.CallExpression) => Judged;
  readonly newExpression: (node: ts.NewExpression) => Judged;
  readonly invoke: (
    callee: Judged,
    call: ts.CallExpression | ts.NewExpression | ts.TaggedTemplateExpression,
    construct: boolean,
  ) => Judged;
  readonly returnsOf: (decl: ts.SignatureDeclaration) => Judged;
  readonly parameterTypeAt: (
    call: ts.CallExpression | ts.NewExpression,
    index: number,
  ) => Judged;
}
