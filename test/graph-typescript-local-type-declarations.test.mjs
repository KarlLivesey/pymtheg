// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  indexProject,
  LanguageRegistry,
  SqliteGraphStore,
} from "../dist/graph/index.js";
import typescript from "../dist/graph/languages/typescript/index.js";

async function withGraph(text, check) {
  const root = await mkdtemp(join(tmpdir(), "pym-local-types-"));
  const store = new SqliteGraphStore(":memory:", "local-types");
  try {
    await writeFile(join(root, "source.ts"), text);
    const report = await indexProject(
      root,
      new LanguageRegistry([typescript]),
      store,
    );
    assert.deepEqual(report.analysisErrors, []);
    const symbols = new Map(
      store.findSymbols().map((symbol) => [symbol.id, symbol]),
    );
    const lines = text.split("\n");
    check(symbols, (marker, name) => {
      const row = lines.findIndex((line) => line.includes(`// ${marker}`));
      assert.notEqual(row, -1, marker);
      const start = lines
        .slice(0, row)
        .reduce((n, line) => n + line.length + 1, 0);
      const link = store
        .links()
        .find(
          (edge) =>
            edge.targetName === name &&
            edge.range.start >= start &&
            edge.range.start < start + lines[row].length,
        );
      assert.ok(link, marker);
      return link;
    });
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
}

test("the graph uses lexical type declarations and keeps interface merges visible", async () => {
  const source = `
    type Item = number;
    export function use<T>() {
      type Item = T;
      const Item = 1;
      let left: Item; // function type
      {
        type Item = string;
        let inner: Item; // block type
      }
      interface Shape { x: string }
      interface Shape { y: string }
      let shape: Shape; // merged interface
      type Callable = { run(): void };
      let callable: Callable; // alias type
      callable.run(); // member call
    }
    let top: Item; // module type
  `;
  await withGraph(source, (symbols, edge) => {
    const use = (line, name) => {
      const link = edge(line, name);
      assert.equal(link.resolution, "resolved", line);
      return symbols.get(link.targetId);
    };
    const outer = use("function type", "Item");
    const inner = use("block type", "Item");
    const top = use("module type", "Item");
    assert.equal(outer.range.start, source.indexOf("type Item = T"));
    assert.equal(inner.range.start, source.indexOf("type Item = string"));
    assert.equal(top.range.start, source.indexOf("type Item = number"));
    assert.equal(outer.data.scoped, true);
    assert.equal(inner.data.scoped, true);
    assert.equal(use("alias type", "Callable").kind, "type");
    const merged = edge("merged interface", "Shape");
    assert.equal(merged.resolution, "ambiguous");
    assert.deepEqual(
      merged.candidates
        .map(({ id }) => symbols.get(id).range.start)
        .sort((a, b) => a - b),
      [
        source.indexOf("interface Shape"),
        source.lastIndexOf("interface Shape"),
      ],
    );
    assert.equal(edge("member call", "callable.run").resolution, "unresolved");
  });
});

test("a duplicate type identifier cannot inherit the checker's first declaration", async () => {
  const source = `
    export function run<T>(n: number) {
      type Both = string;
      interface Both { key: number }
      let a: Both; // alias and interface
      type T = string;
      let b: T; // type parameter collision
      {
        type T = number;
        let c: T; // nested shadow
      }
      switch (n) {
        case 1:
          type Choice = string;
          let left: Choice; // first clause
          break;
        default:
          type Choice = number;
          let right: Choice; // second clause
      }
    }
  `;
  await withGraph(source, (symbols, edge) => {
    for (const [marker, name] of [
      ["alias and interface", "Both"],
      ["first clause", "Choice"],
      ["second clause", "Choice"],
    ])
      assert.equal(edge(marker, name).resolution, "unresolved", marker);
    const parameter = edge("type parameter collision", "T");
    assert.equal(parameter.resolution, "unresolved");
    assert.equal(parameter.data.reason, "duplicate-local-type");
    const shadow = edge("nested shadow", "T");
    assert.equal(shadow.resolution, "resolved");
    assert.equal(
      symbols.get(shadow.targetId).range.start,
      source.indexOf("type T = number"),
    );
  });
});

test("a type name the checker binds to one of several duplicates stays unresolved", async () => {
  const source = `
    export function f() {
      class Item {}
      type Item = number;
      let value: Item; // class then alias
      class Thing implements Item {} // heritage
    }
    export function g<T>() {
      type T = number;
      let value: T; // parameter then alias
    }
    export function h() {
      class Pair {}
      class Pair {}
      interface Pair { x: number }
      let value: Pair; // two classes and an interface
    }
    export function k() {
      class Box {}
      interface Box { size: number }
      let value: Box; // class and interface
      interface Note { a: string }
      interface Note { b: string }
      let note: Note; // two interfaces
    }
  `;
  await withGraph(source, (symbols, edge) => {
    for (const [marker, name] of [
      ["class then alias", "Item"],
      ["heritage", "Item"],
      ["parameter then alias", "T"],
      ["two classes and an interface", "Pair"],
    ]) {
      const link = edge(marker, name);
      assert.equal(link.resolution, "unresolved", marker);
      assert.equal(link.data.reason, "duplicate-local-type", marker);
      assert.equal(link.data.localBinding, undefined, marker);
    }
    const starts = (link) =>
      (link.targetId ? [link.targetId] : link.candidates.map(({ id }) => id))
        .map((id) => symbols.get(id).range.start)
        .sort((a, b) => a - b);
    const box = edge("class and interface", "Box");
    assert.notEqual(box.resolution, "unresolved");
    assert.deepEqual(starts(box), [
      source.indexOf("class Box"),
      source.indexOf("interface Box"),
    ]);
    const note = edge("two interfaces", "Note");
    assert.equal(note.resolution, "ambiguous");
    assert.deepEqual(starts(note), [
      source.indexOf("interface Note"),
      source.lastIndexOf("interface Note"),
    ]);
  });
});
