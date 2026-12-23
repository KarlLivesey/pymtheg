// SPDX-License-Identifier: MIT
// Re-indexing a Go project after an edit stores what a cold index of the
// edited tree stores: body edits, implementers added or removed, signature,
// embedding and import changes (a dot import, an embedded import and
// `import "C"` too), a failed file, renames, go.mod and go.work.
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { executeGraph } from "../dist/graph/commands.js";
import {
  discoverLanguages,
  indexProject,
  indexSession,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import { compareRows, storeRows } from "../scripts/reindex/dump.ts";
import * as graphStore from "../dist/graph/store.js";
import { graphWork, resetGraphWork } from "../dist/graph/work.js";

const files = {
  "go.mod": "module example.com/m\n\ngo 1.22\n",
  // Another module's file in a directory with no Go file: the resolution
  // build sees its directory, and the analysis's notes build must too.
  "web/app.ts": "export const app = 1;\n",
  "shape/shape.go":
    "package shape\n\ntype Shape interface{ Area() int }\n\ntype Named interface{ Name() string }\n",
  "box/box.go":
    'package box\n\nimport "example.com/m/shape"\n\ntype Box struct{ W, H int }\n\nfunc (b Box) Area() int { return b.W * b.H }\n\nfunc Use(s shape.Shape) int { return s.Area() }\n\nfunc Make() int { return Use(Box{1, 2}) }\n',
  "dot/dot.go":
    'package dot\n\ntype Dot struct{}\n\nfunc (*Dot) Area() int { return 0 }\n\nfunc (Dot) Name() string { return "dot" }\n',
  "emb/emb.go":
    "package emb\n\ntype I interface{ M() }\n\ntype A struct{}\n\nfunc (A) M() {}\n\ntype B struct{}\n\ntype W struct{ A }\n",
  "imp/i.go":
    'package imp\n\nimport ext "strings"\n\ntype S struct{ ext.Builder }\n\ntype I interface{ String() string }\n',
  // The same package as box/box.go: a dot import there does not reach here.
  "box/other.go": "package box\n\nfunc Other() any { return Dot{} }\n",
  // A var described by a selector on its import's name (no qualifier
  // field), read from a package that spells neither its package nor its
  // directory.
  "lib/c.go":
    'package q\n\nimport strings "strings"\n\nvar B = strings.NewReader("")\n',
  "use/u.go":
    'package use\n\nimport qq "example.com/m/lib"\n\nfunc G() int { return qq.B.Len() }\n',
  // An interface embedding an imported one; its implementers elsewhere.
  "ea/c.go": "package shared\n\ntype Contract interface{ Read() int }\n",
  "eb/c.go": "package shared\n\ntype Contract interface{ Write() int }\n",
  "emi/i.go":
    'package emi\n\nimport q "example.com/m/ea"\n\ntype Combined interface{ q.Contract }\n',
  "emu/u.go":
    "package emu\n\ntype Reader int\n\nfunc (Reader) Read() int { return 0 }\n\ntype Writer int\n\nfunc (Writer) Write() int { return 0 }\n",
  // A function with a `!cgo` fallback variant, called from elsewhere.
  "cg/lib.go": "package cg\n\nfunc Result() int { return 0 }\n",
  "cg/fallback.go":
    "//go:build !cgo\n\npackage cg\n\nfunc Result() int { return 0 }\n",
  "cgu/u.go":
    'package cgu\n\nimport p "example.com/m/cg"\n\nfunc F() int { return p.Result() }\n',
  "loc/loc.go":
    "package loc\n\nfunc Closure() int {\n\tf := func(x int) int { return x }\n\treturn f(1)\n}\n",
  // Two types of one package, each with a member of the same name that
  // reads a changed alias: each member brings its own owner.
  "sq/result.go":
    "package sq\n\ntype Old struct{ Field int }\n\ntype New struct{ Field int }\n\ntype Result = Old\n\ntype Answer = Old\n",
  "sf/a.go":
    'package sf\n\nimport "example.com/m/sq"\n\ntype A struct{ Payload sq.Result }\n',
  "sf/b.go":
    'package sf\n\nimport "example.com/m/sq"\n\ntype B struct{ Payload sq.Result }\n\nfunc Make() B { return B{} }\n',
  "sf/value.go": "package sf\n\nvar Value = Make().Payload\n",
  "sfu/use.go":
    'package sfu\n\nimport "example.com/m/sf"\n\nfunc Use() int { return sf.Value.Field }\n',
  "sm/a.go":
    'package sm\n\nimport "example.com/m/sq"\n\ntype A struct{}\n\nfunc (A) Get() sq.Answer { return sq.Answer{} }\n',
  "sm/b.go":
    'package sm\n\nimport "example.com/m/sq"\n\ntype B struct{}\n\nfunc (B) Get() sq.Answer { return sq.Answer{} }\n\nfunc Make() B { return B{} }\n',
  "sm/value.go": "package sm\n\nvar Value = Make().Get()\n",
  "smu/use.go":
    'package smu\n\nimport "example.com/m/sm"\n\nfunc Use() int { return sm.Value.Field }\n',
  // A type gets its method from an embedded one of another package: what it
  // implements changes with neither its own file nor its folder.
  "pro/base.go":
    'package pro\n\ntype Base struct{}\n\nfunc (Base) Label() string { return "" }\n',
  "prt/t.go":
    'package prt\n\nimport "example.com/m/pro"\n\ntype T struct{ pro.Base }\n',
  "pri/i.go": "package pri\n\ntype N = string\n",
  // What an interface has from one it embeds, read through two packages.
  "sel/s.go":
    "package sel\n\ntype Old struct{ Kept int }\n\ntype New struct{ Kept int }\n\ntype Source interface{ Pick() Old }\n",
  "sem/m.go":
    'package sem\n\nimport "example.com/m/sel"\n\ntype Wider interface{ sel.Source }\n\nfunc Open() Wider { return nil }\n',
  "sev/v.go":
    'package sev\n\nimport "example.com/m/sem"\n\nvar Picked = sem.Open().Pick()\n',
  "sew/w.go":
    'package sew\n\nimport "example.com/m/sev"\n\nfunc Use() int { return sev.Picked.Kept }\n',
  // A call on a value of no known type lists each method of its name.
  "job/a.go": "package job\n\ntype First struct{}\n\nfunc (First) Wait() {}\n",
  "run/r.go": "package run\n\nfunc Run(j interface{ Wait() }) { j.Wait() }\n",
  // The only file of a package; its interface is implemented and never named.
  "contract/c.go": "package contract\n\ntype Waiter interface{ Wait() }\n",
  // A type may be called what JavaScript calls a missing name.
  "und/u.go":
    "package und\n\ntype A struct{}\n\nfunc (A) Go() {}\n\ntype B struct{}\n\nfunc (B) Go() {}\n\nvar Undefined = A{}\n",
  "unu/u.go":
    'package unu\n\nimport "example.com/m/und"\n\nfunc Use() { und.Undefined.Go() }\n',
  "zz/broken.go": "package box\n\nfunc Broken( {\n",
  "zz/present.go": "package box\n\nfunc Present() {}\n",
};

test("every edit re-indexes to what a cold index of the edited tree stores", async () => {
  const base = mkdtempSync(join(tmpdir(), "go-incremental-"));
  const root = join(base, "tree");
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  for (const [path, text] of Object.entries(files)) write(path, text);
  const edit = (path, from, to) => write(path, files[path].replace(from, to));
  const steps = [
    [
      "a body edit that moves what follows",
      () => edit("box/box.go", "b.W * b.H", "b.W * b.H * 1"),
    ],
    [
      "the body edit is reverted",
      () => write("box/box.go", files["box/box.go"]),
    ],
    [
      "a comment moves a type and what it embeds",
      () => edit("prt/t.go", "type T", "// T has a Base.\ntype T"),
    ],
    ["the comment goes", () => write("prt/t.go", files["prt/t.go"])],
    [
      "a file declaring an implementer",
      () =>
        write(
          "tri/tri.go",
          "package tri\n\ntype Tri struct{}\n\nfunc (Tri) Area() int { return 3 }\n",
        ),
    ],
    ["an embedded type changes", () => edit("emb/emb.go", "{ A }", "{ B }")],
    [
      "an import's path changes",
      () => edit("imp/i.go", '"strings"', '"bytes"'),
    ],
    [
      "a selector's import changes package",
      () => edit("lib/c.go", 'strings "strings"', 'strings   "bytes"'),
    ],
    [
      "an embedded interface's import changes package",
      () => edit("emi/i.go", '"example.com/m/ea"', '"example.com/m/eb"'),
    ],
    [
      'an import of "C" makes a file cgo-only',
      () => edit("cg/lib.go", "package cg\n", 'package cg\n\nimport "C"\n'),
    ],
    [
      "a dot import is added",
      () =>
        edit(
          "box/box.go",
          'import "example.com/m/shape"\n',
          'import (\n\t"example.com/m/shape"\n\t. "example.com/m/dot"\n)\n\nfunc Dots() Dot { return Dot{} }\n',
        ),
    ],
    [
      "the dot import is removed",
      () => write("box/box.go", files["box/box.go"]),
    ],
    [
      "one local func literal becomes two",
      () =>
        edit(
          "loc/loc.go",
          "return x }\n",
          "return x }\n\tf = func(x int) int { return -x }\n",
        ),
    ],
    [
      "a failed file moves into the implementers' package",
      () => {
        rmSync(join(root, "zz/broken.go"));
        write("box/broken.go", files["zz/broken.go"]);
      },
    ],
    [
      "a file is renamed",
      () => renameSync(join(root, "tri/tri.go"), join(root, "tri/triangle.go")),
    ],
    [
      "a signature changes",
      () => edit("dot/dot.go", "Area() int", "Area() int64"),
    ],
    ["a file is deleted", () => rmSync(join(root, "tri/triangle.go"))],
    [
      "an alias two same-named fields read changes",
      () => edit("sq/result.go", "Result = Old", "Result = New"),
    ],
    [
      "an alias two same-named methods return changes",
      () =>
        write(
          "sq/result.go",
          files["sq/result.go"]
            .replace("Result = Old", "Result = New")
            .replace("Answer = Old", "Answer = New"),
        ),
    ],
    // Imports the file's declarations do not read, or read under another
    // name for the same package: only its own directory is decided again,
    // though `sq.Result` reaches a value other packages select from.
    [
      "an import no declaration reads is added",
      () =>
        edit(
          "sf/b.go",
          'import "example.com/m/sq"\n',
          'import (\n\t"example.com/m/lib"\n\t"example.com/m/sq"\n\t"strings"\n)\n\nfunc Text() { strings.ToUpper(""); q.B.Len() }\n',
        ),
    ],
    [
      "an import and its uses are renamed",
      () =>
        write(
          "sf/b.go",
          files["sf/b.go"]
            .replace('"example.com/m/sq"', 'r "example.com/m/sq"')
            .replace("sq.Result", "r.Result"),
        ),
    ],
    [
      "only the import is renamed",
      () => edit("sf/b.go", '"example.com/m/sq"', 'r "example.com/m/sq"'),
    ],
    [
      "an import takes a predeclared type's name",
      () =>
        edit(
          "dot/dot.go",
          "package dot\n",
          'package dot\n\nimport int "strings"\n',
        ),
    ],
    ...[
      ["is added", "type Labelled interface{ Label() N }"],
      ["becomes generic", "type Labelled[X any] interface{ Label() N }"],
      ["asks for another type", "type Labelled interface{ Label() M }"],
    ].map(([what, text]) => [
      `an interface that a promoted method satisfies ${what}`,
      () =>
        write("pri/i.go", `${files["pri/i.go"]}\ntype M = int\n\n${text}\n`),
    ]),
    [
      "the result of an embedded interface's method changes",
      () => edit("sel/s.go", "Pick() Old", "Pick() New"),
    ],
    [
      "an embedded interface goes",
      () => edit("sel/s.go", "type Source interface{ Pick() Old }\n", ""),
    ],
    ["and comes back", () => write("sel/s.go", files["sel/s.go"])],
    ...["Second", "Renamed"].map((type) => [
      `a type ${type} has the method a value of no known type is called with`,
      () =>
        write(
          "job/a.go",
          `${files["job/a.go"]}\ntype ${type} struct{}\n\nfunc (${type}) Wait() {}\n`,
        ),
    ]),
    [
      "it goes, and one called undefined comes",
      () => {
        write("job/a.go", files["job/a.go"]);
        edit("und/u.go", "= A{}\n", "= B{}\n\ntype undefined struct{}\n");
      },
    ],
    // The first file of a package holds its symbol, which importers link to.
    [
      "a new file comes first in an imported package",
      () =>
        write(
          "shape/a.go",
          "package shape\n\ntype Also struct{}\n\nfunc (Also) Area() int { return 2 }\n\nfunc (Also) Wait() {}\n",
        ),
    ],
    [
      "it is renamed to come last",
      () => {
        renameSync(join(root, "shape/a.go"), join(root, "shape/z.go"));
      },
    ],
    [
      "a new package comes with it gone",
      () => {
        rmSync(join(root, "shape/z.go"));
        write("new/n.go", "package new\n\nfunc New() {}\n");
      },
    ],
    [
      "a package goes whose interface others implement unnamed",
      () => rmSync(join(root, "contract/c.go")),
    ],
    [
      "that package comes back",
      () => write("contract/c.go", files["contract/c.go"]),
    ],
    [
      "another language gets a file",
      () => write("web/more.ts", "export const more = 2;\n"),
    ],
    [
      "go.mod's module path changes",
      () => write("go.mod", "module example.com/n\n\ngo 1.22\n"),
    ],
    ["go.work appears", () => write("go.work", "go 1.22\n\nuse .\n")],
  ];
  /** Changed names, and files decided again, of the narrow import edits. */
  const ownDirectory = new Map([
    ["an import no declaration reads is added", [1, 3]],
    ["an import and its uses are renamed", [1, 3]],
    // `Text` of another package's interface is no business of this one's.
    ["an interface that a promoted method satisfies is added", [2, 2]],
    // Its package (1 file), its importer and the call of `Wait`.
    ["a new file comes first in an imported package", [2, 4]],
  ]);
  try {
    const registry = await discoverLanguages();
    // It may keep a program, as the sync process may: the resolver's index is
    // kept, and the tests compare it with a new one each time it is used.
    const session = indexSession({ registry, programBytes: 2 ** 30 });
    const index = () => executeGraph({ command: "index", root }, { session });
    assert.equal((await index()).sync.complete, true);
    for (const [step, [name, change]] of steps.entries()) {
      change();
      resetGraphWork();
      assert.equal((await index()).sync.complete, true, name);
      // A body edit changes no declaration's resolution data: the session
      // keeps the implements decisions. Once the previous run wrote only
      // that file, the key hashes only it again, once: each link is resolved
      // in one pass (each kept value checked against a remake under the
      // tests, C-56).
      if (step < 4) assert.equal(graphWork.counts["go.indexChecked"], 1, name);
      if (step < 2)
        assert.deepEqual(
          [
            graphWork.counts["go.implementsMade"] ?? 0,
            (graphWork.counts["go.implementsReused"] ?? 0) > 0,
            step === 1 ? graphWork.counts["go.implementsKeyParts"] : 1,
          ],
          [0, true, 1],
          name,
        );
      // A signature change in one package: the session's last decisions
      // stand for every pair no package of which can read it (C-56c).
      if (name === "a signature changes")
        assert.deepEqual(
          [
            graphWork.counts["go.implementsUpdated"] > 0,
            graphWork.counts["go.typeInterfacePairsReused"] > 0,
          ],
          [true, true],
          JSON.stringify(graphWork.counts),
        );
      if (ownDirectory.has(name))
        assert.deepEqual(
          [
            graphWork.counts["go.incrementalNames"],
            graphWork.counts["analyze.go.decisionFiles"],
          ],
          ownDirectory.get(name),
          `${name}: ${JSON.stringify(graphWork.counts)}`,
        );
      if (/^a new |^it is renamed to come/.test(name))
        assert.equal(graphWork.counts["analyze.go.scoped"], 1, name);
      const rows = storeRows(
        join(root, ".pymtheg/rebuildable/code-graph.sqlite"),
      );
      const path = join(base, `cold-${step}.sqlite`);
      const cold = openSqliteGraphStore(path, rows.project[0]);
      try {
        await indexProject(root, registry, graphStore.graphStorage(cold), {
          excludeDirectories: [".pymtheg"],
        });
      } finally {
        graphStore.close(cold);
      }
      assert.deepEqual(compareRows(rows, storeRows(path)), [], name);
      rmSync(path, { force: true });
    }
    // C-56c review: an import's target leaving the build, and a failed file
    // deleted, both reach the importer's decisions. Under the tests the
    // decisions made again from the last are checked against the whole
    // pass (the index fails otherwise); each step also equals cold.
    /** A small project of its own: `put` writes, `step` indexes in its
     * session and checks the store equals cold. */
    const project = (name) => {
      const at = join(base, name);
      const session = indexSession({ registry });
      const put = (path, text) => {
        mkdirSync(dirname(join(at, path)), { recursive: true });
        writeFileSync(join(at, path), text);
      };
      const step = async (what) => {
        assert.equal(
          (await executeGraph({ command: "index", root: at }, { session })).sync
            .complete,
          true,
          what,
        );
        const rows = storeRows(
          join(at, ".pymtheg/rebuildable/code-graph.sqlite"),
        );
        const path = join(base, `${name}-cold.sqlite`);
        rmSync(path, { force: true });
        const cold = openSqliteGraphStore(path, rows.project[0]);
        try {
          await indexProject(at, registry, graphStore.graphStorage(cold), {
            excludeDirectories: [".pymtheg"],
          });
        } finally {
          graphStore.close(cold);
        }
        assert.deepEqual(compareRows(rows, storeRows(path)), [], what);
      };
      put("go.mod", "module example.com/m\n\ngo 1.22\n");
      return { at, put, step };
    };
    const e = "package b\n\ntype E struct{}\n\nfunc (E) M() {}\n";
    const broken = "package b\n\nfunc Broken( {\n";
    const small = project("small");
    small.put(
      "a/a.go",
      'package a\n\nimport "example.com/m/b"\n\ntype T struct{ b.E }\n\ntype I interface{ M() }\n',
    );
    small.put("b/b.go", e);
    small.put("b/notes.txt", "kept\n");
    await small.step("small first index");
    small.put("b/b.go", `//go:build ignore\n\n${e}`);
    await small.step("the imported package's only file leaves the build");
    small.put("b/b.go", e);
    await small.step("it comes back");
    small.put("b/broken.go", broken);
    await small.step("a failed file added");
    rmSync(join(small.at, "b/broken.go"));
    await small.step("the failed file deleted");
    // An import whose directory has only a failed file, which is deleted:
    // the importer's signatures read a package found only now.
    const failedOnly = project("failed-only");
    failedOnly.put(
      "a/a.go",
      'package a\n\nimport "example.com/m/b"\n\ntype T struct{}\n\nfunc (T) M(b.E) {}\n\ntype I interface{ M(b.E) }\n',
    );
    failedOnly.put("b/b.go", broken);
    failedOnly.put("b/keep.ts", "export const keep = 1;\n");
    await failedOnly.step("an import's only file failed");
    rmSync(join(failedOnly.at, "b/b.go"));
    await failedOnly.step("that failed file deleted");
    // A possible carrier through an import of a directory with no Go file,
    // which gains a failed one.
    const carrier = project("carrier");
    carrier.put(
      "a/a.go",
      'package a\n\nimport "strings"\n\ntype t struct{ strings.Builder }\n\ntype i interface{ m() }\n',
    );
    carrier.put(
      "c/c.go",
      'package c\n\nimport "example.com/m/b"\n\ntype C struct{ b.E }\n',
    );
    carrier.put("b/keep.ts", "export const keep = 1;\n");
    await carrier.step("an import of a directory with no Go file");
    carrier.put("b/b.go", broken);
    await carrier.step("that directory gains a failed file");
    // `c.U`'s method set is not known (a method on an alias of a pointer),
    // so once `c` imports `to` it may hold `to`'s unexported method: `a.T`,
    // in a file that names neither edit, no longer provably implements.
    const reach = project("reach");
    const unknown =
      "package c\n\ntype V struct{}\n\ntype A = *V\n\nfunc (A) N() {}\n\ntype U struct{}\n";
    reach.put(
      "a/a.go",
      'package a\n\nimport (\n\t"example.com/m/c"\n\t"example.com/m/to"\n)\n\ntype T struct {\n\tto.S\n\tc.U\n}\n',
    );
    reach.put(
      "to/to.go",
      "package to\n\ntype I interface{ m() }\n\ntype S struct{}\n\nfunc (S) m() {}\n",
    );
    reach.put("c/c.go", unknown);
    await reach.step("a package that does not reach the interface's");
    reach.put(
      "c/c.go",
      `${unknown.replace("package c\n", 'package c\n\nimport "example.com/m/to"\n')}\nfunc F() { _ = to.S{} }\n`,
    );
    await reach.step("it imports that package");
    reach.put("c/c.go", unknown);
    await reach.step("that import is removed again");
    // A method written on an alias is the aliased type's: a type elsewhere
    // that embeds that type, naming neither, gains or loses an interface.
    const aliased = project("aliased");
    const param = "package model\n\ntype Param struct{}\n";
    const client = (version, receiver, type) =>
      `package service\n\nimport "example.com/m/${version}"\n\ntype Client struct{}\n\ntype Older = Client\n\ntype Legacy = Older\n\nfunc (${receiver}) Send(p ${type}) {}\n`;
    aliased.put(
      "v1/param.go",
      `${param}\ntype Other struct{}\n\ntype Sender interface{ Send(Param) }\n`,
    );
    aliased.put("v2/param.go", param);
    // The package's first file, which holds its package symbol, is another.
    aliased.put("service/a.go", "package service\n\ntype Backup struct{}\n");
    aliased.put(
      "adapter/a.go",
      'package adapter\n\nimport "example.com/m/service"\n\ntype Wrapper struct{ service.Client }\n\ntype Pointer struct{ *service.Client }\n',
    );
    for (const [version, receiver, type, what] of [
      ["v1", "Legacy", "model.Param", "a method on an alias"],
      ["v2", "Legacy", "model.Param", "its parameter's import changes"],
      ["v1", "Legacy", "model.Param", "that import is back"],
      ["v1", "Legacy", "model.Other", "only its signature changes"],
      ["v1", "*Legacy", "model.Param", "a pointer receiver"],
      ["v2", "*Legacy", "model.Param", "and its parameter's import"],
    ]) {
      aliased.put("service/client.go", client(version, receiver, type));
      await aliased.step(what);
    }
    // The alias, or one it is written through, names another type: the
    // method moves though nothing says it changed.
    const first = client("v1", "Legacy", "model.Param");
    const through = first.replace("Older = Client", "Older = Backup");
    const renamed = first
      .replace("Legacy = Older", "Legacy = Backup")
      .replace('import "', 'import alt "')
      .replace("model.Param", "alt.Param");
    for (const [text, what] of [
      [first, "the alias's method before it moves"],
      [renamed, "the alias moves as the method's import is renamed"],
      [first, "both are back"],
      [through, "an alias it is written through moves"],
      [first, "that alias is back"],
    ]) {
      aliased.put("service/client.go", text);
      await aliased.step(what);
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
