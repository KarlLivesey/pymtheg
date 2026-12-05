// SPDX-License-Identifier: MIT
// Imports follow the go command: each go.mod's module path, requires and
// replaces apply to its own files, go.work joins modules, and a directory's
// package membership must be provable.
import assert from "node:assert/strict";
import { test } from "node:test";
import { call, project } from "./fixtures/graph-go/harness.mjs";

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

test("imports resolve in the importing module's context and respect nested modules", async () => {
  const { links } = await project({
    "go.mod": lines(
      "module example.com/m",
      "require example.com/dep v0.0.0",
      "replace example.com/dep => ./one",
    ),
    "sub/go.mod": "module example.com/sub\n",
    "sub/s.go": "package sub\nfunc S() {}\n",
    "nested/go.mod": "module example.com/nest\n",
    "nested/sub/n.go": "package sub\nfunc N() {}\n",
    "one/go.mod": "module example.com/dep\n",
    "one/d.go": "package dep\nfunc F() {}\n",
    "other/go.mod": lines(
      "module example.com/other",
      "require example.com/dep v0.0.0",
      "replace example.com/dep => ./two",
    ),
    "other/two/go.mod": "module example.com/dep\n",
    "other/two/d.go": "package dep\nfunc F() {}\n",
    "other/o.go":
      'package other\nimport "example.com/dep"\nfunc O() { dep.F() }\n',
    "main.go": lines(
      "package main",
      'import (\n\t"example.com/m/sub"\n\t"example.com/m/nested/sub"\n\t"example.com/dep"\n)',
      "func main() { sub.S(); dep.F() }",
    ),
    "nested/x.go":
      'package nest\nimport "example.com/nest/sub"\nfunc X() { sub.N() }\n',
  });
  const imp = (file, path) =>
    links.find(
      (link) =>
        link.kind === "imports" &&
        link.file === file &&
        link.targetName === path,
    ).target;
  // Negative: those directories belong to other modules.
  assert.equal(imp("main.go", "example.com/m/sub"), null);
  assert.equal(imp("main.go", "example.com/m/nested/sub"), null);
  // Each go.mod's own replace applies to its own files.
  assert.equal(imp("main.go", "example.com/dep"), "one/d.go:package:dep");
  assert.equal(call(links, "main.go", "dep.F").target, "one/d.go:function:F");
  assert.equal(
    call(links, "other/o.go", "dep.F").target,
    "other/two/d.go:function:F",
  );
  // Positive: the nested module imports its own package.
  assert.equal(
    call(links, "nested/x.go", "sub.N").target,
    "nested/sub/n.go:function:N",
  );
});

test("go.work makes used modules main modules and its replaces apply", async () => {
  const { links } = await project({
    "go.work":
      "go 1.22\nuse (\n\t./a\n\t./b\n)\nreplace example.com/w => ./w\n",
    // A replace applies only to a required module (Go: "replaced but not
    // required"; evidence/c-8/go-import-rules.sh).
    "a/go.mod": "module example.com/a\nrequire example.com/w v0.0.0\n",
    "a/a.go":
      'package a\nimport (\n\t"example.com/b"\n\t"example.com/w"\n)\nfunc A() { b.B(); w.W() }\n',
    "b/go.mod": "module example.com/b\n",
    "b/b.go": "package b\nfunc B() {}\n",
    "w/go.mod": "module example.com/w\n",
    "w/w.go": "package w\nfunc W() {}\n",
    "c/go.mod": "module example.com/c\n",
    "c/c.go": 'package c\nimport "example.com/b"\nfunc C() { b.B() }\n',
  });
  assert.equal(call(links, "a/a.go", "b.B").target, "b/b.go:function:B");
  assert.equal(call(links, "a/a.go", "w.W").target, "w/w.go:function:W");
  // Negative: c is not in the workspace; b would come from the module cache.
  assert.equal(call(links, "c/c.go", "b.B").target, null);
});

const LIB = lines("package lib", "func F() {}");
const libProject = (gomod, extra = {}) => ({
  "go.mod": gomod,
  "fallback/go.mod": "module example.com/lib\n",
  "fallback/lib.go": LIB,
  "specific/go.mod": "module example.com/lib\n",
  "specific/lib.go": LIB,
  "p/p.go": lines(
    "package p",
    'import "example.com/lib"',
    "func Use() { lib.F() }",
  ),
  ...extra,
});

test("a version-specific replace of the selected version wins over an unversioned one, in either order", async () => {
  for (const replaces of [
    [
      "replace example.com/lib => ./fallback",
      "replace example.com/lib v1.2.0 => ./specific",
    ],
    [
      "replace example.com/lib v1.2.0 => ./specific",
      "replace example.com/lib => ./fallback",
    ],
  ]) {
    const { links } = await project(
      libProject(
        lines(
          "module example.com/m",
          "go 1.22",
          "require example.com/lib v1.2.0",
          ...replaces,
        ),
      ),
    );
    assert.equal(
      call(links, "p/p.go", "lib.F").target,
      "specific/lib.go:function:F",
      replaces.join("; "),
    );
  }
});

const CLEAN = lines(
  "package p",
  "type i interface{ M(); h() }",
  "type a struct{}",
  "func (a) M() {}",
  "func (a) h() {}",
  "type b struct{ a }",
  "func Direct(v b) { v.M() }",
  "func Dispatch(v i) { v.M() }",
);
/** Direct's and Dispatch's `v.M`, in source order. */
const calls = (links, dir) =>
  links.filter((link) => link.file === `${dir}/clean.go` && link.at === "v.M");

test("a readable but conflicting package clause proves no membership", async () => {
  const CASES = [
    ["package pp", { "broken.go": lines("package pp", "func (b) M() {}") }],
    [
      "untagged package main",
      { "broken.go": lines("package main", "func (b) M() {}") },
    ],
    [
      "p_test in a non-test file",
      { "broken.go": lines("package p_test", "func (b) M() {}") },
    ],
    [
      "two clauses",
      { "broken.go": lines("package p", "package q", "func (b) M() {}") },
    ],
    [
      "same constraint, different names",
      {
        "x_linux.go": lines("package p", "func X() {}"),
        "y_linux.go": lines("package q", "func (b) M() {}"),
      },
    ],
  ];
  const files = { "go.mod": MOD };
  for (const [index, [, extra]] of CASES.entries()) {
    files[`c${index}/clean.go`] = CLEAN;
    for (const [name, text] of Object.entries(extra))
      files[`c${index}/${name}`] = text;
  }
  const { links } = await project(files);
  for (const [index, [label]] of CASES.entries()) {
    const [direct, dispatch] = calls(links, `c${index}`);
    // An unseen depth-0 M on b could shadow the promoted (a).M.
    assert.equal(direct.target, null, label);
    // Never another target than the interface's own method.
    assert.ok(
      [null, `c${index}/clean.go:method:i.M`].includes(dispatch.target),
      label,
    );
  }
});

test("a go:build ignore generator beside a library changes nothing", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "gen/clean.go": CLEAN,
    "gen/gen.go": lines(
      "//go:build ignore",
      "",
      "package main",
      "func main() {}",
    ),
  });
  const [direct, dispatch] = calls(links, "gen");
  assert.equal(direct.target, "gen/clean.go:method:(a).M");
  assert.equal(dispatch.target, "gen/clean.go:method:i.M");
});

test("gopls: a nested module joined by `replace … => ..` resolves the parent module's packages", async () => {
  const { links } = await project({
    "go.mod": "module golang.org/x/tools\n\ngo 1.22\n",
    "go/ast/edge/edge.go": lines(
      "package edge",
      "type Kind int",
      "const CallExpr_Args Kind = 1",
      'func (k Kind) String() string { return "" }',
    ),
    "gopls/go.mod": lines(
      "module golang.org/x/tools/gopls",
      "",
      "go 1.22",
      "",
      "require golang.org/x/tools v0.52.0",
      "",
      "replace golang.org/x/tools => ..",
    ),
    "gopls/internal/util/typesutil/typesutil.go": lines(
      "package typesutil",
      'import "golang.org/x/tools/go/ast/edge"',
      "func f(k edge.Kind) string {",
      "\tswitch k {",
      "\tcase edge.CallExpr_Args:",
      "\t\treturn k.String()",
      "\t}",
      '\treturn ""',
      "}",
    ),
  });
  const file = "gopls/internal/util/typesutil/typesutil.go";
  assert.equal(
    links.find(
      (link) =>
        link.file === file &&
        link.kind === "imports" &&
        link.targetName === "golang.org/x/tools/go/ast/edge",
    ).target,
    "go/ast/edge/edge.go:package:edge",
  );
  assert.equal(
    at(links, file, "edge.CallExpr_Args").target,
    "go/ast/edge/edge.go:const:CallExpr_Args",
  );
  assert.equal(
    at(links, file, "k.String").target,
    "go/ast/edge/edge.go:method:(Kind).String",
  );
});

test("bubbletea: `replace … => ../` from a nested module names the checkout root", async () => {
  const { links } = await project({
    "go.mod": lines("module charm.land/bubbletea/v2", "", "go 1.22"),
    "tea.go": lines(
      "package tea",
      "type Model interface{ Init() }",
      "func NewProgram() {}",
    ),
    "examples/go.mod": lines(
      "module examples",
      "",
      "go 1.22",
      "",
      "replace charm.land/bubbletea/v2 => ../",
      "",
      "require charm.land/bubbletea/v2 v2.0.2",
    ),
    "examples/simple/main.go": lines(
      "package main",
      'import tea "charm.land/bubbletea/v2"',
      "var _ tea.Model",
      "func main() { tea.NewProgram() }",
    ),
  });
  assert.equal(
    at(links, "examples/simple/main.go", "tea.NewProgram").target,
    "tea.go:function:NewProgram",
  );
});

test("a replace to a directory outside the checkout, or to a module path, stays outside", async () => {
  const { links } = await project({
    "go.mod": lines(
      "module example.com/m",
      "",
      "go 1.22",
      "",
      "replace example.com/up => ../..",
      "replace example.com/other => example.com/fork v1.0.0",
    ),
    "a.go": lines(
      "package m",
      'import "example.com/up/x"',
      'import "example.com/other/y"',
      "func F() { x.G(); y.H() }",
    ),
  });
  assert.equal(at(links, "a.go", "x.G").target, null);
  assert.equal(at(links, "a.go", "y.H").target, null);
});

test("cli/cli: a module under a dot directory imports its own internal packages", async () => {
  const root = ".github/skills/cli-exercise/tool";
  const { links } = await project({
    "go.mod": "module github.com/cli/cli/v2\n\ngo 1.22\n",
    [`${root}/go.mod`]:
      "module github.com/cli/cli/v2/cli-exercise\n\ngo 1.22\n",
    [`${root}/internal/cliutil/cliutil.go`]: lines(
      "package cliutil",
      "type Runner struct{ Dir string }",
      "func New(dir string) *Runner { return &Runner{Dir: dir} }",
      "func (r *Runner) Run() error { return nil }",
    ),
    [`${root}/internal/evidence/render.go`]: lines(
      "package evidence",
      'import "github.com/cli/cli/v2/cli-exercise/internal/cliutil"',
      "func Render() error {",
      '\tr := cliutil.New(".")',
      "\t_ = r.Dir",
      "\treturn r.Run()",
      "}",
    ),
  });
  const file = `${root}/internal/evidence/render.go`;
  const lib = `${root}/internal/cliutil/cliutil.go`;
  assert.equal(at(links, file, "cliutil.New").target, `${lib}:function:New`);
  assert.equal(at(links, file, "r.Dir").target, `${lib}:field:Runner.Dir`);
  assert.equal(at(links, file, "r.Run").target, `${lib}:method:(*Runner).Run`);
});

test("imports follow the go command: required modules only, a go.mod at the replacement, one provider, a buildable file", async () => {
  const pkg = (name, n) =>
    lines(`package ${name}`, `func F() int { return ${n} }`);
  const use = (path) =>
    lines("package main", `import p "${path}"`, "func main() { _ = p.F() }");
  const target = async (files, path) => {
    const { links } = await project({ ...files, "cmd/main.go": use(path) });
    const imp = links.find(
      (link) => link.kind === "imports" && link.file === "cmd/main.go",
    );
    return {
      imp: imp.target,
      reason: imp.data?.open?.reason ?? null,
      call: at(links, "cmd/main.go", "p.F").target,
    };
  };
  const app = (...directives) =>
    lines("module example.com/app", "", "go 1.22", ...directives);
  // Replaced but not required: Go does not use the replacement.
  assert.deepEqual(
    await target(
      {
        "go.mod": app("replace example.com/dep => ./dep"),
        "dep/go.mod": lines("module example.com/dep", "", "go 1.22"),
        "dep/d.go": pkg("dep", 1),
      },
      "example.com/dep",
    ),
    { imp: null, reason: null, call: null },
  );
  // The main module provides testdata/p; the unrequired replace does nothing.
  const testdata = {
    "testdata/p/p.go": pkg("p", 1),
    "testdata/dep/go.mod": lines(
      "module example.com/app/testdata/p",
      "",
      "go 1.22",
    ),
    "testdata/dep/p.go": pkg("p", 2),
  };
  assert.deepEqual(
    await target(
      {
        "go.mod": app("replace example.com/app/testdata/p => ./testdata/dep"),
        ...testdata,
      },
      "example.com/app/testdata/p",
    ),
    {
      imp: "testdata/p/p.go:package:p",
      reason: null,
      call: "testdata/p/p.go:function:F",
    },
  );
  // Required as well: two modules provide it, an ambiguous import.
  assert.deepEqual(
    await target(
      {
        "go.mod": app(
          "require example.com/app/testdata/p v0.0.0",
          "replace example.com/app/testdata/p => ./testdata/dep",
        ),
        ...testdata,
      },
      "example.com/app/testdata/p",
    ),
    { imp: null, reason: "import-destination-uncertain", call: null },
  );
  // `=> ..` without a go.mod in the parent: Go fails reading it.
  const parent = {
    "lib/l.go": pkg("lib", 1),
    "inner/go.mod": lines(
      "module example.com/app",
      "",
      "go 1.22",
      "require example.com/parent v0.0.0",
      "replace example.com/parent => ..",
    ),
  };
  const inner = async (files) => {
    const { links } = await project({
      ...files,
      "inner/cmd/main.go": use("example.com/parent/lib"),
    });
    return at(links, "inner/cmd/main.go", "p.F").target;
  };
  assert.equal(await inner(parent), null);
  assert.equal(
    await inner({
      ...parent,
      "go.mod": lines("module example.com/parent", "", "go 1.22"),
    }),
    "lib/l.go:function:F",
  );
  // A package whose only file is `//go:build ignore`: no package.
  assert.deepEqual(
    await target(
      {
        "go.mod": app(),
        "p/p.go": lines("//go:build ignore", "", pkg("p", 1)),
      },
      "example.com/app/p",
    ),
    { imp: null, reason: null, call: null },
  );
});

test("vendor mode: imports outside the main module are vendor/<path> when vendor/modules.txt lists them", async () => {
  const files = (go) => ({
    "go.mod": lines(
      "module example.com/app",
      "",
      `go ${go}`,
      "require example.com/dep v1.0.0",
    ),
    "vendor/modules.txt": lines(
      "# example.com/dep v1.0.0",
      "## explicit; go 1.20",
      "example.com/dep",
      "example.com/dep/inner",
    ),
    "vendor/example.com/dep/d.go": lines(
      "package dep",
      'import "example.com/dep/inner"',
      "func F() { inner.G() }",
    ),
    "vendor/example.com/dep/inner/i.go": lines("package inner", "func G() {}"),
    "vendor/example.com/dep/unlisted/u.go": lines(
      "package unlisted",
      "func U() {}",
    ),
    "main.go": lines(
      "package main",
      'import (\n\t"example.com/dep"\n\t"example.com/dep/unlisted"\n)',
      "func main() { dep.F(); unlisted.U() }",
    ),
  });
  const { links } = await project(files("1.22"));
  assert.equal(
    call(links, "main.go", "dep.F").target,
    "vendor/example.com/dep/d.go:function:F",
  );
  assert.equal(
    call(links, "vendor/example.com/dep/d.go", "inner.G").target,
    "vendor/example.com/dep/inner/i.go:function:G",
  );
  // Not in vendor/modules.txt: Go fails the import.
  assert.equal(call(links, "main.go", "unlisted.U").target, null);
  // Before go 1.14 vendor mode is not the default.
  const old = await project(files("1.13"));
  assert.equal(call(old.links, "main.go", "dep.F").target, null);
});
