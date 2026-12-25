// SPDX-License-Identifier: MIT
// Method sets and values: promotion depth, ambiguity, external embedded
// types, pointer receivers, unexported members, function values and
// values known to come from outside the project. Each case was once a
// confidently wrong link or a candidate set missing the true target.
import assert from "node:assert/strict";
import { test } from "node:test";
import { call, project } from "./fixtures/graph-go/harness.mjs";

const MOD = "module example.com/m\n\ngo 1.22\n";
const lines = (...items) => [...items, ""].join("\n");
const implementsOf = (links) =>
  links
    .filter((link) => link.kind === "implements")
    .map(
      (link) =>
        `${link.at.split(" ")[0]}->${link.targetName}${link.data.pointerReceiver ? "*" : ""}`,
    )
    .sort();

test("a reassigned function value resolves to every assigned value, or is unresolved", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "p/p.go": lines(
      "package p",
      "func F() {}",
      "func G() {}",
      "type T struct{}",
      "func (T) A() {}",
      "func (T) B() {}",
      "func Once() { f := F; f() }",
      "func Twice() { f := F; f = G; f() }",
      "func Multi() { var f, g = F, G; f, g = g, f; f() }",
      "func Method(t T) { m := t.A; m = t.B; m() }",
      "func Closure() { f := F; func() { f = G }(); f() }",
      "func Address() { f := F; p := &f; _ = p; f() }",
      "func Param(f func()) { f = F; f() }",
      "func Redeclare() (int, error) { f, err := F, error(nil); f, err = G, nil; f(); return 0, err }",
    ),
  });
  const result = links
    .filter(
      (link) =>
        /^(local-)?calls$/.test(link.kind) && ["f", "m"].includes(link.at),
    )
    .map((link) => [link.resolution, link.target ?? link.candidates]);
  const both = ["p/p.go:function:F", "p/p.go:function:G"];
  assert.deepEqual(result, [
    // Positive: never reassigned.
    ["resolved", "p/p.go:function:F"],
    // Reassigned to G: every assigned value, never F alone.
    ["resolved", both],
    // Multi-assign swap: the values depend on each other (a cycle), so unresolved.
    ["unresolved", []],
    // Reassigned method values.
    ["resolved", ["p/p.go:method:(T).A", "p/p.go:method:(T).B"]],
    // Written inside a closure.
    ["resolved", both],
    // Address taken: any value possible.
    ["unresolved", []],
    // A parameter's incoming value is unknown.
    ["unresolved", []],
    // `:=` redeclaration in the same scope is a write, not a new variable.
    ["resolved", both],
  ]);
});

test("promoted methods follow Go's depth rules; ambiguity and fields remove them", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "p/p.go": lines(
      "package p",
      "type I interface{ M() }",
      "type A struct{}",
      "func (A) M() {}",
      "type B struct{}",
      "func (B) M() {}",
      "type Amb struct{ A; B }",
      "type Block struct{ A; M int }",
      "type Deep struct{ A }",
      "type Shallow struct{ X; B }",
      "type X struct{ Deep }",
      "type Own struct{ A; B }",
      "func (Own) M() {}",
      "func Use(a Amb, b Block, s Shallow, o Own) { a.M(); s.M(); o.M() }",
    ),
  });
  // Negative: Amb (two depth-1 M) and Block (field M at depth 0) do not implement I.
  // Positive: Shallow takes B.M at depth 1 over A.M at depth 3; Own declares M itself.
  assert.deepEqual(implementsOf(links), [
    "A->I",
    "B->I",
    "Deep->I",
    "Own->I",
    "Shallow->I",
    "X->I",
  ]);
  // Ambiguous selector: candidates, never a definite pick.
  assert.equal(call(links, "p/p.go", "a.M").target, null);
  assert.deepEqual(call(links, "p/p.go", "a.M").candidates, [
    "p/p.go:method:(A).M",
    "p/p.go:method:(B).M",
  ]);
  assert.equal(call(links, "p/p.go", "s.M").target, "p/p.go:method:(B).M");
  assert.equal(call(links, "p/p.go", "o.M").target, "p/p.go:method:(Own).M");
});

test("implements follows the same method sets as selection: promotion counts, an ambiguous selector does not", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "p/p.go": lines(
      "package p",
      "type I interface{ M() }",
      "type A struct{}",
      "func (A) M() {}",
      "type B struct{}",
      "func (B) M() {}",
      "type Amb struct{ A; B }",
      "type Wrap struct{ B }",
      "func Use(i I) { i.M() }",
    ),
  });
  assert.equal(call(links, "p/p.go", "i.M").target, "p/p.go:method:I.M");
  // Amb's M is ambiguous (depth 1 twice): no implementer. Wrap's is B's.
  assert.deepEqual(
    links
      .filter((link) => link.kind === "implements")
      .map((link) => [link.at.split(" ")[0], link.target])
      .sort(),
    [
      ["A", "p/p.go:interface:I"],
      ["B", "p/p.go:interface:I"],
      ["Wrap", "p/p.go:interface:I"],
    ],
  );
});

test("the same method reached by two embedding paths is ambiguous, not definite", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "p/p.go": lines(
      "package p",
      "type I interface{ M() }",
      "type Base struct{}",
      "func (Base) M() {}",
      "type Left struct{ Base }",
      "type Right struct{ Base }",
      "type Outer struct{ Left; Right }",
      "type Single struct{ Left }",
      "func Use(o Outer, s Single) { o.M(); s.M() }",
    ),
  });
  const ambiguous = call(links, "p/p.go", "o.M");
  assert.equal(ambiguous.target, null);
  assert.deepEqual(ambiguous.candidates, []);
  assert.equal(call(links, "p/p.go", "s.M").target, "p/p.go:method:(Base).M");
  assert.ok(!implementsOf(links).includes("Outer->I"));
  assert.ok(implementsOf(links).includes("Single->I"));
});

test("an external embedded type at or above the match depth stops a definite answer", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "p/p.go": lines(
      "package p",
      'import (\n\t"io"\n\t"strings"\n)',
      "type Lener interface{ Len() int }",
      "type Closer interface{ Close() error }",
      "type In3 struct{}",
      "func (In3) Len() int { return 0 }",
      "type Wrap struct{ In3 }",
      "type ExtShallow struct {",
      "\tstrings.Builder",
      "\tWrap",
      "}",
      "type Res struct{}",
      "func (Res) Close() error { return nil }",
      "type Both struct {",
      "\tRes",
      "\tio.Closer",
      "}",
      "type Own struct{ strings.Builder }",
      "func (Own) Len() int { return 1 }",
      "func Use(e ExtShallow, b Both, o Own, w Wrap) { e.Len(); b.Close(); o.Len(); w.Len() }",
    ),
  });
  assert.equal(call(links, "p/p.go", "e.Len").target, null);
  assert.deepEqual(call(links, "p/p.go", "e.Len").candidates, []);
  assert.equal(call(links, "p/p.go", "b.Close").target, null);
  assert.deepEqual(call(links, "p/p.go", "b.Close").candidates, []);
  // Positive: a depth-0 declaration beats any embedded type; no external involved.
  assert.equal(
    call(links, "p/p.go", "o.Len").target,
    "p/p.go:method:(Own).Len",
  );
  assert.equal(
    call(links, "p/p.go", "w.Len").target,
    "p/p.go:method:(In3).Len",
  );
  const impl = implementsOf(links);
  assert.ok(!impl.includes("ExtShallow->Lener"), impl.join());
  assert.ok(!impl.includes("Both->Closer"), impl.join());
  assert.ok(impl.includes("Own->Lener"));
  assert.ok(impl.includes("Wrap->Lener"));
});

test("embedded pointers put pointer-receiver methods in the value method set", async () => {
  const { links, symbols } = await project({
    "go.mod": MOD,
    "p/p.go": lines(
      "package p",
      "type I interface{ M() }",
      "type A struct{}",
      "func (*A) M() {}",
      "type ByPointer struct{ *A }",
      "type ByValue struct{ A }",
    ),
  });
  assert.deepEqual(implementsOf(links), [
    "A->I*",
    "ByPointer->I",
    "ByValue->I*",
  ]);
  const field = (name) =>
    symbols.find((symbol) => symbol.identity === `${name}.A`).data.pointer;
  assert.equal(field("ByPointer"), true);
  assert.equal(field("ByValue"), false);
});

test("unexported members are only selectable from their own package", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "p/p.go": lines(
      "package p",
      "type Inner struct{ secret int }",
      "func (Inner) hidden() {}",
      "type T struct{ Inner }",
      "func (T) private() {}",
      "func (T) Public() {}",
      "func Own(x T) { x.private(); x.hidden(); _ = x.secret }",
    ),
    "p/p_ext_test.go": lines(
      "package p_test",
      'import "example.com/m/p"',
      "func Ext() { var x p.T; x.private(); x.hidden(); _ = x.secret; x.Public() }",
    ),
    "q/q.go": lines(
      "package q",
      'import "example.com/m/p"',
      "func Q(x p.T) { x.private() }",
    ),
  });
  assert.equal(
    call(links, "p/p.go", "x.private").target,
    "p/p.go:method:(T).private",
  );
  assert.equal(
    call(links, "p/p.go", "x.hidden").target,
    "p/p.go:method:(Inner).hidden",
  );
  for (const [file, at] of [
    ["p/p_ext_test.go", "x.private"],
    ["p/p_ext_test.go", "x.hidden"],
    ["q/q.go", "x.private"],
  ]) {
    assert.equal(call(links, file, at).target, null, `${file} ${at}`);
    assert.deepEqual(call(links, file, at).candidates, [], `${file} ${at}`);
  }
  const secret = (file) =>
    links.find(
      (link) =>
        link.kind === "references" &&
        link.file === file &&
        link.at === "x.secret",
    ).target;
  assert.equal(secret("p/p.go"), "p/p.go:field:Inner.secret");
  assert.equal(secret("p/p_ext_test.go"), null);
  assert.equal(
    call(links, "p/p_ext_test.go", "x.Public").target,
    "p/p.go:method:(T).Public",
  );
});

test("values known to come from outside the project never get project candidates", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "p/types.go": lines(
      "package p",
      'import "os"',
      "type F struct{}",
      "func (F) Close() error { return nil }",
      "func (F) Done() {}",
      'func (F) Name() string { return "" }',
      "func (F) Wait() error { return nil }",
      "type G struct{}",
      "func (G) Close() error { return nil }",
      "func (G) Done() {}",
      'func (G) Name() string { return "" }',
      "func (G) Wait() error { return nil }",
      "type Holder struct{ file *os.File }",
    ),
    "p/use.go": lines(
      "package p",
      'import (\n\t"context"\n\t"os"\n\t"golang.org/x/sync/errgroup"\n)',
      "func Use(h Holder, files []*os.File, m map[string]*os.File, ch chan *os.File, any interface{}) {",
      '\tf, _ := os.Open("x")',
      "\tf.Close()",
      "\tctx := context.Background()",
      "\tctx.Done()",
      "\twg, _ := errgroup.WithContext(ctx)",
      "\twg.Wait()",
      "\th.file.Close()",
      "\tfor _, item := range files { item.Name() }",
      "\tfor _, v := range m { v.Name() }",
      "\tc := <-ch",
      "\tc.Close()",
      "\tfiles[0].Close()",
      "\tst, _ := f.Stat()",
      "\tst.Name()",
      "\tx := any.(*os.File)",
      "\tx.Close()",
      "\tl := os.File{}",
      "\tl.Close()",
      "\tmode := os.FileMode(0)",
      "\tmode.String()",
      "\tvar g G",
      "\tg.Close()",
      "\tfor _, u := range []interface{ Close() error }{} { u.Close() }",
      "}",
    ),
  });
  for (const at of [
    "f.Close",
    "ctx.Done",
    "wg.Wait",
    "h.file.Close",
    "item.Name",
    "v.Name",
    "c.Close",
    "files[0].Close",
    "st.Name",
    "x.Close",
    "l.Close",
    "mode.String",
  ]) {
    const link = call(links, "p/use.go", at);
    assert.equal(link.target, null, at);
    assert.deepEqual(link.candidates, [], at);
  }
  // Positive control: a project type still resolves.
  assert.equal(
    call(links, "p/use.go", "g.Close").target,
    "p/types.go:method:(G).Close",
  );
  // Ambiguous control: an anonymous interface value is genuinely unknown → project candidates
  // (documented: such a set may omit external implementations).
  assert.deepEqual(call(links, "p/use.go", "u.Close").candidates, [
    "p/types.go:method:(F).Close",
    "p/types.go:method:(G).Close",
  ]);
});

test("range: one variable over a channel is its element; over a slice it is the index", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "p/p.go": lines(
      "package p",
      "type R struct{ Blobs []int }",
      "func (R) Use() {}",
      "type S struct{}",
      "func (S) Use() {}",
      "func Each() <-chan R { return nil }",
      "func Use(rs []R) {",
      "\tfor r := range Each() { _ = r.Blobs; r.Use() }",
      "\tfor i := range rs { i.Use() }",
      "\tfor k, v := range map[R]R{} { k.Use(); v.Use() }",
      "}",
    ),
  });
  assert.equal(call(links, "p/p.go", "r.Use").target, "p/p.go:method:(R).Use");
  assert.equal(
    links.find((link) => link.at === "r.Blobs").target,
    "p/p.go:field:R.Blobs",
  );
  // Negative: a slice index is an int, never a project method.
  assert.equal(call(links, "p/p.go", "i.Use").target, null);
  assert.deepEqual(call(links, "p/p.go", "i.Use").candidates, []);
  assert.equal(call(links, "p/p.go", "k.Use").target, "p/p.go:method:(R).Use");
  assert.equal(call(links, "p/p.go", "v.Use").target, "p/p.go:method:(R).Use");
});

test("a type-switch variable has the type of its case", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "p/p.go": lines(
      "package p",
      'import "os"',
      "type A struct{}",
      "func (*A) Close() error { return nil }",
      "type B struct{}",
      "func (*B) Close() error { return nil }",
      "func TS(x interface{ Close() error }) {",
      "\tswitch v := x.(type) {",
      "\tcase *os.File:",
      "\t\tv.Close()",
      "\tcase *A:",
      "\t\tv.Close()",
      "\tcase *A, *B:",
      "\t\tv.Close()",
      "\tdefault:",
      "\t\tv.Close()",
      "\t}",
      "}",
      "func Known(b *B) {",
      "\tswitch w := interface{}(b).(type) {",
      "\tcase nil:",
      "\t\t_ = w",
      "\t}",
      "}",
    ),
  });
  const closes = links.filter(
    (link) => link.kind === "calls" && link.at === "v.Close",
  );
  assert.equal(closes.length, 4);
  // External case: unresolved, never project candidates.
  assert.equal(closes[0].target, null);
  assert.deepEqual(closes[0].candidates, []);
  // Project case: definite.
  assert.equal(closes[1].target, "p/p.go:method:(*A).Close");
  // Several types and default: the operand's own description (an anonymous
  // interface: the documented by-name set, which includes both).
  for (const link of closes.slice(2)) {
    assert.equal(link.target, null);
    assert.deepEqual(link.candidates, [
      "p/p.go:method:(*A).Close",
      "p/p.go:method:(*B).Close",
    ]);
  }
});

test("calling an element of a function container is not a call of the container", async () => {
  const { links } = await project({
    "go.mod": MOD + "\nrequire example.com/dep v1.0.0\n",
    "p/p.go": lines(
      "package p",
      'import "example.com/dep"',
      "func A() {}",
      "func B() {}",
      'var handlers = map[string]func(){"a": A}',
      "var fns = []func(){A, B}",
      "func Map[T any](v T) T { return v }",
      "type Count[T any] int",
      "var table map[string]func(int)",
      "var list []func(int)",
      "func Indexed(key string, i int, item struct{ key string }) {",
      "  handlers[item.key](); dep.Zero[*int]()",
      "  table[key](1); list[i](2); dep.Actions[key](3)",
      '  dep.Actions["start"](4); _ = Count[int](5); dep.Run[int](6)',
      "}",
      'func Use() { handlers["a"](); fns[0](); Map[int](1) }',
    ),
  });
  for (const at of ['handlers["a"]', "fns[0]"]) {
    const link = call(links, "p/p.go", at);
    assert.equal(link.target, null, at);
    assert.deepEqual(link.candidates, [], at);
  }
  for (const at of [
    "table",
    "list",
    "handlers",
    "dep.Actions",
    'dep.Actions["start"]',
  ])
    assert.equal(call(links, "p/p.go", at).resolution, "unresolved", at);
  assert.equal(call(links, "p/p.go", "Count").target, "p/p.go:type:Count");
  assert.equal(call(links, "p/p.go", "dep.Run").resolution, "library");
  assert.equal(call(links, "p/p.go", "dep.Zero[*int]").resolution, "library");
  const reference = (at) =>
    links.find((link) => link.kind === "references" && link.at === at);
  for (const name of ["table", "list", "handlers", "fns"])
    assert.equal(reference(name)?.target, `p/p.go:var:${name}`, name);
  for (const name of ["handlers", "dep.Actions"])
    assert.equal(
      links.filter((link) => link.kind === "references" && link.at === name)
        .length,
      2,
      name,
    );
  // Positive: an explicit generic instantiation calls the function.
  const generic = links.find(
    (link) => link.kind === "calls" && link.at.startsWith("Map"),
  );
  assert.equal(generic.target, "p/p.go:function:Map");
});
