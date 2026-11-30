// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import ts from "typescript";
import {
  createJudge,
  JudgeLimit,
  judgeStatistics,
  setJudgeBudget,
  setJudgeProgramBudget,
} from "../dist/graph/languages/typescript/judge.js";

function fixture(text, failedNames, { steps, programSteps, fault } = {}) {
  const file = "/input.ts";
  const options = { noLib: true, noResolve: true };
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const program = ts.createProgram([file], options, {
    ...ts.createCompilerHost(options),
    getSourceFile: (name) => (name === file ? source : undefined),
  });
  const original = program.getTypeChecker();
  const checker = fault
    ? Object.create(original, {
        getSymbolAtLocation: {
          value: (node) => {
            fault(node);
            return original.getSymbolAtLocation(node);
          },
        },
      })
    : original;
  if (steps !== undefined) setJudgeBudget(checker, steps);
  if (programSteps !== undefined) setJudgeProgramBudget(checker, programSteps);
  const judge = createJudge({
    checker,
    program,
    taint: { seeds: new Map(), all: new Map(), weak: new Map() },
    failedNames,
    failedModule: () => undefined,
    memberSetTainted: () => false,
  });
  const expressions = new Map();
  const signatures = new Map();
  for (const node of source.statements) {
    if (ts.isExpressionStatement(node))
      expressions.set(node.expression.getText(), node.expression);
    if (ts.isFunctionDeclaration(node)) signatures.set(node.name.text, node);
  }
  return {
    value: (name) => judge.reaches(expressions.get(name)),
    type: (name) => judge.signatureDependsOnFailed(signatures.get(name)),
  };
}

test("sparse failed-file causes use one block per symbol and pack dense unions in both graphs", () => {
  const count = 1536;
  const files = Array.from(
    { length: count },
    (_, i) => `failed-${count - i}.ts`,
  );
  const failedNames = new Map(files.map((file, i) => [`Missing${i}`, [file]]));
  const values = files.map((_, i) => `v${i}`);
  const types = files.map((_, i) => `T${i}`);
  const judge = fixture(
    [
      ...values.map((name, i) => `const ${name} = Missing${i};`),
      ...types.map((name, i) => `type ${name} = Missing${i};`),
      `const all = [${values}];`,
      `type All = [${types}];`,
      "all;",
      "declare function consume(value: All): void;",
      "v0;",
      "declare function one(value: T0): void;",
    ].join("\n"),
    failedNames,
  );
  const expected = [...files].sort();
  const words = count * 8 + Math.ceil(count / 256) * 8;
  for (const [ask, all, one] of [
    [judge.value, "all", "v0"],
    [judge.type, "consume", "one"],
  ]) {
    const before = judgeStatistics.causeWordsAllocated;
    assert.deepEqual(ask(all), expected);
    assert.equal(judgeStatistics.causeWordsAllocated - before, words);
    assert.deepEqual(ask(one), [files[0]]);
    assert.equal(judgeStatistics.causeWordsAllocated - before, words);
  }
});

test("the type dependence graph excludes a class's value-only failed-file cause", () => {
  const judge = fixture(
    `
    class Shared {
      member(): MissingType { return MissingValue; }
    }
    Shared;
    declare function consume(value: Shared): void;
    `,
    new Map([
      ["MissingType", ["type.ts"]],
      ["MissingValue", ["value.ts"]],
    ]),
  );
  assert.deepEqual(judge.value("Shared"), ["type.ts", "value.ts"]);
  assert.deepEqual(judge.type("consume"), ["type.ts"]);
});

test("a graph stopped during propagation can retry a smaller failed-file query", () => {
  const files = Array.from({ length: 4096 }, (_, i) => `failed-${i}.ts`);
  const parents = Array.from({ length: 500 }, (_, i) => `v${i}`);
  const judge = fixture(
    [
      "const seed = Missing;",
      ...parents.map((name) => `const ${name} = seed;`),
      `const all = [${parents}];`,
      "all;",
      "v0;",
    ].join("\n"),
    new Map([["Missing", files]]),
    { steps: 21_000 },
  );

  const before = judgeStatistics.causeWordsAllocated;
  assert.throws(() => judge.value("all"), { name: "Error", bound: "steps" });
  const seedWords = files.length / 32;
  const allocated = judgeStatistics.causeWordsAllocated - before;
  assert.ok(allocated > seedWords, `propagation allocated ${allocated} words`);
  assert.ok(allocated < (parents.length + 2) * seedWords);
  assert.throws(() => judge.value("all"), { name: "Error", bound: "steps" });
  assert.deepEqual(judge.value("v0"), [...files].sort());
});

test("an aborted type graph can retry a failed-file query through a cycle", () => {
  let abort = true;
  const judge = fixture(
    `
    interface A { toB: B }
    interface B { toA: A; cause: Missing }
    declare function fromA(value: A): void;
    declare function fromB(value: B): void;
    `,
    new Map([["Missing", ["failed.ts"]]]),
    {
      fault: (node) => {
        if (abort && node.getText() === "Missing") {
          abort = false;
          throw new RangeError("Maximum call stack size exceeded");
        }
      },
    },
  );
  assert.throws(
    () => judge.type("fromA"),
    (error) => error instanceof JudgeLimit && error.bound === "depth",
  );
  assert.deepEqual(judge.type("fromA"), ["failed.ts"]);
  assert.deepEqual(judge.type("fromB"), ["failed.ts"]);
});

test("the failed-file graphs share the structural judge's program budget", () => {
  const judge = fixture(
    `
    const value = Missing;
    value;
    type Value = Missing;
    declare function consume(value: Value): void;
    `,
    new Map([["Missing", ["failed.ts"]]]),
    { programSteps: 23 },
  );
  assert.deepEqual(judge.value("value"), ["failed.ts"]);
  assert.throws(
    () => judge.type("consume"),
    (error) => error instanceof JudgeLimit && error.bound === "steps",
  );
  assert.throws(
    () => judge.value("value"),
    (error) => error instanceof JudgeLimit && error.bound === "steps",
  );
});
