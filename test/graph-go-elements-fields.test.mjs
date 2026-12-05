// SPDX-License-Identifier: MIT
// C-4: member links through slice, map, channel and range element types, and
// fields of anonymous, nested and function-local structs. Fixtures follow real
// corpus shapes (cobra args_test.go table tests, pebble's nested anonymous
// `Local` settings, chi's named map-of-slices router, macho's embedded
// external interface).
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  checkCodeLinks,
  createCodeLink,
  createRequirement,
} from "../dist/architecture/code-links.js";
import { project } from "./fixtures/graph-go/harness.mjs";
import * as graphStore from "../dist/graph/store.js";

const MOD = "module example.com/m\n\ngo 1.22\n";
const lines = (...items) => [...items, ""].join("\n");
const at = (links, file, text) => {
  const found = links.filter(
    (link) =>
      link.file === file &&
      (link.kind === "calls" || link.kind === "references") &&
      link.at === text,
  );
  assert.equal(found.length, 1, `${file} ${text}: ${JSON.stringify(found)}`);
  return found[0];
};

test("fields of a ranged map of anonymous structs, also inside a closure", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "args_test.go": lines(
      "package cobra",
      'import "testing"',
      "func run(args ...string) error { return nil }",
      "func TestMatchAll(t *testing.T) {",
      "\ttestCases := map[string]struct {",
      "\t\targs []string",
      "\t\tfail bool",
      "\t}{",
      '\t\t"happy path": {[]string{"aa"}, false},',
      "\t}",
      "\tfor name, tc := range testCases {",
      "\t\tt.Run(name, func(t *testing.T) {",
      "\t\t\terr := run(tc.args...)",
      "\t\t\tif err != nil && !tc.fail {",
      "\t\t\t\tt.Errorf(name)",
      "\t\t\t}",
      "\t\t})",
      "\t}",
      "\tfor i := range []struct{ want int }{} { _ = i }",
      "}",
    ),
  });
  assert.equal(
    at(links, "args_test.go", "tc.args").target,
    "args_test.go:field:args_test.go:TestMatchAll.anon#1.args",
  );
  assert.equal(
    at(links, "args_test.go", "tc.fail").target,
    "args_test.go:field:args_test.go:TestMatchAll.anon#1.fail",
  );
});

test("slice, array, map value and key, channel receive and range variables of anonymous structs", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "q/q.go": lines(
      "package q",
      "type Kid struct{ Age int }",
      "func (Kid) Run() {}",
      "func Use(c chan struct{ C Kid }) {",
      '\ttests := []struct{ name string; kid Kid }{{name: "a"}}',
      "\tfor _, tc := range tests {",
      "\t\ttc.kid.Run()",
      "\t}",
      "\t_ = tests[0].name",
      "\tvar arr [2]struct{ A int }",
      "\t_ = arr[1].A",
      "\tm := map[struct{ K int }]struct{ V Kid }{}",
      "\tfor k, v := range m { _ = k.K; v.V.Run() }",
      "\t(<-c).C.Run()",
      "\tfor x := range c { _ = x.C }",
      "\tvar w struct{ X int }",
      "\t_ = w.X",
      "}",
    ),
  });
  const target = (text) => at(links, "q/q.go", text).target;
  assert.equal(target("tc.kid"), "q/q.go:field:q.go:Use.anon#2.kid");
  assert.equal(target("tc.kid.Run"), "q/q.go:method:(Kid).Run");
  assert.equal(target("tests[0].name"), "q/q.go:field:q.go:Use.anon#2.name");
  assert.equal(target("arr[1].A"), "q/q.go:field:q.go:Use.anon#3.A");
  assert.equal(target("k.K"), "q/q.go:field:q.go:Use.anon#4.K");
  assert.equal(target("v.V"), "q/q.go:field:q.go:Use.anon#5.V");
  assert.equal(target("v.V.Run"), "q/q.go:method:(Kid).Run");
  assert.equal(target("(<-c).C"), "q/q.go:field:q.go:Use.anon#1.C");
  assert.equal(target("(<-c).C.Run"), "q/q.go:method:(Kid).Run");
  assert.equal(target("x.C"), "q/q.go:field:q.go:Use.anon#1.C");
  assert.equal(target("w.X"), "q/q.go:field:q.go:Use.anon#6.X");
});

test("a nested anonymous struct field of a named struct, from another file and package", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "settings/settings.go": lines(
      "package settings",
      'import "io/fs"',
      "type Settings struct {",
      "\tLocal struct {",
      "\t\tFS        fs.FS",
      "\t\tFSDirName string",
      "\t}",
      "}",
    ),
    "provider/vfs.go": lines(
      "package provider",
      'import "example.com/m/settings"',
      "type provider struct{ st settings.Settings }",
      "func makePath(fs any, dir string) string { return dir }",
      "func (p *provider) path() string {",
      "\treturn makePath(p.st.Local.FS, p.st.Local.FSDirName)",
      "}",
    ),
    "provider/db.go": lines(
      "package provider",
      "type DB struct {",
      "\tmu struct {",
      "\t\tmem struct{ queue []int }",
      "\t\tlog struct{ manager *provider }",
      "\t}",
      "}",
      "func (d *DB) flush() int {",
      "\td.mu.log.manager.path()",
      "\treturn len(d.mu.mem.queue)",
      "}",
    ),
  });
  const target = (file, text) => at(links, file, text).target;
  for (const link of links.filter((item) => item.at === "p.st.Local"))
    assert.equal(link.target, "settings/settings.go:field:Settings.Local");
  assert.equal(
    target("provider/vfs.go", "p.st.Local.FS"),
    "settings/settings.go:field:settings.go:Settings.Local.anon#1.FS",
  );
  assert.equal(
    target("provider/vfs.go", "p.st.Local.FSDirName"),
    "settings/settings.go:field:settings.go:Settings.Local.anon#1.FSDirName",
  );
  assert.equal(
    target("provider/db.go", "d.mu.mem.queue"),
    "provider/db.go:field:db.go:DB.mu.anon#1.mem.anon#1.queue",
  );
  assert.equal(
    target("provider/db.go", "d.mu.log.manager.path"),
    "provider/vfs.go:method:(*provider).path",
  );
});

test("range over a named map-of-slices type, and an index of it", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "middleware/route_headers.go": lines(
      "package middleware",
      "type HeaderRouter map[string][]HeaderRoute",
      "type Routes HeaderRouter",
      "type HeaderRoute struct{ Middleware func() }",
      "func (r HeaderRoute) IsMatch(value string) bool { return true }",
      "func (hr HeaderRouter) Handler() {",
      "\tfor header, matchers := range hr {",
      "\t\tfor _, matcher := range matchers {",
      "\t\t\tif matcher.IsMatch(header) {",
      "\t\t\t\tmatcher.Middleware()",
      "\t\t\t}",
      "\t\t}",
      "\t}",
      '\tif hr["*"][0].Middleware == nil {',
      "\t}",
      "}",
      'func (r Routes) First() bool { return r["a"][0].IsMatch("") }',
    ),
  });
  const target = (text) => at(links, "middleware/route_headers.go", text);
  assert.equal(
    target("matcher.IsMatch").target,
    "middleware/route_headers.go:method:(HeaderRoute).IsMatch",
  );
  assert.equal(
    target('hr["*"][0].Middleware').target,
    "middleware/route_headers.go:field:HeaderRoute.Middleware",
  );
  assert.equal(
    target('r["a"][0].IsMatch').target,
    "middleware/route_headers.go:method:(HeaderRoute).IsMatch",
  );
});

test("promotion through an anonymous struct's embedded types: shallowest depth wins", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "q/q.go": lines(
      "package q",
      "type A struct{ N int; Deep int }",
      "func (A) M() {}",
      "type B struct{ A }",
      "func Use() {",
      "\tz := struct {",
      "\t\tB",
      "\t\tN string",
      "\t}{}",
      "\t_ = z.N",
      "\t_ = z.Deep",
      "\tz.M()",
      "}",
    ),
  });
  const target = (text) => at(links, "q/q.go", text).target;
  assert.equal(target("z.N"), "q/q.go:field:q.go:Use.struct#1.N");
  assert.equal(target("z.Deep"), "q/q.go:field:A.Deep");
  assert.equal(target("z.M"), "q/q.go:method:(A).M");
});

test("values of a function-local struct type resolve to its fields", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "q/q.go": lines(
      "package q",
      "type Kid struct{}",
      "func (Kid) Run() {}",
      "func Use() {",
      "\ttype row struct{ Y int; K Kid }",
      "\tvar l row",
      "\t_ = l.Y",
      "\tl.K.Run()",
      "\trows := []row{{Y: 1}}",
      "\tfor _, r := range rows { _ = r.Y }",
      "}",
      "func Other() {",
      "\ttype row struct{ Y int }",
      "\t_ = row{}.Y",
      "}",
    ),
  });
  const all = links.filter(
    (link) => link.file === "q/q.go" && link.at === "r.Y",
  );
  assert.equal(all.length, 1);
  const target = (text) => at(links, "q/q.go", text).target;
  assert.equal(target("l.Y"), "q/q.go:field:q.go:Use.row.Y");
  assert.equal(target("l.K.Run"), "q/q.go:method:(Kid).Run");
  assert.equal(target("r.Y"), "q/q.go:field:q.go:Use.row.Y");
  assert.equal(target("row{}.Y"), "q/q.go:field:q.go:Other.row.Y");
});

test("never definite: equal-depth promotion, external element and embedded types, generics, interfaces", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "q/q.go": lines(
      "package q",
      "import (",
      '\t"bytes"',
      '\t"io"',
      ")",
      "type A struct{ N int }",
      "type B struct{ N int }",
      "type SegmentHeader struct{ Maxprot uint32 }",
      "type Segment struct {",
      "\tSegmentHeader",
      "\tio.ReaderAt",
      "\tsr int",
      "}",
      "type I interface{ M() }",
      "type T struct{}",
      "func (T) M() {}",
      "type L[E any] []E",
      "func G[E any](xs []E, l L[T]) {",
      "\txs[0].M()",
      "\tl[0].M()",
      "}",
      "func Use(bs []bytes.Buffer, is []I, s *Segment) {",
      "\tamb := struct{ A; B }{}",
      "\t_ = amb.N",
      "\t_ = bs[0].Len()",
      "\tr := struct {",
      "\t\tio.Reader",
      "\t\tX int",
      "\t}{}",
      "\t_ = r.X",
      "\t_, _ = r.Read(nil)",
      "\tis[0].M()",
      "\t_ = s.Maxprot",
      "\t_ = s.sr",
      "}",
    ),
  });
  const get = (text) => at(links, "q/q.go", text);
  // Two N fields at depth 1: illegal to select in Go; both stay candidates.
  const amb = get("amb.N");
  assert.equal(amb.target, null);
  assert.deepEqual(amb.candidates, ["q/q.go:field:A.N", "q/q.go:field:B.N"]);
  // Members of types outside the checkout: no target, no candidates.
  for (const text of ["bs[0].Len", "r.Read", "xs[0].M", "l[0].M"]) {
    const found = get(text);
    assert.equal(found.target, null, text);
    assert.deepEqual(found.candidates, [], text);
  }
  // An external embedded type at the same depth could supply an exported name.
  assert.equal(get("s.Maxprot").target, null);
  assert.equal(get("s.sr").target, "q/q.go:field:Segment.sr");
  assert.equal(get("r.X").target, "q/q.go:field:q.go:Use.struct#2.X");
  // Interface elements stay dispatch candidate sets.
  const dispatch = get("is[0].M");
  assert.equal(dispatch.target, null);
  assert.deepEqual(dispatch.candidates, [
    "q/q.go:method:(T).M",
    "q/q.go:method:I.M",
  ]);
});

test("a field-less struct{} is not a symbol", async () => {
  const { symbols } = await project({
    "go.mod": MOD,
    "q/q.go": lines(
      "package q",
      "var set = map[string]struct{}{}",
      "func Use(done chan struct{}) { done <- struct{}{}; _ = set }",
    ),
  });
  assert.deepEqual(
    symbols
      .filter((item) => item.kind === "struct")
      .map((item) => item.identity),
    [],
  );
});

test("a requirement link to an anonymous struct's field keeps its anchor; renaming the owner is missing", async () => {
  // Review of C-4: a file-wide counter gave an inserted `Unrelated` the
  // linked struct's old identity, and `link check` said ok on the wrong
  // declaration. The identity is anchored to the owning declaration.
  let tick = 0;
  const writer = {
    origin: { machine: "machine-1", actor: "actor-1", author: "Link Tester" },
    now: () => new Date(Date.UTC(2026, 10, 15, 12, 0, tick++)).toISOString(),
  };
  const root = await mkdtemp(join(tmpdir(), "pym-go-anon-link-"));
  const first = "var First = struct {\n\tValue int\n}{}\n";
  const unrelated = "var Unrelated = struct {\n\tValue int\n}{}\n\n";
  try {
    await writeFile(join(root, "go.mod"), MOD);
    await mkdir(join(root, "p"));
    await writeFile(join(root, "p/id.go"), `package p\n\n${first}`);
    await promisify(execFile)(process.execPath, [
      join(import.meta.dirname, "..", "dist", "cli", "main.js"),
      "init",
      root,
      "--format",
      "json",
    ]);
    await createRequirement({ root, id: "R1", title: "First" });
    const made = await createCodeLink({
      root,
      writer,
      record: "R1",
      selector: "p/id.go:4",
    });
    assert.equal(made.status, "created", made.message);
    assert.equal(made.link.symbol.identity, "id.go:First.anon#1.Value");
    await writeFile(join(root, "p/id.go"), `package p\n\n${unrelated}${first}`);
    const kept = (await checkCodeLinks({ root, writer })).links[0];
    assert.equal(kept.state, "ok");
    assert.equal(kept.current.identity, "id.go:First.anon#1.Value");
    await writeFile(
      join(root, "p/id.go"),
      `package p\n\n${unrelated}${first.replace("First", "Second")}`,
    );
    const check = await checkCodeLinks({ root, writer });
    assert.equal(check.links[0].state, "missing");
    assert.equal(check.passed, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("search and file listings put generated anonymous-struct symbols after named declarations", async () => {
  // bbolt: `graph search name` filled its first page with table-test
  // `name` fields and pushed `(*worker).name` down.
  const { LanguageRegistry, indexProject, openSqliteGraphStore } = await import(
    "../dist/graph/index.js"
  );
  const go = (await import("../dist/graph/languages/go/index.js")).default;
  const scratch = await mkdtemp(join(tmpdir(), "pym-go-anon-search-"));
  const root = join(scratch, "project");
  const store = openSqliteGraphStore(join(scratch, "graph.sqlite"), "go-test");
  try {
    await mkdir(join(root, "p"), { recursive: true });
    await writeFile(join(root, "go.mod"), MOD);
    const table = (test) =>
      `func ${test}() {\n\tfor _, tt := range []struct{ name string }{} { _ = tt.name }\n}`;
    await writeFile(
      join(root, "p/a_test.go"),
      lines("package p", table("TestA"), table("TestB"), table("TestC")),
    );
    await writeFile(
      join(root, "p/worker.go"),
      lines(
        "package p",
        "type worker struct{}",
        'func (w *worker) name() string { return "" }',
      ),
    );
    await indexProject(
      root,
      new LanguageRegistry([go]),
      graphStore.graphStorage(store),
    );
    const first = graphStore.searchSymbols(store, "name", 2);
    assert.equal(first[0].identity, "(*worker).name");
    const all = graphStore.searchSymbols(store, "name", 10);
    assert.equal(all.length, 4);
    assert.deepEqual(
      all.slice(1).map((item) => [item.kind, !!item.data?.anonymous]),
      [
        ["field", true],
        ["field", true],
        ["field", true],
      ],
    );
    const listed = graphStore.symbolsForFile(store, "p/a_test.go", 3);
    assert.deepEqual(listed.map((item) => item.kind).sort(), [
      "file",
      "function",
      "function",
    ]);
  } finally {
    graphStore.close(store);
    await rm(scratch, { recursive: true, force: true });
  }
});

test("generic named containers: over a non-generic container they resolve, a generic literal does not", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "q/q.go": lines(
      "package q",
      "type Row struct{ N int }",
      "type Rows []Row",
      "type Gen[T any] Rows",
      "type L[E any] []E",
      "func Use(g Gen[string], l L[Row]) {",
      "\t_ = g[0].N",
      "\t_ = l[0].N",
      "}",
    ),
  });
  assert.equal(at(links, "q/q.go", "g[0].N").target, "q/q.go:field:Row.N");
  assert.equal(at(links, "q/q.go", "l[0].N").target, null);
  assert.deepEqual(at(links, "q/q.go", "l[0].N").candidates, []);
});

test("an embedding anonymous struct inside field-only ones keeps its 0.1.0 identity", async () => {
  // cli/cli api/queries_repo.go: `LastCommit.struct#1` (0.1.0) sits inside
  // field-only anonymous structs that were not symbols then.
  const { symbols } = await project({
    "go.mod": MOD,
    "api/queries_repo.go": lines(
      "package api",
      "type Commit struct{ OID string }",
      "func LastCommit() {",
      "\tvar responseData struct {",
      "\t\tRepository struct {",
      "\t\t\tTarget struct{ Commit }",
      "\t\t}",
      "\t}",
      "\t_ = responseData.Repository.Target.OID",
      "}",
    ),
  });
  const identities = symbols
    .filter(
      (item) => item.kind === "struct" && item.file === "api/queries_repo.go",
    )
    .map((item) => item.identity)
    .sort();
  assert.deepEqual(
    identities,
    [
      "queries_repo.go:LastCommit.anon#1",
      "queries_repo.go:LastCommit.anon#1.Repository.anon#1",
      "queries_repo.go:LastCommit.struct#1",
      "Commit",
    ].sort(),
  );
});
