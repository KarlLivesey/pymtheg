// SPDX-License-Identifier: MIT
// From the root of a built PR #120 or module-77 integration candidate:
// node --input-type=module - < PATH_TO_THIS_PROBE
import assert from "node:assert/strict";
import ts from "typescript";
import {
  boundedPhase,
  checkerCall,
  setCallBound,
} from "./dist/graph/languages/typescript/checker-bound.js";

const count = 30;
const shapes = Array.from(
  { length: count },
  (_, index) =>
    `type Grow${index}<T, N extends unknown[] = []> = N["length"] extends 200
      ? Box<T> : Grow${index}<{ next: T; list: N }, [...N, 0]>;
    declare function make${index}<T>(value: T): Grow${index}<T>;
    const heavy${index} = make${index}({ root: ${index} });`,
).join("\n");
const text = `
  declare class Box<T> { run(): T; }
  ${shapes}
  type Later<T, N extends unknown[] = []> = N["length"] extends 25
    ? Box<{ token: string }> : Later<{ next: T }, [...N, 0]> | Box<{ token: string }>;
  declare function later<T>(value: T): Later<T>;
  const result = later(1);
  const observed = result.run().token;
`;

function session() {
  const options = { strict: true, noEmit: true };
  const host = ts.createCompilerHost(options);
  const original = host.getSourceFile.bind(host);
  const name = "/probe.ts";
  const input = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
  host.getSourceFile = (path, language, ...args) =>
    path === name ? input : original(path, language, ...args);
  const program = ts.createProgram([name], options, host);
  const checker = program.getTypeChecker();
  const variables = input.statements
    .filter(ts.isVariableStatement)
    .flatMap((node) => [...node.declarationList.declarations]);
  return { checker, variables };
}

function answer({ checker, variables }) {
  const result = checker.getTypeAtLocation(variables.at(-2).name);
  const observed = checker.getTypeAtLocation(variables.at(-1).name);
  return {
    resultType: checker.typeToString(result),
    observedType: checker.typeToString(observed),
    runExists: !!checker.getPropertyOfType(result, "run"),
  };
}

const control = answer(session());
const trial = session();
setCallBound(trial.checker, 1000);
let stops = 0;
for (const variable of trial.variables.slice(0, count)) {
  try {
    boundedPhase(trial.checker, () =>
      checkerCall(trial.checker, () =>
        trial.checker.getTypeAtLocation(variable.name),
      ),
    );
  } catch (error) {
    if (
      !(error instanceof RangeError) ||
      !/instantiation bound/.test(error.message)
    )
      throw error;
    stops++;
  }
}
const afterStops = answer(trial);
assert.equal(stops, count);
assert.equal(control.observedType, "string");
assert.equal(control.runExists, true);
assert.equal(afterStops.observedType, "any");
assert.equal(afterStops.runExists, false);
console.log(
  JSON.stringify({
    node: process.version,
    compiler: ts.version,
    stops,
    control,
    afterStops,
  }),
);
