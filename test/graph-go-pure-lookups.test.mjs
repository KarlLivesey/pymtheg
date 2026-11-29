// SPDX-License-Identifier: MIT
// C-67: a Go lookup's answer is a function of the snapshot and the query. It
// does not depend on what was looked up before: the store is the same with
// links resolved in reverse, with the implements pass's lookups forgotten,
// and after a one-file (scoped) run. The hop budget counts steps into
// declarations, so a receiver whose type is known through aliases, fields
// and inferred package variables resolves to its one method; cycles end as
// cycles.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  discoverLanguages,
  indexProject,
  SqliteGraphStore,
} from "../dist/graph/index.js";
import { lookupProbe } from "../dist/graph/languages/go/resolve.js";
import { graphWork, resetGraphWork } from "../dist/graph/work.js";
import { compareRows, storeRows } from "../scripts/reindex/dump.mjs";

// Sol's fixture (C-56 review): one compatibility alias, an embedded field
// and inferred package variables.
const sol = (method, result, value) => `package PKG

type Base struct{}

func (Base) ${method}() ${result} { return ${value} }

type Legacy = Base
type Compatibility struct{ Legacy }
type Registry struct{ Current Legacy }

var defaults = Registry{}
var cached = defaults.Current
var active = cached
var selected = active

func Use() ${result} { return selected.${method}() }
`;

// More than CANDIDATE_LIMIT other Close methods: an unknown receiver's
// by-name walk would overflow (restic has 37).
const closers = Array.from(
  { length: 24 },
  (_, i) =>
    `type C${i} struct{}\n\nfunc (C${i}) Close() error { return nil }\n`,
).join("\n");

const copies = (pkg, compatibility) => `package ${pkg}

type Base struct{}

func (Base) M() int { return 41 }
${compatibility ? "\ntype Compatibility struct{ Base }\n" : ""}
var v0 = Base{}
var v1 = v0
var v2 = v1
var v3 = v2
var v4 = v3

type Other struct{}

func (Other) M() int { return 0 }

func Use() int { return v4.M() }
`;

const files = {
  "go.mod": "module example.com/m\n\ngo 1.26\n",
  "m/m.go":
    sol("M", "int", "41").replace("PKG", "m") +
    "\ntype Other struct{}\n\nfunc (Other) M() int { return 0 }\n",
  "c/c.go": sol("Close", "error", "nil").replace("PKG", "c"),
  "c/closers.go": `package c\n\n${closers}`,
  // The Opus review's reproducer: five package-level copies of a value;
  // main resolved `v4.M()` only because `Compatibility` warmed a lookup.
  "v/v.go": copies("v", true),
  "w/w.go": copies("w", false),
  // golang/tools' inspector.Cursor: methods returning the type itself, and
  // an unrelated Cursor with the same method name (astutil).
  "insp/cursor.go": `package insp

type Node interface{ Pos() int }

type Cursor struct{ index int32 }

func (c Cursor) Node() Node { return nil }
func (c Cursor) Parent() Cursor { return c }
func (c Cursor) P() Cursor { return c }
func (c Cursor) UnparenEnclosing() Cursor { return c }
func (c Cursor) Children() []Cursor { return nil }
`,
  "astutil/rewrite.go": `package astutil

type Cursor struct{}

func (c *Cursor) Node() int { return 0 }
`,
  "tindex/tindex.go": `package tindex

import (
	"iter"

	"example.com/m/insp"
)

type Index struct{}

func (ix *Index) Seq() iter.Seq[insp.Cursor] { return nil }

func (ix *Index) Call() insp.Cursor { return insp.Cursor{} }
func (ix *Index) Calls() []insp.Cursor { return nil }
`,
  "use/use.go": `package use

import "example.com/m/tindex"

func Chain(index *tindex.Index) {
	curCall := index.Call()
	curOperand := curCall.UnparenEnclosing()
	curAssert := curOperand.Parent()
	curRhs := curAssert.UnparenEnclosing()
	_ = curRhs.Parent().Node()
	for _, cur := range index.Calls() {
		_ = cur.UnparenEnclosing().Parent().UnparenEnclosing().Parent().Node()
	}
	for _, child := range curRhs.Children() {
		_ = child.Parent().Node()
	}
	for each := range index.Seq() {
		_ = each.Node()
	}
	_ = curCall${".P()".repeat(18)}.Node()
}
`,
  "generic/generic.go": `package generic

import (
	"cmp"
	"database/sql"
	"iter"
	"maps"
	"slices"
	"sync"
)

type Item struct{}
func (Item) Mark() {}
type Other struct{}
func (Other) Mark() {}
type Score int
func (Score) Mark() {}

func raw(yield func(Item) bool) { yield(Item{}) }
func rawPair(yield func(Item, Item) bool) { yield(Item{}, Item{}) }
func source() iter.Seq[Item] { return raw }
func newItem() Item { return Item{} }
func Use() {
	for typed := range source() { typed.Mark() }
	for converted := range iter.Seq[Item](raw) { converted.Mark() }
	for first, second := range iter.Seq2[Item, Item](rawPair) {
		first.Mark()
		second.Mark()
	}
	v9.Mark()
	best := slices.Max([]Score{1})
	best.Mark()
	items := []Item{{}}
	for fromSlice := range slices.Values(items) { fromSlice.Mark() }
	for _, backwards := range slices.Backward(items) { backwards.Mark() }
	for fromMap := range maps.Values(map[int]Item{0: {}}) { fromMap.Mark() }
	for fromKey := range maps.Keys(map[Item]int{{}: 0}) { fromKey.Mark() }
	factory := sync.OnceValue(newItem)
	once := factory()
	once.Mark()
	immediate := sync.OnceValue(newItem)()
	immediate.Mark()
	pairedFactory := sync.OnceValues(func() (int, Item) { return 0, Item{} })
	_, pair := pairedFactory()
	pair.Mark()
	var item sql.Null[Item]
	item.V.Mark()
}

var v0 = cmp.Or(Item{})
${Array.from({ length: 9 }, (_, i) => `var v${i + 1} = v${i}`).join("\n")}
`,
  // Cycles: a recursive alias (invalid Go, still parsed), mutually recursive
  // embeds through pointers (valid), and a defined type over itself.
  "cyc/cyc.go": `package cyc

type R1 = R2
type R2 = R1

type E1 struct{ *E2 }
type E2 struct {
	*E1
	n int
}

func (E2) Get() int { return 0 }

type Self Self

func Use(r R1, e E1, s Self) {
	r.M()
	_ = e.Get()
	s.M()
}
`,
  // An alias chain longer than the hop budget, reached through all of it
  // from one file and through its second half from another: the shallow
  // route's kept answer must not let the deep one through (C-56 review).
  "alias/types.go": `package alias

type Base struct{}

func (Base) M() int { return 1 }

${Array.from({ length: 20 }, (_, i) => `type T${i} = ${i === 19 ? "Base" : `T${i + 1}`}`).join("\n")}
`,
  "alias/a.go": "package alias\n\nfunc Shallow(w T10) int { return w.M() }\n",
  "alias/b.go": "package alias\n\nfunc Deep(v T0) int { return v.M() }\n",
  // Concrete library iterator elements stay external. maps.Keys depends
  // on its caller's key type, which the source-only table cannot infer.
  "stditer/stditer.go": `package stditer

import (
	"bytes"
	"go/ast"
	"maps"
	"reflect"
)

// Two project types with the methods: a by-name guess would list both.
type L struct{}

func (L) Len() int { return 0 }
func (L) Pos() int { return 0 }

type L2 struct{}

func (L2) Len() int { return 0 }
func (L2) Pos() int { return 0 }

func Use(m map[*bytes.Buffer]int, root ast.Node, x any) {
	for k := range maps.Keys(m) {
		_ = k.Len()
	}
	for n := range ast.Preorder(root) {
		_ = n.Pos()
	}
	for _, f := range reflect.ValueOf(x).Fields() {
		_ = f.Len()
	}
}
`,
  // The C-56 review's chains, longer than any real code writes.
  "chain/chain.go": `package chain

type I interface{ Done() }

type Impl struct{}

func (Impl) Done() {}

${Array.from({ length: 13 }, (_, i) => `type D${i} ${i === 12 ? "I" : `D${i + 1}`}`).join("\n")}

func Use(x D0) { x.Done() }
`,
};

function tree() {
  const base = mkdtempSync(join(tmpdir(), "go-pure-"));
  const root = join(base, "tree");
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  for (const [path, text] of Object.entries(files)) write(path, text);
  return { base, root, write };
}

const index = async (root, path, projectId) => {
  const store = new SqliteGraphStore(path, projectId);
  try {
    await indexProject(root, await discoverLanguages(), store);
    return store.projectId;
  } finally {
    store.close();
  }
};

function calls(path) {
  const store = new SqliteGraphStore(path);
  try {
    const symbols = new Map(store.findSymbols().map((s) => [s.id, s]));
    const name = (id) => {
      const symbol = symbols.get(id);
      return symbol ? `${symbol.file}:${symbol.identity}` : id;
    };
    return store
      .links()
      .filter((link) => link.module === "go" && link.kind === "calls")
      .map((link) => ({
        file: link.file,
        name: link.targetName,
        target: link.targetId ? name(link.targetId) : null,
        candidates: link.candidates.map((c) => name(c.id)).sort(),
      }));
  } finally {
    store.close();
  }
}

test("a receiver typed through an alias, a field and inferred variables resolves to its one method; cycles end", async () => {
  const { base, root } = tree();
  try {
    const path = join(base, "graph.sqlite");
    resetGraphWork();
    await index(root, path);
    const cycles = graphWork.counts["go.lookupCycles"] ?? 0;
    const all = calls(path);
    const find = (file, name) =>
      all.filter((c) => c.file === file && c.name === name);
    assert.deepEqual(
      find("m/m.go", "selected.M").map((c) => c.target),
      ["m/m.go:(Base).M"],
    );
    assert.deepEqual(
      find("c/c.go", "selected.Close").map((c) => c.target),
      ["c/c.go:(Base).Close"],
    );
    // With and without `Compatibility`.
    for (const file of ["v/v.go", "w/w.go"])
      assert.deepEqual(
        find(file, "v4.M").map((c) => c.target),
        [`${file}:(Base).M`],
        file,
      );
    // A method returning its own type, any number of times.
    for (const name of [
      `curCall${".P()".repeat(18)}.Node`,
      "curRhs.Parent().Node",
      "cur.UnparenEnclosing().Parent().UnparenEnclosing().Parent().Node",
      "child.Parent().Node",
    ])
      assert.deepEqual(
        find("use/use.go", name).map((c) => c.target),
        ["insp/cursor.go:(Cursor).Node"],
        name,
      );
    // Ranging over a function iterator: its element type is not recorded,
    // so the call keeps the candidates by name, the right one among them.
    const each = find("use/use.go", "each.Node");
    assert.deepEqual(
      each.map((c) => c.target),
      [null],
    );
    assert.ok(each[0].candidates.includes("insp/cursor.go:(Cursor).Node"));
    for (const name of ["n.Pos", "f.Len"])
      assert.deepEqual(
        find("stditer/stditer.go", name).map((c) => [c.target, c.candidates]),
        [[null, []]],
        name,
      );
    assert.deepEqual(
      find("stditer/stditer.go", "k.Len").map(({ target, candidates }) => [
        target,
        candidates,
      ]),
      [[null, ["stditer/stditer.go:(L).Len", "stditer/stditer.go:(L2).Len"]]],
    );
    // Generic results can be checkout types even when stdlib defines the
    // function or iterator. Retain the correct candidate without guessing.
    const generic = [
      "typed.Mark",
      "converted.Mark",
      "first.Mark",
      "second.Mark",
      "v9.Mark",
      "best.Mark",
      "fromSlice.Mark",
      "backwards.Mark",
      "fromMap.Mark",
      "fromKey.Mark",
      "once.Mark",
      "immediate.Mark",
      "pair.Mark",
      "item.V.Mark",
    ];
    for (const name of generic) {
      const expected = name === "best.Mark" ? "Score" : "Item";
      const matches = find("generic/generic.go", name);
      assert.equal(matches.length, 1, name);
      assert.equal(matches[0].target, null, name);
      assert.ok(
        matches[0].candidates.includes(`generic/generic.go:(${expected}).Mark`),
        name,
      );
    }
    // Mutually recursive embeds: E1 promotes E2's method.
    assert.deepEqual(
      find("cyc/cyc.go", "e.Get").map((c) => c.target),
      ["cyc/cyc.go:(E2).Get"],
    );
    // A recursive alias or defined type: its type is unknown, so the call
    // is unresolved (an unknown receiver's by-name candidates, if any).
    for (const name of ["r.M", "s.M"])
      assert.deepEqual(
        find("cyc/cyc.go", name).map((c) => c.target),
        [null],
        name,
      );
    // The shallow route resolves; the deep one is past the budget.
    assert.deepEqual(
      [...find("alias/a.go", "w.M"), ...find("alias/b.go", "v.M")].map(
        (c) => c.target,
      ),
      ["alias/types.go:(Base).M", null],
    );
    // The cycles above end at the lookup met again on its own route.
    assert.ok(cycles > 0, "a lookup cycle was met");
    // Thirteen defined types ending in an interface: the dispatch set.
    assert.ok(
      find("chain/chain.go", "x.Done")[0]?.candidates.includes(
        "chain/chain.go:(Impl).Done",
      ),
    );
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("the store is the same with links resolved in reverse, with the implements pass's lookups forgotten, and after one-file runs", async () => {
  const { base, root, write } = tree();
  try {
    const cold = join(base, "cold.sqlite");
    const projectId = await index(root, cold);
    for (const [seam, label] of [
      [{ reverse: true }, "reverse"],
      [{ forget: true }, "forget"],
      [{ reverse: true, forget: true }, "both"],
    ]) {
      Object.assign(lookupProbe, seam);
      try {
        const path = join(base, `${label}.sqlite`);
        await index(root, path, projectId);
        assert.deepEqual(
          compareRows(storeRows(path), storeRows(cold)),
          [],
          label,
        );
      } finally {
        for (const key of Object.keys(lookupProbe)) delete lookupProbe[key];
      }
    }
    // One file at a time: each Go file edited (a comment) is resolved alone,
    // the others kept; then it is put back.
    const store = join(base, "store.sqlite");
    await index(root, store, projectId);
    for (const [file, text] of Object.entries(files)) {
      if (!file.endsWith(".go")) continue;
      for (const [step, body] of [
        ["edited", `${text}\n// edited\n`],
        ["restored", text],
      ]) {
        write(file, body);
        await index(root, store, projectId);
        const fresh = join(
          base,
          `cold-${file.replace(/\W/g, "_")}-${step}.sqlite`,
        );
        await index(root, fresh, projectId);
        assert.deepEqual(
          compareRows(storeRows(store), storeRows(fresh)),
          [],
          `${file} ${step}`,
        );
      }
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
