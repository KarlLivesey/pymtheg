// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import ts from "typescript";
import {
  objectProducers,
  producerStatistics,
} from "../dist/graph/languages/typescript/object-producers.js";

test("an opaque write receiver is read once and a deeper cut can recover", () => {
  const aliases = Array.from(
    { length: 29 },
    (_, i) => `const alias${i} = ${i === 0 ? "leaf" : `alias${i - 1}`};`,
  ).join("\n");
  const text = `
    function write(arg: { hit: () => void }) { arg.hit = () => {}; }
    const box = { hit() {} };
    box.hit();
    const leaf = { read() {} };
    ${aliases}
    const receiver = alias28;
    const nest = { inner: { slot: receiver } };
    nest.inner.slot.read();
    receiver.read();
  `;
  const options = { noLib: true };
  const host = ts.createCompilerHost(options);
  const file = ts.createSourceFile(
    "/case.ts",
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  host.getSourceFile = (name) => (name === file.fileName ? file : undefined);
  const program = ts.createProgram([file.fileName], options, host);
  const checker = program.getTypeChecker();
  const hitReceivers = new Map();
  const readReceivers = [];
  function visit(node) {
    if (ts.isPropertyAccessExpression(node)) {
      if (node.name.text === "hit")
        hitReceivers.set(node.expression.getText(file), node.expression);
      if (node.name.text === "read") readReceivers.push(node.expression);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  assert.ok(hitReceivers.get("arg"));
  assert.ok(hitReceivers.get("box"));
  assert.equal(readReceivers.length, 2);

  let opaqueReads = 0;
  const classify = checker.getSymbolAtLocation;
  checker.getSymbolAtLocation = (node) => {
    if (node === hitReceivers.get("arg")) opaqueReads++;
    return classify(node);
  };
  const isWrite = (node) =>
    Number(
      ts.isBinaryExpression(node.parent) &&
        node.parent.left === node &&
        node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken,
    );
  const producer = objectProducers(program, checker, isWrite);
  for (let repeat = 0; repeat < 100; repeat++)
    assert.equal(producer(hitReceivers.get("box"), "hit"), undefined);
  assert.equal(opaqueReads, 1);
  assert.equal(producer(readReceivers[0], "read"), undefined);
  assert.equal(producer(readReceivers[1], "read")?.length, 1);
});

for (const receiver of ["arg", "arg.inner"]) {
  test(`open writes skip ${receiver} and retain a proven alias`, () => {
    const text = `
      declare const key: string;
      function write(arg: { inner: {} }) { ${receiver}[key] = 0; }
      const changed = { run() {} };
      const alias: {} = changed;
      alias[key] = 0;
      const other = { run() {} };
      other.run();
      changed.run();
    `;
    const options = { noLib: true };
    const host = ts.createCompilerHost(options);
    const file = ts.createSourceFile(
      "/case.ts",
      text,
      ts.ScriptTarget.Latest,
      true,
    );
    host.getSourceFile = (name) => (name === file.fileName ? file : undefined);
    const program = ts.createProgram([file.fileName], options, host);
    const receivers = file.statements.flatMap((statement) => {
      if (!ts.isExpressionStatement(statement)) return [];
      const call = statement.expression;
      if (
        !ts.isCallExpression(call) ||
        !ts.isPropertyAccessExpression(call.expression)
      )
        return [];
      return [call.expression.expression];
    });
    const isWrite = (node) =>
      Number(ts.isBinaryExpression(node.parent) && node.parent.left === node);
    const producer = objectProducers(
      program,
      program.getTypeChecker(),
      isWrite,
    );
    const before = producerStatistics.openWriteReads;
    for (let repeat = 0; repeat < 100; repeat++)
      assert.equal(producer(receivers[0], "run")?.length, 1);
    assert.equal(producerStatistics.openWriteReads - before, 101);
    assert.equal(producer(receivers[1], "run"), undefined);
  });
}
