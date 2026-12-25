// SPDX-License-Identifier: MIT
// A Go call through a local binding that provably holds exactly one func
// literal targets the enclosing function, with the binding's name and span in
// `data.localBinding` (the Rust and TypeScript form). A call through a
// parameter, result or receiver stays unresolved with the reason `local`.
// Anything else (two assignments, an address taken, a named function value)
// is as before.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  discoverLanguages,
  indexProject,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import * as graphStore from "../dist/graph/store.js";

const source = `package p

import (
	"example.org/lib"
	"nosuch"
	"os"
)

type Op func(int) int

func Closure() int {
	f := func(x int) int { return x }
	return f(1)
}

func Copies(p func()) {
	run := func() {}
	{
		run := run
		run()
		var next = run
		next()
		var typedCopy func() = next
		typedCopy()
	}
	changed := run
	changed = Other1
	changed()
	arg := p
	arg()
	p, n := run, 1
	_ = n
	p()
	var typed HF = run
	typed.Reset()
	typed()
}

func Recursive() int {
	var fib func(int) int
	fib = func(n int) int {
		if n < 2 {
			return n
		}
		return fib(n-1) + fib(n-2)
	}
	return fib(5)
}

func Twice(c bool) int {
	g := func() int { return 1 }
	if c {
		g = func() int { return 2 }
	}
	again := g
	return g() + again()
}

func Escapes() int {
	e := func() int { return 1 }
	swap(&e)
	escaped := e
	return e() + escaped()
}

func swap(p *func() int) {}

func Named() int {
	h := Closure
	return h()
}

func Shadowed() int {
	s := func() int { return 1 }
	{
		s := Closure
		return s()
	}
}

func Param(pf func() int, op Op) (rf func() int) {
	rf = pf
	return func() int { return pf() + op(1) + rf() }
}

func (o Op) Apply() int { return o(2) }

func Nested() int {
	k := func() int { return 3 }
	inner := func() int { return k() }
	return inner()
}

func Reassigned() int {
	var f func() int
	f = Closure
	return f()
}

func mk() (int, func()) { return 0, func() {} }

func Multi() {
	var c func()
	_, c = mk()
	c()
}

type HF func()

func (h *HF) Reset() { *h = nil }

func NamedType() {
	var h HF = func() {}
	h.Reset()
	copyH := h
	copyH()
	h()
}

func NamedTypeWritten() {
	var w HF
	w = func() {}
	w()
}

func Other() int { return 7 }

func Identity[T any](v T) T { return v }

func VarNamed() int {
	var f = Other
	var g func() int = Other
	pick := Identity[int]
	var typed func(int) int = Identity[int]
	clone := typed
	slice := Identity[[]int]
	indexed := []func() int{Other}[0]
	return pick(f()) + clone(g()) + slice([]int{indexed()})[0]
}

func Ranged(fs []func()) {
	var g func()
	g = func() {}
	for _, g = range fs {
	}
	g()
}

func Received(ch chan func()) {
	var f func()
	f = func() {}
	select {
	case f = <-ch:
	default:
	}
	f()
}

func mk2() (func(), error) { return func() {}, nil }

func Redeclared() {
	f := func() {}
	g := func() { f() }
	f, err := mk2()
	_ = err
	g()
}

func Other1() {}

func RedeclaredVar() {
	var f func()
	f, n := Other1, 1
	_ = n
	f()
}

var pkg = func() int { return 1 }

var literal = func() int {
	c := func() int { return 1 }
	return c()
}

var typed func() int = func() int {
	c := func() int { return 2 }
	return c()
}

func Package() int { return pkg() }

func start(bad bool) (func(), error) {
	if bad {
		return nil, nil
	}
	stop := func() { _ = func() int { return 1 } }
	return stop, nil
}

func adder(n int) func(int) func() int {
	return func(m int) func() int { return func() int { return n + m } }
}

func either(given func()) func() {
	if given != nil {
		return given
	}
	return func() {}
}

func named() (run func()) {
	run = func() {}
	return
}

func deferred() (run func()) {
	defer func() { run = Other1 }()
	return func() {}
}

func handler() HF { return func() {} }

func Results() {
	stop, _ := start(false)
	defer stop()
	adder(1)(2)
	adder(1)(2)()
	mine := either(nil)
	mine()
	other := named()
	other()
	later := deferred()
	later()
	h := handler()
	h.Reset()
	h()
	handler()()
}

var table = []func(){Closure}

var index = []int{0}

type box[T any] struct{ value T }

type router struct{ handlers []func() }

func Convert[T ~int](n int, fs []func(), r router) T {
	type celsius int
	_ = celsius(n)
	_ = (*celsius)(&n)
	_ = (*T)(nil)
	table[n]()
	r.handlers[n]()
	lib.Handlers[0]()
	lib.New[box[int]]()
	lib.New[lib.Box[int]]()
	lib.Handlers[index[0]]()
	lib.Handlers[os.Args[1]]()
	for _, each := range fs {
		each()
	}
	nosuch.Do()
	undeclared()
	return T(n)
}
`;

function tree(text) {
  const base = mkdtempSync(join(tmpdir(), "go-local-"));
  const root = join(base, "tree");
  const write = (path, body) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  };
  write(
    "go.mod",
    "module example.com/m\n\ngo 1.22\n\nrequire example.org/lib v1.0.0\n",
  );
  write("p/p.go", text);
  return { base, root, write };
}

test("calls through one local func literal target the enclosing function; parameter calls are `local`", async () => {
  const { base, root } = tree(source);
  const store = openSqliteGraphStore(join(base, "graph.sqlite"));
  try {
    await indexProject(
      root,
      await discoverLanguages(),
      graphStore.graphStorage(store),
    );
    const symbols = new Map(
      graphStore
        .findSymbols(store, { file: "p/p.go" })
        .map((symbol) => [symbol.id, symbol]),
    );
    const links = graphStore.links(store);
    const calls = links
      .filter(
        (link) =>
          link.file === "p/p.go" &&
          ["calls", "local-calls"].includes(link.kind),
      )
      .map((link) => ({
        name: link.targetName,
        from: symbols.get(link.sourceId)?.name,
        target: link.targetId ? symbols.get(link.targetId)?.name : null,
        localBinding: link.data?.localBinding?.name ?? null,
        reason: link.data?.reason ?? null,
        ...(link.data?.closure ? { closure: true } : {}),
      }))
      .sort((a, b) =>
        `${a.from} ${a.name}`.localeCompare(`${b.from} ${b.name}`),
      );
    const by = (from, name) =>
      calls.filter((call) => call.from === from && call.name === name);
    // One func literal: the enclosing function, with the binding.
    assert.deepEqual(by("Closure", "f"), [
      {
        name: "f",
        from: "Closure",
        target: "Closure",
        localBinding: "f",
        reason: null,
      },
    ]);
    // A shadowing copy reads the outer value but the call names the inner binding.
    const start = source.indexOf("run := run");
    assert.deepEqual(
      links.find(
        (link) => link.kind === "local-calls" && link.targetName === "run",
      )?.data?.localBinding,
      { name: "run", start, end: start + 3 },
    );
    for (const name of ["run", "next", "typedCopy"])
      assert.deepEqual(
        by("Copies", name).map((call) => [call.target, call.localBinding]),
        [["Copies", name]],
      );
    // Declared without a value, assigned one func literal (recursion).
    assert.equal(by("Recursive", "fib").length, 3);
    for (const call of by("Recursive", "fib"))
      assert.deepEqual(
        [call.target, call.localBinding, call.reason],
        ["Recursive", "fib", null],
      );
    // From a closure inside the same function.
    for (const name of ["k", "inner"])
      assert.deepEqual(
        by("Nested", name).map((call) => [call.target, call.localBinding]),
        [["Nested", name]],
        name,
      );
    // Two literals, or a write the extractor cannot see: as before.
    for (const [from, name] of [
      ["Twice", "g"],
      ["Twice", "again"],
      ["Escapes", "e"],
      ["Escapes", "escaped"],
      ["Copies", "changed"],
      ["Copies", "arg"],
    ])
      assert.deepEqual(
        by(from, name).map((call) => [
          call.target,
          call.localBinding,
          call.reason,
        ]),
        [[null, null, "function-value"]],
        `${from} ${name}`,
      );
    // Declared without a value and written once, but not with a func
    // literal: a named function, or one value of a multi-value call. No
    // claim; the target is the one main gives.
    assert.deepEqual(
      by("Reassigned", "f").map((call) => [call.target, call.localBinding]),
      [[null, null]],
    );
    assert.deepEqual(
      by("Multi", "c").map((call) => [call.target, call.localBinding]),
      [[null, null]],
    );
    // The same named function with an inferred or explicit func type.
    assert.deepEqual(
      [...by("VarNamed", "f"), ...by("VarNamed", "g")].map((call) => [
        call.name,
        call.target,
        call.localBinding,
      ]),
      [
        ["f", "Other", null],
        ["g", "Other", null],
      ],
    );
    for (const name of ["pick", "clone", "slice"])
      assert.deepEqual(
        by("VarNamed", name).map((call) => call.target),
        ["Identity"],
        name,
      );
    assert.equal(by("VarNamed", "indexed")[0].target, null);
    // A func literal, then a write the extractor cannot follow (a range or
    // receive `=`): no claim, as main.
    for (const [from, name] of [
      ["Ranged", "g"],
      ["Received", "f"],
    ])
      assert.deepEqual(
        by(from, name).map((call) => [call.target, call.localBinding]),
        [[null, null]],
        `${from} ${name}`,
      );
    // A `:=` that re-declares a name already in scope writes it: a closure
    // that captured the binding, or a later call, never sees one literal.
    for (const from of ["Redeclared", "RedeclaredVar"])
      assert.deepEqual(
        by(from, "f").map((call) => [call.target, call.localBinding]),
        [[null, null]],
        from,
      );
    // A binding of a named func type: a method may write it (`h.Reset()`
    // takes `&h`), so it is never claimed, with a value or written once.
    for (const [from, name] of [
      ["NamedType", "h"],
      ["NamedType", "copyH"],
      ["Copies", "typed"],
      ["NamedTypeWritten", "w"],
    ])
      assert.deepEqual(
        by(from, name).map((call) => [call.target, call.localBinding]),
        [[null, null]],
        `${from} ${name}`,
      );
    // A named function value, shadowing included: its own target, as before.
    assert.deepEqual(
      by("Named", "h").map((call) => [call.target, call.localBinding]),
      [["Closure", null]],
    );
    assert.deepEqual(
      by("Shadowed", "s").map((call) => [call.target, call.localBinding]),
      [["Closure", null]],
    );
    // A func literal that the called function gives at every `return` is
    // that function's own code. Not where one path gives something else, a
    // named result can be assigned, a pointer method may have written the
    // variable, or it is the literal's own result that is called.
    const results = Object.fromEntries(
      calls
        .filter(
          (call) => call.from === "Results" && !/^[a-z]+$/.test(call.name),
        )
        .concat(
          ["stop", "mine", "other", "later", "h"].flatMap((name) =>
            by("Results", name),
          ),
        )
        .map((call) => [call.name, call.closure ? call.target : call.reason]),
    );
    assert.deepEqual(results, {
      "adder(1)": "adder",
      "adder(1)(2)": "function-value",
      "h.Reset": null,
      "handler()": "handler",
      stop: "start",
      mine: "function-value",
      other: "function-value",
      later: "function-value",
      h: "function-value",
    });
    // A conversion to the function's own type; and why the others have none.
    assert.deepEqual(
      calls
        .filter((call) => call.from === "Convert")
        .map((call) => [call.name, call.target ?? call.reason]),
      [
        ["*celsius", "p.go:Convert.celsius"],
        ["*T", "type-parameter"],
        ["celsius", "p.go:Convert.celsius"],
        ["each", "function-value"],
        ["lib.Handlers[0]", "function-value"],
        ["lib.Handlers[index[0]]", "function-value"],
        ["lib.Handlers[os.Args[1]]", "function-value"],
        ["lib.New", "import-unresolved"],
        ["lib.New", "import-unresolved"],
        ["nosuch.Do", "import-unresolved"],
        ["r.handlers[n]", "function-value"],
        ["T", "type-parameter"],
        ["table[n]", "function-value"],
        ["undeclared", "declaration-not-found"],
      ],
    );
    // Parameter, result and receiver calls: unresolved, `local`.
    for (const [from, name] of [
      ["Param", "pf"],
      ["Copies", "p"],
      ["Param", "op"],
      ["Param", "rf"],
      ["Apply", "o"],
    ])
      assert.deepEqual(
        by(from, name).map((call) => [
          call.target,
          call.localBinding,
          call.reason,
        ]),
        [[null, null, "local"]],
        `${from} ${name}`,
      );
    // A package-level func literal is not local: as before.
    assert.deepEqual(
      by("Package", "pkg").map((call) => [call.localBinding, call.reason]),
      [[null, null]],
    );
    // A closure inside a package-level func literal has no enclosing
    // function to target: as before.
    assert.deepEqual(
      calls
        .filter((call) => call.name === "c" && call.from !== "Multi")
        .map((call) => [call.target, call.localBinding, call.reason]),
      [
        [null, null, "function-value"],
        [null, null, "function-value"],
      ],
    );
  } finally {
    graphStore.close(store);
    rmSync(base, { recursive: true, force: true });
  }
});
