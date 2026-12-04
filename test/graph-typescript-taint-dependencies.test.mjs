// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import test from "node:test";
import { TaintDependencies } from "../dist/graph/languages/typescript/taint-dependencies.js";

test("taint dependencies preserve strength, order, aliases and repeated reads", () => {
  const declared = { name: "member" };
  const instantiated = {
    declarations: [{ symbol: declared }, { symbol: declared }],
  };
  const first = { name: "first" };
  const second = { name: "second" };
  const graph = new TaintDependencies();
  const left = graph.destination(first);
  const right = graph.destination(second);
  const edges = (dependency) => {
    const observed = [];
    graph.forEach(dependency, (...entry) => observed.push(entry));
    return observed;
  };

  graph.add(instantiated, right, true, false);
  assert.deepEqual(edges(declared), [[second, true, false]]);
  graph.add(declared, left, false, true);
  graph.add(instantiated, right, true, false);
  graph.add(instantiated, left, false, false);
  graph.add(declared, right, true, true);

  assert.equal(graph.size, 8);
  assert.deepEqual(edges(instantiated), [
    [second, true, false],
    [second, true, false],
    [first, false, false],
  ]);
  assert.deepEqual(edges(declared), [
    [second, true, false],
    [first, false, true],
    [second, true, false],
    [first, false, false],
    [second, true, true],
  ]);
  assert.deepEqual(edges({ name: "member" }), []);
});
