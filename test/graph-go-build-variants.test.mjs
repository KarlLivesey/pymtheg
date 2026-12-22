// SPDX-License-Identifier: MIT
// Build variants: a declaration in files with different build constraints is
// a definite target only for a caller every one of whose builds includes
// exactly one agreeing declaration; otherwise the variants are candidates.
import assert from "node:assert/strict";
import { test } from "node:test";
import { graphWork, resetGraphWork } from "../dist/graph/work.js";
import { project } from "./fixtures/graph-go/harness.mjs";

const MOD = "module example.com/m\n\ngo 1.22\n";
const lines = (...items) => [...items, ""].join("\n");
const at = (links, file, text, kind) => {
  const found = links.filter(
    (link) =>
      link.file === file &&
      (kind
        ? link.kind === kind
        : link.kind === "calls" || link.kind === "references") &&
      link.at === text,
  );
  assert.equal(found.length, 1, `${file} ${text}: ${JSON.stringify(found)}`);
  return found[0];
};

test("a field or method promoted differently per variant resolves to each variant's member", async () => {
  // Review of C-4: `items[0].Name` was definite to the Windows field while
  // the Linux build selects the promoted `forwarded.Name`.
  const { links } = await project({
    "go.mod": MOD,
    "v/value_windows.go": lines(
      "package v",
      "type Item struct{ Name string }",
      "func (Item) Run() {}",
    ),
    "v/value_linux.go": lines(
      "package v",
      "type Item struct{ forwarded }",
      "type forwarded struct{ Name string }",
      "func (forwarded) Run() {}",
    ),
    "v/shared.go": lines(
      "package v",
      "type Items []Item",
      "type Same struct{ ID int }",
      "func Use(items Items, it Item, s []Same) {",
      "\t_ = items[0].Name",
      "\titems[0].Run()",
      "\t_ = it.Name",
      "\t_ = s[0].ID",
      "}",
    ),
  });
  const get = (text) => at(links, "v/shared.go", text);
  for (const text of ["items[0].Name", "it.Name"]) {
    assert.equal(get(text).target, null, text);
    assert.equal(get(text).resolution, "resolved", text);
    assert.deepEqual(
      get(text).candidates,
      [
        "v/value_linux.go:field:forwarded.Name",
        "v/value_windows.go:field:Item.Name",
      ],
      text,
    );
  }
  assert.equal(get("items[0].Run").resolution, "resolved");
  assert.deepEqual(get("items[0].Run").candidates, [
    "v/value_linux.go:method:(forwarded).Run",
    "v/value_windows.go:method:(Item).Run",
  ]);
  // One declaration: definite.
  assert.equal(get("s[0].ID").target, "v/shared.go:field:Same.ID");
});

test("a link in a constrained file sees only the variants built with it", async () => {
  // ebpf internal/testutils/netns_linux.go: NetNS is also declared in a
  // `//go:build !linux` file; inside the Linux file it is the Linux NetNS.
  // More choices than the unknown-receiver limit, each selected on its own.
  const tags = Array.from({ length: 21 }, (_, i) => `option${i}`);
  const { links } = await project({
    "go.mod": MOD,
    ...Object.fromEntries(
      tags.map((tag) => [
        `v/${tag}.go`,
        lines(`//go:build ${tag}`, "", "package v", "func pick() {}"),
      ]),
    ),
    "v/use.go": lines(
      `//go:build ${tags.join(" || ")}`,
      "",
      "package v",
      "func use() { pick() }",
    ),
    "t/netns_linux.go": lines(
      "package t",
      "type NetNS struct{ f int }",
      "func (h *NetNS) close() {}",
      "func use(ns *NetNS) { ns.close(); _ = ns.f }",
    ),
    "t/netns_other.go": lines(
      "//go:build !linux",
      "",
      "package t",
      "type NetNS struct{}",
    ),
    "t/extra_unix.go": lines(
      "//go:build unix && !linux",
      "",
      "package t",
      "func (h *NetNS) extra() {}",
      "func use2(ns *NetNS) { ns.extra() }",
    ),
    // x/sys/unix: one variable per port file, read from per-port files.
    "u/addr_darwin_amd64.go": lines("package u", "var addr uintptr"),
    "u/addr_openbsd_ppc64.go": lines("package u", "var addr uintptr"),
    "u/addr_openbsd_arm64.go": lines("package u", "var addr uintptr"),
    "u/use_openbsd_ppc64.go": lines(
      "package u",
      "func a() uintptr { return addr }",
    ),
    "u/use_openbsd.go": lines("package u", "func b() uintptr { return addr }"),
    // A port Go no longer has (openbsd/mips64), and one it never had (zos).
    "u/raw_openbsd.go": lines("package u", "func raw() {}"),
    "u/raw_darwin.go": lines("package u", "func raw() {}"),
    "u/use_openbsd_mips64.go": lines("package u", "func c() { raw() }"),
    "u/ws_aix.go": lines("package u", "type WS uint32"),
    "u/ws_zos_s390x.go": lines(
      "package u",
      "type WS uint32",
      "func (WS) E() {}",
    ),
    // The go command ignores `_` and `.` files (templates kept beside code).
    "u/_frame.go": lines("package u", "type frame struct{}"),
    "u/frame.go": lines("package u", "type frame struct{}", "var f frame"),
  });
  // Resolved to the variants that are its declaration in some build of the
  // referencing file: one, or every one that can be.
  assert.equal(
    at(links, "u/use_openbsd_ppc64.go", "addr").target,
    "u/addr_openbsd_ppc64.go:var:addr",
  );
  assert.equal(
    at(links, "u/use_openbsd_mips64.go", "raw").target,
    "u/raw_openbsd.go:function:raw",
  );
  assert.equal(
    at(links, "u/ws_zos_s390x.go", "WS", "receiver").target,
    "u/ws_zos_s390x.go:type:WS",
  );
  assert.equal(
    at(links, "u/frame.go", "frame", "references").target,
    "u/frame.go:struct:frame",
  );
  const picked = at(links, "v/use.go", "pick");
  assert.equal(picked.resolution, "resolved");
  assert.deepEqual(
    picked.candidates,
    tags.map((tag) => `v/${tag}.go:function:pick`).sort(),
  );
  const openbsd = at(links, "u/use_openbsd.go", "addr");
  assert.equal(openbsd.resolution, "resolved");
  assert.deepEqual(openbsd.candidates, [
    "u/addr_openbsd_arm64.go:var:addr",
    "u/addr_openbsd_ppc64.go:var:addr",
  ]);
  assert.equal(
    at(links, "t/netns_linux.go", "ns.close").target,
    "t/netns_linux.go:method:(*NetNS).close",
  );
  assert.equal(
    at(links, "t/netns_linux.go", "ns.f").target,
    "t/netns_linux.go:field:NetNS.f",
  );
  // `unix && !linux` builds only with the `!linux` declaration, which the
  // method's constraint implies: definite.
  assert.equal(
    at(links, "t/extra_unix.go", "ns.extra").target,
    "t/extra_unix.go:method:(*NetNS).extra",
  );
});

test("the declaration every build of the file includes, and cgo files", async () => {
  // pebble tool/make_test_find_db.go declares `db` behind its own tag, as
  // another tool file does; mattn/go-sqlite3: a cgo file and a `!cgo` mock.
  const { links } = await project({
    "go.mod": MOD,
    "tool/make_test_find_db.go": lines(
      "//go:build make_test_find_db",
      "",
      "package tool",
      "type db struct{ comparer int }",
      "func (d *db) use() int { return d.comparer }",
    ),
    "tool/make_other.go": lines(
      "//go:build make_other",
      "",
      "package tool",
      "type db struct{ other int }",
    ),
    "s/sqlite3.go": lines(
      "package s",
      'import "C"',
      "type SQLiteConn struct{ db int }",
      "func (c *SQLiteConn) Exec() {}",
    ),
    "s/static_mock.go": lines(
      "//go:build !cgo",
      "",
      "package s",
      "type SQLiteConn struct{}",
    ),
    "s/load_extension.go": lines(
      "//go:build !sqlite_omit_load_extension",
      "",
      "package s",
      'import "C"',
      "func (c *SQLiteConn) load() int { return c.db }",
    ),
    // No `import "C"`: both declarations may build with it, but only the
    // cgo one has Exec, so only there does this file compile.
    "s/vtable_test.go": lines(
      "package s",
      "func use(c *SQLiteConn) { c.Exec() }",
    ),
  });
  assert.equal(
    at(links, "s/vtable_test.go", "c.Exec").target,
    "s/sqlite3.go:method:(*SQLiteConn).Exec",
  );
  assert.equal(
    at(links, "tool/make_test_find_db.go", "d.comparer").target,
    "tool/make_test_find_db.go:field:db.comparer",
  );
  assert.equal(
    at(links, "s/load_extension.go", "c.db").target,
    "s/sqlite3.go:field:SQLiteConn.db",
  );
});

test("build constraints: every legacy +build line holds; a caller's constraint excludes a method; release tags are cumulative", async () => {
  // Review of C-4, round 2.
  const { links } = await project({
    "go.mod": MOD,
    // 1. Two legacy lines are ANDed: value_legacy.go is Windows only.
    "a/value_legacy.go": lines(
      "// +build linux windows",
      "// +build !linux",
      "",
      "package a",
      "type Item struct{ Name string }",
      "func (Item) M() {}",
    ),
    "a/value_other.go": lines(
      "//go:build linux",
      "",
      "package a",
      "type Item struct{ Name string }",
      "func (Item) M() {}",
    ),
    "a/use.go": lines(
      "//go:build linux",
      "",
      "package a",
      "type Items []Item",
      "func use(items Items) { _ = items[0].Name; items[0].M() }",
    ),
    // 2. The `fast` method is never built with this caller: Base.M.
    "b/base.go": lines("package b", "type Base struct{}", "func (Base) M() {}"),
    "b/item_linux.go": lines("package b", "type Item struct{ Base }"),
    "b/item_windows.go": lines("package b", "type Item struct{ Base }"),
    "b/fast_linux.go": lines(
      "//go:build fast",
      "",
      "package b",
      "func (Item) M() {}",
    ),
    "b/caller.go": lines(
      "//go:build (linux || windows) && !fast",
      "",
      "package b",
      "func use(i Item) { i.M() }",
    ),
    // 3. go1.23 implies go1.22: only the go1.22 declaration.
    "c/v122.go": lines(
      "//go:build go1.22",
      "",
      "package c",
      "type Item struct{ Name string }",
    ),
    "c/vold.go": lines(
      "//go:build !go1.22",
      "",
      "package c",
      "type Item struct{ Name string }",
    ),
    "c/use.go": lines(
      "//go:build go1.23",
      "",
      "package c",
      "func use(items []Item) { _ = items[0].Name }",
    ),
  });
  assert.equal(
    at(links, "a/use.go", "items[0].Name").target,
    "a/value_other.go:field:Item.Name",
  );
  assert.equal(
    at(links, "a/use.go", "items[0].M").target,
    "a/value_other.go:method:(Item).M",
  );
  assert.equal(
    at(links, "b/caller.go", "i.M").target,
    "b/base.go:method:(Base).M",
  );
  assert.equal(
    at(links, "c/use.go", "items[0].Name").target,
    "c/v122.go:field:Item.Name",
  );
});

test("a function declared per variant gives each variant's result type", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "v/new_linux.go": lines(
      "package v",
      "func New() *T { return &T{} }",
      "func Other() *L { return nil }",
    ),
    "v/new_windows.go": lines(
      "package v",
      "func New() *T { return &T{} }",
      "func Other() *W { return nil }",
    ),
    "v/t_linux.go": lines(
      "package v",
      "type T struct{}",
      "func (*T) M() {}",
      "type L struct{}",
      "func (*L) M() {}",
    ),
    "v/t_windows.go": lines(
      "package v",
      "type T struct{}",
      "func (*T) M() {}",
      "type W struct{}",
      "func (*W) M() {}",
    ),
    "v/use.go": lines(
      "//go:build linux || windows",
      "",
      "package v",
      "func Use() { New().M(); Other().M() }",
    ),
    "v/any.go": lines("package v", "func Any() { New().M() }"),
    "v/use_linux.go": lines(
      "package v",
      "func UseLinux() { New().M(); Other().M() }",
    ),
  });
  // Built on Linux and Windows, each with one New: each variant's own T.M,
  // a candidate set.
  const both = at(links, "v/use.go", "New().M");
  assert.equal(both.target, null);
  assert.deepEqual(both.candidates, [
    "v/t_linux.go:method:(*T).M",
    "v/t_windows.go:method:(*T).M",
  ]);
  // Built on Linux only: the Linux variant.
  assert.equal(
    at(links, "v/use_linux.go", "New().M").target,
    "v/t_linux.go:method:(*T).M",
  );
  assert.equal(
    at(links, "v/use_linux.go", "Other().M").target,
    "v/t_linux.go:method:(*L).M",
  );
  // Variants returning different named types: never one definite target.
  assert.equal(at(links, "v/use.go", "Other().M").target, null);
  // Built everywhere, but darwin (and others) have no New: unresolved.
  // The receiver's type is not known: the open name-only set of the module's
  // rule for unknown receivers, never one target.
  const any = at(links, "v/any.go", "New().M");
  assert.equal(any.target, null);
  assert.equal(any.data.open.reason, "receiver-type-unknown");
});

test("loaders declared for every port GOARCH cover an unconstrained caller; linux-only ones do not", async () => {
  const el =
    "386 || amd64 || arm || arm64 || loong64 || mips64le || mipsle || ppc64le || riscv64 || wasm";
  const eb = "mips || mips64 || ppc64 || s390x";
  const loader = (constraint, pkg) =>
    lines(
      `//go:build ${constraint}`,
      "",
      `package ${pkg}`,
      'import "example.com/m/ebpf"',
      "func load() (*ebpf.CollectionSpec, error) { return nil, nil }",
    );
  const caller = (pkg) =>
    lines(
      `package ${pkg}`,
      "func use() {",
      "	spec, _ := load()",
      "	_ = spec.Maps",
      "}",
    );
  // A type and a constant declared once per platform file, as system call
  // packages do: neither the files nor their readers may multiply the search.
  const few = "386 amd64 arm arm64 riscv64";
  const platforms = Object.fromEntries(
    Object.entries({
      aix: "ppc ppc64",
      darwin: "amd64 arm64",
      dragonfly: "amd64",
      freebsd: few,
      linux: `${few} loong64 mips mips64 mips64le mipsle ppc ppc64 ppc64le s390x sparc64`,
      netbsd: "386 amd64 arm arm64",
      openbsd: `${few} mips64 ppc64`,
      solaris: "amd64",
      zos: "s390x",
    })
      .flatMap(([os, list]) => list.split(" ").map((arch) => [os, arch]))
      .map(([os, arch]) => [
        `sys/types_${os}_${arch}.go`,
        lines(
          `//go:build ${arch} && ${os}`,
          "",
          "package sys",
          "const Nr = 1",
          "type Stat struct{ Size int }",
          "func (s *Stat) Dev() int { return s.Size + Nr }",
          "func read(s *Stat) int { return s.Dev() }",
        ),
      ]),
  );
  resetGraphWork();
  const { links } = await project({
    "go.mod": MOD,
    ...platforms,
    "ebpf/collection.go": lines(
      "package ebpf",
      "type CollectionSpec struct{ Maps map[string]int }",
    ),
    // docs/examples/variables: the two lists name every port GOARCH.
    "variables/variables_bpfel.go": loader(el, "main"),
    "variables/variables_bpfeb.go": loader(eb, "main"),
    "variables/main.go": caller("main"),
    // cmd/bpf2go/test: also `&& linux`; the darwin build has no loader.
    "test/test_bpfel.go": loader(`(${el}) && linux`, "test"),
    "test/test_bpfeb.go": loader(`(${eb}) && linux`, "test"),
    "test/api_test.go": caller("test"),
  });
  assert.equal(
    at(links, "variables/main.go", "spec.Maps").target,
    "ebpf/collection.go:field:CollectionSpec.Maps",
  );
  assert.equal(at(links, "test/api_test.go", "spec.Maps").target, null);
  const reader = "sys/types_linux_amd64.go";
  assert.equal(at(links, reader, "s.Size").target, `${reader}:field:Stat.Size`);
  const own = at(links, reader, "s.Dev");
  assert.equal(own.target, `${reader}:method:(*Stat).Dev`);
  // 59,855 when written; trying the tags in turn takes many millions.
  const steps = graphWork.counts["go.buildTagSteps"];
  assert.ok(steps > 0 && steps < 100_000, String(steps));
});

test("one definite answer only when the variants cover every build of the caller and agree", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "a/new_linux.go": lines("package a", "func New() *T { return &T{} }"),
    "a/new_windows.go": lines("package a", "func New() *T { return &T{} }"),
    "a/t_linux.go": lines("package a", "type T struct{}", "func (*T) M() {}"),
    "a/t_windows.go": lines("package a", "type T struct{}", "func (*T) M() {}"),
    "a/t_darwin.go": lines("package a", "type T struct{}", "func (*T) M() {}"),
    "a/use.go": lines(
      "//go:build linux || darwin",
      "",
      "package a",
      "func Use() { New().M() }",
    ),
    "b/new_a.go": lines(
      "//go:build linux && !freebsd",
      "",
      "package b",
      "func New() *A { return &A{} }",
    ),
    "b/new_b.go": lines(
      "//go:build linux && freebsd",
      "",
      "package b",
      "func New() *B { return &B{} }",
    ),
    "b/types.go": lines(
      "package b",
      "type A struct{}",
      "func (*A) M() {}",
      "type B struct{}",
      "func (*B) M() {}",
    ),
    "b/use_linux.go": lines("package b", "func Use() { New().M() }"),
  });
  for (const [file, text] of [
    ["a/use.go", "New().M"],
    ["b/use_linux.go", "New().M"],
  ]) {
    const link = at(links, file, text);
    assert.equal(link.target, null, file);
    assert.equal(link.data.open.reason, "receiver-type-unknown", file);
  }
});
