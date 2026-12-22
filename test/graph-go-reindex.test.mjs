// SPDX-License-Identifier: MIT
// C-22 for Go: after every edit, an incremental re-index must leave the store
// identical, row for row, to a cold index of the edited tree, through method
// sets, embedding, imports, test files, build variants, renames and checkouts.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { executeGraph } from "../dist/graph/commands.js";
import { indexProject, openSqliteGraphStore } from "../dist/graph/index.js";
import { compareRows, storeRows } from "../scripts/reindex/dump.ts";
import * as graphStore from "../dist/graph/store.js";

import {
  equalAfterEveryStep,
  registry,
  targetFile,
} from "./reindex-equality-harness.ts";

const goA = `package a

// Hello greets.
func Hello() string { return "hello" }

type T struct{ N int }

func (t T) Size() int { return t.N }

func Failure() error { return nil }
`;
const goB = `package b

import "example.com/m/a"

func Use() int {
	_ = a.Hello()
	_ = a.Extra()
	_ = a.Other()
	var t a.T
	return t.Size()
}

func Fail() error { return nil }
`;

test("Go: incremental re-index equals a cold index after every kind of edit", async () => {
  const steps = [
    {
      name: "comment-only edit",
      edit: (t) => t.write("a/a.go", "// Leading comment.\n" + goA),
    },
    {
      name: "body-only edit",
      route: "scoped",
      edit: (t) =>
        t.write(
          "a/a.go",
          goA.replace('{ return "hello" }', '{ _ = 0; return "hello!" }'),
        ),
    },
    {
      name: "new export in a widely imported file",
      route: "scoped",
      edit: (t) => t.write("a/a.go", goA + "\nfunc Extra() int { return 2 }\n"),
      check: (store) =>
        assert.equal(targetFile(store, "b/b.go", "a.Extra"), "a/a.go"),
    },
    {
      name: "rename that export",
      edit: (t) => t.write("a/a.go", goA + "\nfunc Other() int { return 2 }\n"),
      check: (store) =>
        assert.equal(targetFile(store, "b/b.go", "a.Extra"), null),
    },
    {
      name: "remove the renamed export",
      edit: (t) => t.write("a/a.go", goA),
    },
    {
      name: "add a file that declares a name another file uses",
      edit: (t) =>
        t.write(
          "a/extra.go",
          "package a\n\nfunc Extra() int { return 1 }\ntype error = int\n",
        ),
      check: (store) =>
        assert.equal(targetFile(store, "b/b.go", "a.Extra"), "a/extra.go"),
    },
    {
      name: "delete that file",
      edit: (t) => t.remove("a/extra.go"),
      check: (store) =>
        assert.equal(targetFile(store, "b/b.go", "a.Extra"), null),
    },
    {
      name: "rename a file",
      edit: (t) => t.rename("b/b.go", "b/use.go"),
    },
    {
      name: "remove a declaration other files use",
      edit: (t) =>
        t.write(
          "a/a.go",
          goA.replace("func (t T) Size() int { return t.N }\n", ""),
        ),
      check: (store) =>
        assert.equal(targetFile(store, "b/use.go", "t.Size"), null),
    },
    {
      name: "a syntax error fails the edited file",
      edit: (t) => t.write("a/a.go", goA + "\nfunc broken( {\n"),
    },
    {
      name: "repair it",
      edit: (t) => t.write("a/a.go", goA),
      check: (store) =>
        assert.equal(targetFile(store, "b/use.go", "t.Size"), "a/a.go"),
    },
    {
      name: "change go.mod so the import no longer names this module",
      edit: (t) => t.write("go.mod", "module example.com/other\n\ngo 1.22\n"),
      check: (store) =>
        assert.equal(targetFile(store, "b/use.go", "a.Hello"), null),
    },
  ];
  const compared = await equalAfterEveryStep(
    {
      "go.mod": "module example.com/m\n\ngo 1.22\n",
      "a/a.go": goA,
      "b/b.go": goB,
    },
    steps,
  );
  assert.equal(compared.length, steps.length + 1);
});

test("Go: method sets, embedding, imports, test files and build variants agree with cold", async () => {
  const producer = `package producer
type First struct { Field int }
func (First) Run() {}
type Second struct{}
func (Second) Run() {}
type Wrap struct { First }
func Produce() First { return First{} }
`;
  const bridge = `package bridge
import "example.com/m/producer"
var Selected = producer.Produce()
`;
  const files = {
    "go.mod": "module example.com/m\n\ngo 1.22\n",
    "producer/producer.go": producer,
    "bridge/bridge.go": bridge,
    "user/user.go": `package user
import "example.com/m/bridge"
func Use() {
  bridge.Selected.Run()
}
`,
    "wrapper/wrapper.go": `package wrapper
import "example.com/m/producer"
func Use(w producer.Wrap) {
  w.Run()
  _ = w.Field
  _ = w.Renamed
  w.RenamedRun()
}
`,
    "contract/contract.go":
      "package contract\ntype Runner interface { Run() }\nfunc Use(x Runner) { x.Run() }\n",
    "consumer/consumer.go": "package consumer\nfunc Use() { _ = New() }\n",
    "producer/options_linux.go":
      "//go:build linux\n\npackage producer\nfunc Choose() int { return 1 }\n",
    "producer/options_windows.go":
      "//go:build windows\n\npackage producer\nfunc Choose() int { return 2 }\n",
    "producer/portable.go":
      "package producer\nfunc Portable() int { return Choose() }\n",
    "producer/portable_test.go":
      "package producer\nfunc ForTest() error { return nil }\n",
  };
  const target = (store, file, name) => {
    const link = graphStore
      .links(store)
      .find((link) => link.file === file && link.targetName === name);
    return link?.targetId
      ? graphStore.getSymbol(store, link.targetId)?.identity
      : null;
  };
  const implementsRunner = (store) =>
    graphStore
      .links(store)
      .some(
        (link) =>
          link.kind === "implements" &&
          link.file === "producer/producer.go" &&
          link.targetName === "Runner",
      );
  await equalAfterEveryStep(files, [
    {
      name: "change A's return type, selecting a different method in C through B",
      edit: (t) =>
        t.write(
          "producer/producer.go",
          producer.replace(
            "Produce() First { return First{} }",
            "Produce() Second { return Second{} }",
          ),
        ),
      check: (store) =>
        assert.equal(
          target(store, "user/user.go", "bridge.Selected.Run"),
          "(Second).Run",
        ),
    },
    {
      name: "rename a method and a field",
      edit: (t) =>
        t.write(
          "producer/producer.go",
          producer
            .replace("Field int", "Renamed int")
            .replace("(First) Run()", "(First) RenamedRun()"),
        ),
      check: (store) => {
        assert.equal(target(store, "wrapper/wrapper.go", "w.Run"), null);
        assert.equal(target(store, "wrapper/wrapper.go", "w.Field"), null);
      },
    },
    {
      name: "restore the method and field, but change embedding",
      edit: (t) =>
        t.write(
          "producer/producer.go",
          producer.replace("Wrap struct { First }", "Wrap struct { Second }"),
        ),
      check: (store) => {
        assert.equal(
          target(store, "wrapper/wrapper.go", "w.Run"),
          "(Second).Run",
        );
        assert.equal(target(store, "wrapper/wrapper.go", "w.Field"), null);
      },
    },
    {
      name: "add an interface method, removing implementations in another package",
      edit: (t) =>
        t.write(
          "contract/contract.go",
          files["contract/contract.go"].replace(
            "{ Run() }",
            "{ Run(); Stop() }",
          ),
        ),
      check: (store) => assert.equal(implementsRunner(store), false),
    },
    {
      name: "remove the new interface requirement",
      edit: (t) =>
        t.write("contract/contract.go", files["contract/contract.go"]),
      check: (store) => assert.equal(implementsRunner(store), true),
    },
    {
      name: "add a dot import",
      edit: (t) =>
        t.write(
          "consumer/consumer.go",
          'package consumer\nimport . "example.com/m/producer"\nfunc Use() { _ = Produce() }\n',
        ),
      check: (store) =>
        assert.equal(
          targetFile(store, "consumer/consumer.go", "Produce"),
          "producer/producer.go",
        ),
    },
    {
      name: "change a build constraint",
      edit: (t) =>
        t.write(
          "producer/options_linux.go",
          files["producer/options_linux.go"].replace(
            "//go:build linux",
            "//go:build ignore",
          ),
        ),
    },
  ]);
});

test("Go: re-indexes see edits across saves with the same size and time, renames and checkouts", async () => {
  const base = mkdtempSync(join(tmpdir(), "c33-inventory-"));
  const root = join(base, "tree");
  mkdirSync(root);
  const a = join(root, "a.go");
  const b = join(root, "b.go");
  const one = "package p\nfunc One() int { return 1 }\n";
  const two = "package p\nfunc Two() int { return 2 }\n";
  const oldTime = new Date(1_700_000_000_000);
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Pymtheg Test",
        "-c",
        "user.email=fixture@example.com",
        "-c",
        "commit.gpgSign=false",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
  const graph = join(root, ".pymtheg/rebuildable/code-graph.sqlite");
  let step = 0;
  const compare = async (indexed) => {
    const answer = await executeGraph({ command: "index", root });
    assert.equal(answer.sync.complete, true);
    assert.equal(answer.sync.report.indexed, indexed);
    const warm = storeRows(graph);
    const path = join(base, `cold-${step++}.sqlite`);
    const cold = openSqliteGraphStore(path, warm.project[0]);
    try {
      await indexProject(root, registry, graphStore.graphStorage(cold));
    } finally {
      graphStore.close(cold);
    }
    assert.deepEqual(compareRows(warm, storeRows(path)), []);
  };
  try {
    git("init", "--quiet");
    writeFileSync(a, one);
    writeFileSync(b, two);
    git("add", "a.go", "b.go");
    git("commit", "-qm", "Initial declarations");
    const initial = git("rev-parse", "HEAD").trim();
    writeFileSync(a, two);
    writeFileSync(b, one);
    git("commit", "-qam", "Swap declarations");
    const swapped = git("rev-parse", "HEAD").trim();
    git("checkout", "--quiet", "--detach", initial);
    utimesSync(a, oldTime, oldTime);
    await compare(2);
    await compare(0);
    const stamp = statSync(a);
    writeFileSync(a, one.replace("return 1", "return 3"));
    utimesSync(a, oldTime, oldTime);
    assert.equal(statSync(a).size, stamp.size);
    assert.equal(statSync(a).mtimeMs, stamp.mtimeMs);
    await compare(1);
    utimesSync(a, oldTime, new Date(oldTime.getTime() + 1000));
    await compare(0);
    const replacement = join(base, "replacement.go");
    writeFileSync(replacement, one);
    renameSync(replacement, a);
    await compare(1);
    git("checkout", "--quiet", "--detach", swapped);
    await compare(2);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
