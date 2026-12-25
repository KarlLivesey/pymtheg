// SPDX-License-Identifier: MIT
// C-14: Go links to standard-library, builtin and dependency symbols. Fixtures
// follow corpus shapes named in the coverage plan: restic's
// `ole.IsEqualGUID(id, test.id)` through `github.com/go-ole/go-ole`,
// golang/tools' `gob.NewDecoder(r).Decode(v)`, samber/lo's `is.NoError(err)`
// on `is := assert.New(t)`, esbuild's `t.Run(fmt.Sprintf(...), ...)`.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  truncate,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { deserialize } from "node:v8";
import { dependencyReadsFolder } from "../dist/graph/languages/go/dependency-cache.js";
import { pruneHooks } from "../dist/graph/cache-prune.js";
import { executeGraph } from "../dist/graph/commands.js";
import { graphWork, resetGraphWork } from "../dist/graph/work.js";
import { project } from "./fixtures/graph-go/harness.mjs";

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
/** The link's one library target, or null; checkout targets are named. */
const outcome = (link) =>
  link.libraries
    ? link.resolution === "library"
      ? link.libraries[0]
      : { set: [...link.libraries].sort((a, b) => (a.unit < b.unit ? -1 : 1)) }
    : link.target
      ? { checkout: link.target }
      : link.candidates.length
        ? { candidates: link.candidates }
        : {
            unresolved:
              link.data?.reason ??
              link.data?.uncertainty ??
              link.data?.open?.reason ??
              null,
          };

const MOD = lines(
  "module example.com/m",
  "",
  "go 1.22",
  "",
  "require (",
  "\tgithub.com/stretchr/testify v1.9.0",
  "\tgithub.com/go-ole/go-ole v1.3.0",
  "\tgithub.com/minio/minio-go/v7 v7.0.70",
  "\tgithub.com/replaced/mod v1.0.0",
  "\texample.com/local v0.0.0",
  ")",
  "",
  "replace github.com/replaced/mod => github.com/fork/mod v1.0.1",
  "replace example.com/local => ./local",
);

test("builtins no declaration shadows are library targets; shadowed ones are not", async () => {
  const { links } = await project({
    "go.mod": "module example.com/m\n\ngo 1.22\n",
    "a/a.go": lines(
      "package a",
      "func use(xs []int) int {",
      "\tys := append(xs, 1)",
      "\tm := make(map[string]int)",
      "\tp := new(int)",
      '\tdelete(m, "k")',
      "\t_ = p",
      "\treturn len(ys) + cap(ys)",
      "}",
      "func shadowed() int {",
      "\tlen := func(int) int { return 0 }",
      "\treturn len(1)",
      "}",
    ),
    // A package-level `min` in the package: every `min` there is it.
    "b/b.go": lines(
      "package b",
      "func min(a, b int) int { return a }",
      "func use() int { return min(1, 2) + max(1, 2) }",
    ),
    // A declaration in a test file of the package: the non-test build sees
    // the builtin, the test build the declaration, so neither is proven.
    "c/c.go": lines("package c", "func use() int { return max(1, 2) }"),
    "c/c_test.go": lines("package c", "func max(a, b int) int { return a }"),
    // A declaration in one build variant: the Linux build calls it, so the
    // name is not the builtin in every build of the caller.
    "v/min_linux.go": lines("package v", "func min(a, b int) int { return a }"),
    "v/use.go": lines("package v", "func use() int { return min(1, 2) }"),
  });
  assert.equal(at(links, "v/use.go", "min").libraries, undefined);
  const builtin = (symbol) => ({
    ecosystem: "go-std",
    unit: "builtin",
    symbol,
    evidence: "declared-builtin",
  });
  for (const name of ["append", "make", "new", "delete", "cap"])
    assert.deepEqual(outcome(at(links, "a/a.go", name)), builtin(name), name);
  // The first `len` is the builtin; the second calls the local function value.
  const lens = links.filter(
    (link) =>
      link.file === "a/a.go" &&
      /^(local-)?calls$/.test(link.kind) &&
      link.at === "len",
  );
  assert.equal(lens.length, 2);
  assert.deepEqual(outcome(lens[0]), builtin("len"));
  assert.equal(lens[1].libraries, undefined);
  assert.deepEqual(outcome(at(links, "b/b.go", "min")), {
    checkout: "b/b.go:function:min",
  });
  assert.deepEqual(outcome(at(links, "b/b.go", "max")), builtin("max"));
  assert.deepEqual(outcome(at(links, "c/c.go", "max")), {
    unresolved: "several-possible-targets",
  });
});

test("package-qualified selectors name the import's unit and the selected symbol", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "local/go.mod": "module example.com/local\n\ngo 1.22\n",
    "local/l.go": lines("package local", "func Do() {}"),
    "local/sub/s.go": lines("package sub", "func Run() {}"),
    "local/nested/go.mod": "module example.com/local/nested\n\ngo 1.22\n",
    "sample/go.mod": lines(
      "module example.com/sample",
      "go 1.22",
      "require example.com/local v1.2.3",
    ),
    "sample/main.go": lines(
      "package main",
      'import dep "example.com/local"',
      'import sub "example.com/local/sub"',
      'import other "example.com/local/nested/pkg"',
      "func main() { dep.Do(); sub.Run(); other.Run() }",
    ),
    "x/x.go": lines(
      "package x",
      "import (",
      '\t"fmt"',
      '\tstr "strings"',
      '\t"strconv"',
      '\t"sync"',
      '\t"time"',
      '\t"math/rand/v2"',
      '\t_ "embed"',
      '\t"github.com/stretchr/testify/require"',
      '\t"example.com/local"',
      ")",
      "type guarded struct {",
      "\tsync.Mutex",
      "\tttl time.Duration",
      "}",
      "func use(t require.TestingT) string {",
      '\trequire.NoError(t, fmt.Errorf("%d", rand.IntN(3)))',
      "\tlocal.Do()",
      "\t_ = strconv.quote",
      '\treturn str.ToUpper(strconv.Quote("x"))',
      "}",
    ),
    "y/ole.go": lines(
      "package y",
      'import "github.com/go-ole/go-ole"',
      "func use(id, other *ole.GUID) bool { return ole.IsEqualGUID(id, other) }",
    ),
    "y/sub.go": lines(
      "package y",
      'import "github.com/replaced/mod/sub"',
      "func run() { sub.Run() }",
    ),
    "y/two.go": lines(
      "package y",
      "import (",
      '\t"github.com/go-ole/go-ole"',
      '\t"github.com/minio/minio-go/v7"',
      ")",
      "func two() { _ = minio.New; _ = ole.IsEqualGUID }",
    ),
  });
  const file = "x/x.go";
  const std = (unit, symbol) => ({
    ecosystem: "go-std",
    unit,
    symbol,
    evidence: "import-binding",
  });
  assert.deepEqual(
    outcome(at(links, file, "fmt.Errorf")),
    std("fmt", "Errorf"),
  );
  assert.deepEqual(
    outcome(at(links, file, "str.ToUpper")),
    std("strings", "ToUpper"),
  );
  assert.deepEqual(
    outcome(at(links, file, "strconv.Quote")),
    std("strconv", "Quote"),
  );
  assert.deepEqual(
    outcome(at(links, file, "rand.IntN")),
    std("math/rand/v2", "IntN"),
  );
  assert.deepEqual(
    outcome(at(links, file, "sync.Mutex", "embeds")),
    std("sync", "Mutex"),
  );
  assert.deepEqual(
    outcome(at(links, file, "time.Duration")),
    std("time", "Duration"),
  );
  // A dependency's version is the one go.mod requires, with its source.
  assert.deepEqual(outcome(at(links, file, "require.NoError")), {
    ecosystem: "go",
    unit: "github.com/stretchr/testify/require",
    symbol: "NoError",
    version: "v1.9.0",
    versionSource: "go.mod",
    evidence: "import-binding",
  });
  // A dependency's package name is stated only by its own package clause:
  // the file's one import whose name is unproven binds the qualifier.
  assert.deepEqual(outcome(at(links, "y/ole.go", "ole.IsEqualGUID")), {
    ecosystem: "go",
    unit: "github.com/go-ole/go-ole",
    symbol: "IsEqualGUID",
    version: "v1.3.0",
    versionSource: "go.mod",
    evidence: "import-binding",
  });
  // Replaced by another module: the import path, without a version.
  assert.deepEqual(outcome(at(links, "y/sub.go", "sub.Run")), {
    ecosystem: "go",
    unit: "github.com/replaced/mod/sub",
    symbol: "Run",
    evidence: "import-binding",
  });
  // Two imports whose names are unproven: either may be `minio` or `ole`.
  for (const text of ["minio.New", "ole.IsEqualGUID"])
    assert.deepEqual(at(links, "y/two.go", text).data.open, {
      reason: "qualifier-package-unproven",
    });
  // Replaced by a directory of the checkout: checkout code.
  assert.deepEqual(outcome(at(links, file, "local.Do")), {
    checkout: "local/l.go:function:Do",
  });
  // The sample is a separate main module. It does not inherit the local replace.
  assert.deepEqual(outcome(at(links, "sample/main.go", "dep.Do")), {
    ecosystem: "go",
    unit: "example.com/local",
    symbol: "Do",
    version: "v1.2.3",
    versionSource: "sample/go.mod",
    evidence: "import-binding",
  });
  assert.deepEqual(outcome(at(links, "sample/main.go", "sub.Run")), {
    ecosystem: "go",
    unit: "example.com/local/sub",
    symbol: "Run",
    version: "v1.2.3",
    versionSource: "sample/go.mod",
    evidence: "import-binding",
  });
  // The parent requirement does not prove the origin inside a nested module.
  assert.equal(at(links, "sample/main.go", "other.Run").libraries, undefined);
  // Another package's unexported name is no symbol of it.
  assert.deepEqual(outcome(at(links, file, "strconv.quote")), {
    unresolved: null,
  });
  // The import links name the unit only.
  const imports = (path) =>
    outcome(
      links.find(
        (link) =>
          link.file === file &&
          link.kind === "imports" &&
          link.data?.path === path,
      ),
    );
  assert.deepEqual(imports("fmt"), {
    ecosystem: "go-std",
    unit: "fmt",
    evidence: "import-path",
  });
  assert.deepEqual(imports("embed"), {
    ecosystem: "go-std",
    unit: "embed",
    evidence: "import-path",
  });
  assert.deepEqual(imports("github.com/stretchr/testify/require"), {
    ecosystem: "go",
    unit: "github.com/stretchr/testify/require",
    version: "v1.9.0",
    versionSource: "go.mod",
    evidence: "import-path",
  });
  assert.deepEqual(imports("example.com/local"), {
    checkout: "local/l.go:package:local",
  });
});

test("a qualifier that is a local, a vendored package, cgo or a GOPATH-style import is no library", async () => {
  const { links } = await project({
    "go.mod": lines(
      "module example.com/m",
      "",
      "go 1.22",
      "",
      "require github.com/v/dep v1.0.0",
    ),
    "vendor/github.com/v/dep/dep.go": lines("package dep", "func F() {}"),
    "q/q.go": lines(
      "package q",
      "/*",
      "#include <stdlib.h>",
      "*/",
      'import "C"',
      'import "net/http"',
      'import "github.com/v/dep"',
      "type client struct{}",
      "func (client) Get(string) {}",
      "func use() {",
      "\thttp := client{}",
      '\thttp.Get("x")',
      "\tdep.F()",
      "\tC.free(nil)",
      "}",
    ),
    "testdata/src/a/a.go": lines("package a", "func A() {}"),
    "testdata/src/b/b.go": lines(
      "package b",
      'import "a"',
      "func use() { a.A() }",
    ),
  });
  assert.deepEqual(outcome(at(links, "q/q.go", "http.Get")), {
    checkout: "q/q.go:method:(client).Get",
  });
  assert.deepEqual(outcome(at(links, "q/q.go", "dep.F")), {
    unresolved: "import-unresolved",
  });
  assert.deepEqual(outcome(at(links, "q/q.go", "C.free")), {
    unresolved: "import-unresolved",
  });
  assert.deepEqual(outcome(at(links, "testdata/src/b/b.go", "a.A")), {
    unresolved: "import-unresolved",
  });
  for (const path of ["C", "github.com/v/dep"])
    assert.equal(
      links.find(
        (link) =>
          link.file === "q/q.go" &&
          link.kind === "imports" &&
          link.data?.path === path,
      )?.libraries,
      undefined,
      path,
    );
});

test("members on values of library types stay unresolved with their reason; the written type is named", async () => {
  const { links } = await project({
    "go.mod": lines(
      "module example.com/m",
      "",
      "go 1.22",
      "",
      "require github.com/stretchr/testify v1.9.0",
    ),
    "r/r.go": lines(
      "package r",
      "import (",
      '\t"bytes"',
      '\t"encoding/gob"',
      '\t"io"',
      '\t"testing"',
      '\t"github.com/stretchr/testify/assert"',
      ")",
      "func use(t *testing.T, r io.Reader, v any, p []byte) {",
      "\tvar buf bytes.Buffer",
      "\tbuf.Write(p)",
      "\tgob.NewDecoder(r).Decode(v)",
      "\tis := assert.New(t)",
      "\tis.NoError(nil)",
      "}",
    ),
  });
  const file = "r/r.go";
  assert.deepEqual(outcome(at(links, file, "bytes.Buffer")), {
    ecosystem: "go-std",
    unit: "bytes",
    symbol: "Buffer",
    evidence: "import-binding",
  });
  // C-17: standard-library members resolve from the shipped table; a
  // third-party type's member stays unproven.
  assert.deepEqual(outcome(at(links, file, "buf.Write")), {
    ecosystem: "go-std",
    unit: "bytes",
    symbol: "Buffer.Write",
    evidence: "declaring-owner",
  });
  assert.deepEqual(outcome(at(links, file, "gob.NewDecoder(r).Decode")), {
    ecosystem: "go-std",
    unit: "encoding/gob",
    symbol: "Decoder.Decode",
    evidence: "declaring-owner",
  });
  assert.deepEqual(outcome(at(links, file, "is.NoError")), {
    unresolved: "library-member-unproven",
  });
  assert.deepEqual(outcome(at(links, file, "gob.NewDecoder")), {
    ecosystem: "go-std",
    unit: "encoding/gob",
    symbol: "NewDecoder",
    evidence: "import-binding",
  });
  assert.deepEqual(outcome(at(links, file, "assert.New")), {
    ecosystem: "go",
    unit: "github.com/stretchr/testify/assert",
    symbol: "New",
    version: "v1.9.0",
    versionSource: "go.mod",
    evidence: "import-binding",
  });
});

test("two imports that could bind one qualifier leave it unresolved; a dot import proves nothing", async () => {
  const { links } = await project({
    "go.mod": lines(
      "module example.com/m",
      "",
      "go 1.22",
      "",
      "require (",
      "\tgithub.com/a/errors v1.0.0",
      "\tgithub.com/b/go-errors v1.0.0",
      ")",
    ),
    "d/d.go": lines(
      "package d",
      "import (",
      '\t"github.com/a/errors"',
      '\t"github.com/b/go-errors"',
      '\t. "strings"',
      ")",
      "func use() {",
      '\t_ = errors.New("x")',
      '\t_ = ToUpper("x")',
      "}",
    ),
  });
  // Both may declare `errors`, and only one does: unresolved, with why.
  const both = at(links, "d/d.go", "errors.New");
  assert.deepEqual(both.data.open, { reason: "qualifier-package-unproven" });
  assert.deepEqual(outcome(at(links, "d/d.go", "ToUpper")), {
    unresolved: "library-member-unproven",
  });
});

test("a replace to any filesystem path is never a library", async () => {
  const { links } = await project({
    "go.mod": lines(
      "module example.com/m",
      "",
      "go 1.22",
      "",
      "require (",
      "\tgithub.com/abs/mod v1.0.0",
      "\tgithub.com/up/mod v1.0.0",
      "\tgithub.com/ok/mod v1.0.0",
      ")",
      "",
      "replace github.com/abs/mod => /src/mod",
      "replace github.com/up/mod => ../up",
    ),
    "a/a.go": lines(
      "package a",
      'import "github.com/abs/mod"',
      'import up "github.com/up/mod"',
      'import "github.com/ok/mod"',
      "func use() { mod.F(); up.G() }",
    ),
  });
  assert.deepEqual(outcome(at(links, "a/a.go", "mod.F")), {
    unresolved: "import-unresolved",
  });
  assert.deepEqual(outcome(at(links, "a/a.go", "up.G")), {
    unresolved: "import-unresolved",
  });
  for (const path of ["github.com/abs/mod", "github.com/up/mod"])
    assert.equal(
      links.find((link) => link.kind === "imports" && link.data?.path === path)
        ?.libraries,
      undefined,
      path,
    );
  assert.equal(
    links.find(
      (link) =>
        link.kind === "imports" && link.data?.path === "github.com/ok/mod",
    ).resolution,
    "library",
  );
});

test("a dependency's package name comes from its verified module-cache source", async () => {
  // A module cache holding golang-lru/v2 at the go.sum version; the two
  // client modules are not downloaded.
  const cache = await mkdtemp(join(tmpdir(), "pymtheg-go-modcache-"));
  const lru = "github.com/hashicorp/golang-lru";
  await mkdir(join(cache, "cache/download", lru, "v2/@v"), { recursive: true });
  await writeFile(
    join(cache, "cache/download", lru, "v2/@v/v2.0.7.ziphash"),
    "h1:lru=\n",
  );
  await mkdir(join(cache, `${lru}/v2@v2.0.7`), { recursive: true });
  await writeFile(
    join(cache, `${lru}/v2@v2.0.7/lru.go`),
    "// Package lru.\npackage lru\n",
  );
  await writeFile(
    join(cache, `${lru}/v2@v2.0.7/gen.go`),
    "//go:build ignore\n\npackage main\n",
  );
  const previous = process.env.GOMODCACHE;
  process.env.GOMODCACHE = cache;
  try {
    const { links } = await project({
      "go.mod": lines(
        "module example.com/m",
        "",
        "go 1.22",
        "",
        "require (",
        "\texample.org/client-go v1.0.0",
        "\texample.net/client v1.0.0",
        "\tgithub.com/hashicorp/golang-lru/v2 v2.0.7",
        ")",
      ),
      "go.sum": lines(
        "example.org/client-go v1.0.0 h1:a=",
        "example.net/client v1.0.0 h1:b=",
        `${lru}/v2 v2.0.7 h1:lru=`,
      ),
      "c/c.go": lines(
        "package c",
        "import (",
        '\t"example.org/client-go"',
        '\t"example.net/client"',
        '\t"github.com/hashicorp/golang-lru/v2"',
        ")",
        "func use() { client.New(); _ = lru.New }",
      ),
    });
    // Either client module may be `client`; their source is not downloaded.
    assert.deepEqual(at(links, "c/c.go", "client.New").data.open, {
      reason: "dependency-not-downloaded",
    });
    // `lru` is no plausible name of `golang-lru/v2`; its source states it.
    assert.deepEqual(outcome(at(links, "c/c.go", "lru.New")), {
      ecosystem: "go",
      unit: `${lru}/v2`,
      symbol: "New",
      version: "v2.0.7",
      versionSource: "go.mod",
      evidence: "import-binding",
    });
  } finally {
    if (previous === undefined) delete process.env.GOMODCACHE;
    else process.env.GOMODCACHE = previous;
    await rm(cache, { recursive: true, force: true });
  }
});

/**
 * One project and its saved graph, all through: a file of the product goes
 * and one has a bit changed, which the command of a copy of the product
 * reports; then a dependency's file stops the reader and is put right.
 */
async function oneSavedGraph(modules) {
  const product = await mkdtemp(join(tmpdir(), "pymtheg-go-product-"));
  const kept = process.env.PYMTHEG_CACHE_HOME;
  try {
    for (const part of ["dist", "grammars", "readers", "src", "package.json"])
      cpSync(part, join(product, part), { recursive: true });
    // The compiler's own files are damaged too: a copy of it.
    await mkdir(join(product, "node_modules"));
    for (const name of await readdir("node_modules")) {
      const [from, to] = [".", product].map((at) =>
        resolve(at, "node_modules", name),
      );
      if (name === "typescript") cpSync(from, to, { recursive: true });
      else await symlink(from, to);
    }
    const root = join(product, "project");
    await mkdir(join(root, "a"), { recursive: true });
    const goMod = lines(
      "module example.com/m",
      "go 1.22",
      "require example.org/deep v1.0.0",
    );
    await writeFile(join(root, "go.mod"), goMod);
    await writeFile(
      join(root, "go.sum"),
      lines("example.org/deep v1.0.0 h1:deep="),
    );
    await writeFile(
      join(root, "a/a.go"),
      lines(
        "package a",
        'import "example.org/deep"',
        "func use(v deep.T) { _ = v.F }",
      ),
    );
    await writeFile(join(root, "a/t.ts"), "export const t = 1;\n");
    const dependency = join(modules, "example.org/deep@v1.0.0/deep.go");
    const stopping = await readFile(dependency);
    const readable = lines("package deep", "type T struct{ F int }");
    await writeFile(dependency, readable);
    // A file is no cache folder: every analysis needs the reader.
    process.env.PYMTHEG_CACHE_HOME = join(product, "none");
    await writeFile(process.env.PYMTHEG_CACHE_HOME, "");
    const graph = (command, options) =>
      executeGraph({ command, root, ...options });
    const whole = (await graph("index")).counts;
    assert.equal(whole.unresolved, 0);
    // Every file Pymtheg ships for a language is checked, by its bytes.
    const flip = async (file) => {
      const bytes = await readFile(file);
      bytes[bytes.length >> 1] ^= 1;
      await writeFile(file, bytes);
    };
    const load = (of) =>
      import(pathToFileURL(join(product, "dist/graph/own-files.js")).href + of);
    const { ownFiles, readOwnFile } = await load("");
    for (const [language, paths] of Object.entries(ownFiles()))
      for (const [path, sha256] of Object.entries(paths)) {
        readOwnFile(language, path);
        if (sha256 === null) continue;
        // A dependency's names the version it is of.
        const place = path.replace(/@[\d.]+\//, "/");
        await flip(join(product, place));
        assert.throws(() => readOwnFile(language, path), {
          message: new RegExp(`${place}.*Install Pymtheg again`),
        });
        await flip(join(product, place));
      }
    await writeFile(join(root, "a/b.go"), "package a\n");
    const [table, reader, library, compiler] = [
      "src/graph/languages/go/stdlib/table.txt.gz",
      "readers/go/go-reader.wasm",
      "node_modules/typescript/lib/lib.es5.d.ts",
      "node_modules/typescript/lib/typescript.js",
    ].map((path) => join(product, path));
    // A user may have put another compiler in its place, with other files:
    // only one that it asks for has to be there.
    const manifest = join(product, "node_modules/typescript/package.json");
    const bundled = await readFile(manifest, "utf8");
    const other = () => writeFile(manifest, bundled.replace('"5.', '"5.0.'));
    await other();
    await flip(library);
    (await load("?other")).checkOwnFiles("typescript");
    await flip(library);
    await writeFile(manifest, bundled);
    // One that goes, or is cut short, after that check is met as it is loaded.
    const paths = await import(
      pathToFileURL(
        join(product, "dist/graph/languages/typescript/project-paths.js"),
      ).href
    );
    for (const damage of [rm, (file) => truncate(file, 1000)]) {
      const whole = await readFile(library);
      await damage(library);
      paths.libFile(`${paths.LIB_ROOT}/lib.es5.d.ts`);
      assert.equal(paths.missingLibrary()?.file, library);
      paths.releaseLibraryFiles();
      await writeFile(library, whole);
    }
    const refused = async (damage, file) => {
      const whole = await readFile(file);
      await damage(file);
      const { stdout } = spawnSync(
        process.execPath,
        [join(product, "dist/cli/main.js"), "graph", "index", "--json"],
        { cwd: root, encoding: "utf8" },
      );
      const { status, error } = JSON.parse(stdout);
      assert.equal(status, "error");
      assert.ok(error.message.includes(file), error.message);
      assert.match(error.message, /Install Pymtheg again/);
      await writeFile(file, whole);
    };
    await refused(flip, table);
    await refused(rm, reader);
    await refused(rm, library);
    await refused(rm, compiler);
    // What was stored stays, and is known to be behind.
    const stored = await graph("status", { noSync: true });
    assert.deepEqual(stored.counts, whole);
    assert.ok(stored.warnings.some(({ code }) => code === "index-incomplete"));
    // Another compiler's is missed as that asks for it, after Go is done.
    await other();
    await refused(rm, library);
    await writeFile(manifest, bundled);
    // A file that stops the reader: every index warns and tries it again.
    // (go.mod is edited because this process keeps the tables it has read
    // for as long as the module files are the same.)
    await writeFile(dependency, stopping);
    await writeFile(join(root, "go.mod"), `${goMod}// Edited.\n`);
    for (const run of ["first", "nothing changed"]) {
      const { counts, warnings } = await graph("index");
      assert.equal(counts.unresolved, 1, run);
      assert.deepEqual(
        warnings.map(({ code }) => code),
        ["go-dependency-unreadable"],
        run,
      );
    }
    await writeFile(dependency, readable);
    const { counts, warnings } = await graph("index");
    assert.equal(counts.unresolved, 0);
    assert.deepEqual(warnings, []);
    // A module that is not in the cache is noticed once it is there: by a run
    // that has nothing else to do for Go, also after one that decided another
    // Go file alone.
    const folder = dirname(dependency);
    await rename(folder, `${folder}.away`);
    await writeFile(join(root, "go.mod"), goMod);
    const missing = await graph("index");
    assert.equal(missing.counts.unresolved, 1);
    await writeFile(join(root, "a/b.go"), "package a\n\nfunc b() {}\n");
    resetGraphWork();
    await graph("sync");
    assert.equal(graphWork.counts["analyze.go.scoped"], 1);
    assert.deepEqual((await graph("status")).staleFiles, []);
    await rename(`${folder}.away`, folder);
    await writeFile(join(root, "other.ts"), "export const other = 1;\n");
    assert.equal((await graph("sync")).counts.unresolved, 0);
    // What changed outside the project alone, an index that is asked to read
    // everything again finds.
    process.env.GOMODCACHE = join(product, "no-module-cache");
    await writeFile(join(root, "go.mod"), `${goMod}// Again.\n`);
    assert.equal((await graph("index")).counts.unresolved, 1);
    process.env.GOMODCACHE = modules;
    assert.equal((await graph("index")).counts.unresolved, 1);
    const parsed = [];
    const { counts: anew, sync } = await executeGraph(
      { command: "index", root, full: true },
      { progress: (said) => said.phase === "parse" && parsed.push(said) },
    );
    assert.equal(anew.unresolved, 0);
    assert.equal(sync.report.indexed, anew.files);
    assert.deepEqual(
      parsed.map(({ done, total }) => [done, total]),
      parsed.map((_, at) => [at + 1, parsed.length]),
    );
    // The build records exactly the files on its list, and refuses to go on
    // without one, or with a built file its manifest does not record.
    const build = () =>
      spawnSync(process.execPath, [resolve("scripts/module-hashes.mjs")], {
        cwd: product,
        encoding: "utf8",
      });
    const list = join(product, "dist/graph/languages/own-files.json");
    const recorded = await readFile(list, "utf8");
    const std = join(product, "src/graph/languages/rust/std");
    await writeFile(join(std, ".DS_Store"), "");
    assert.equal(build().status, 0);
    assert.equal(await readFile(list, "utf8"), recorded);
    // Kept facts of Rust dependencies outlast a change to what only reads
    // them, and none to what makes them.
    const factsVersion = async () => {
      assert.equal(build().status, 0);
      const hashes = join(product, "dist/graph/languages/source-hashes.json");
      return JSON.parse(await readFile(hashes, "utf8"))[
        "rust-dependency-facts"
      ];
    };
    let version = await factsVersion();
    const grammar = "grammars/rust/tree-sitter-rust.wasm";
    for (const [path, kept] of [
      ["src/graph/languages/rust/resolve.ts", true],
      ["src/graph/languages/rust/parse-syntax.ts", false],
      [grammar, false],
    ]) {
      await flip(join(product, path));
      if (path === grammar) {
        const bytes = await readFile(join(product, path));
        const sha256 = createHash("sha256").update(bytes).digest("hex");
        await writeFile(
          join(product, "grammars/rust/manifest.json"),
          JSON.stringify({ sha256 }),
        );
      }
      const next = await factsVersion();
      assert.equal(next === version, kept, path);
      version = next;
    }
    await rm(join(std, "macros.txt"));
    await flip(reader);
    const { status, stderr } = build();
    assert.equal(status, 1);
    assert.match(
      stderr,
      /go-reader\.wasm is not the file .*manifest\.json records; .*macros\.txt is missing/,
    );
  } finally {
    process.env.PYMTHEG_CACHE_HOME = kept;
    await rm(product, { recursive: true, force: true });
  }
}

test("a member of a dependency type is its declaring owner, read from the module's verified source", async () => {
  const cache = await mkdtemp(join(tmpdir(), "pymtheg-go-modcache-"));
  const dep = "example.org/dep";
  await mkdir(join(cache, "cache/download", dep, "@v"), { recursive: true });
  await writeFile(
    join(cache, "cache/download", dep, "@v/v1.0.0.ziphash"),
    "h1:dep=\n",
  );
  await mkdir(join(cache, `${dep}@v1.0.0`), { recursive: true });
  await writeFile(
    join(cache, `${dep}@v1.0.0/dep.go`),
    lines(
      "package dep",
      'import "io"',
      "type Base struct{}",
      "func (Base) Close() error { return nil }",
      "type Client struct {",
      "\tBase",
      "\tName string",
      "\tOut  io.Writer",
      "}",
      "func New() *Client { return nil }",
      "func (c *Client) Sub() *Client { return c }",
    ),
  );
  await writeFile(
    join(cache, `${dep}@v1.0.0/dep_linux.go`),
    lines("package dep", "func (c *Client) Fd() int { return 0 }"),
  );
  const previous = process.env.GOMODCACHE;
  process.env.GOMODCACHE = cache;
  try {
    const files = {
      "go.mod": lines(
        "module example.com/m",
        "",
        "go 1.22",
        "",
        "require (",
        `\t${dep} v1.0.0`,
        "\texample.net/gone v1.0.0",
        ")",
      ),
      "go.sum": lines(`${dep} v1.0.0 h1:dep=`, "example.net/gone v1.0.0 h1:g="),
      "u/u.go": lines(
        "package u",
        "import (",
        `\tdep "${dep}"`,
        '\tgone "example.net/gone"',
        ")",
        "type S struct{ *dep.Client }",
        "func use(g *gone.T, s S) {",
        "\t_ = s.Name",
        "\ts.Close()",
        "\tc := dep.New()",
        "\t_ = c.Name",
        "\tc.Sub().Out.Write(nil)",
        "\tc.Close()",
        "\tc.Fd()",
        "\tg.M()",
        "}",
      ),
    };
    const { links } = await project(files);
    // Another process, or other module files, build the tables again: each
    // dependency file's read comes from the user's cache, with the same
    // links.
    resetGraphWork();
    const again = await project({
      ...files,
      "go.sum": files["go.sum"] + lines("example.org/other v1.0.0 h1:o="),
    });
    assert.ok(graphWork.counts["go.dependencyFilesKept"] > 0);
    assert.equal(graphWork.counts["go.dependencyFilesRead"], undefined);
    assert.deepEqual(again.links, links);
    // A kept read whose payload changed (one byte) is read again: the same
    // links, never the changed payload.
    const kept = (
      await readdir(
        join(process.env.PYMTHEG_CACHE_HOME, "go-dependency-files"),
        {
          recursive: true,
          withFileTypes: true,
        },
      )
    ).filter((entry) => entry.isFile() && !entry.name.startsWith("."));
    assert.ok(kept.length > 0);
    for (const entry of kept) {
      const path = join(entry.parentPath, entry.name);
      const bytes = await readFile(path);
      const payload = deserialize(bytes).payload;
      const at = bytes.indexOf(payload) + Math.floor(payload.length / 2);
      bytes[at] ^= 1;
      await writeFile(path, bytes);
    }
    resetGraphWork();
    const changed = await project({
      ...files,
      "go.sum": files["go.sum"] + lines("example.org/changed v1.0.0 h1:c="),
    });
    assert.equal(graphWork.counts["go.dependencyFilesKept"], undefined);
    assert.ok(graphWork.counts["go.dependencyFilesRead"] > 0);
    assert.deepEqual(changed.links, links);
    // Files that stop the reader or pass its limit cost their own package:
    // its links stay open and the reason is reported. The next package is
    // read as ever, by a new instance.
    const bad = {
      deep: `var X = f[G[[${"1+".repeat(50_000)}1]int]]()`,
      large: `type X ${"struct{ A, B ".repeat(40)}int${" }".repeat(40)}`,
    };
    for (const [name, source] of Object.entries(bad)) {
      const module = `example.org/${name}`;
      const download = join(cache, "cache/download", module, "@v");
      await mkdir(download, { recursive: true });
      await writeFile(join(download, "v1.0.0.ziphash"), `h1:${name}=\n`);
      await mkdir(join(cache, `${module}@v1.0.0`));
      await writeFile(
        join(cache, `${module}@v1.0.0/${name}.go`),
        lines(`package ${name}`, "type T struct{ F int }", source),
      );
    }
    const names = Object.keys(bad);
    const unreadable = {
      "go.mod": files["go.mod"].replace(
        ")",
        names.map((name) => `\texample.org/${name} v1.0.0\n`).join("") + ")",
      ),
      "go.sum":
        files["go.sum"] +
        lines(...names.map((name) => `example.org/${name} v1.0.0 h1:${name}=`)),
      "a/a.go": lines(
        "package a",
        'import ("example.org/deep"; "example.org/large")',
        "func use(d deep.T, l large.T) { _ = d.F; _ = l.F }",
      ),
      "u/u.go": files["u/u.go"],
    };
    for (const kept of [false, true]) {
      resetGraphWork();
      const { links: beside, report } = await project(unreadable);
      assert.deepEqual(
        beside.filter((link) => link.file === "u/u.go"),
        links.filter((link) => link.file === "u/u.go"),
      );
      for (const [text, name] of [
        ["d.F", "deep"],
        ["l.F", "large"],
      ]) {
        const link = at(beside, "a/a.go", text);
        assert.equal(link.resolution, "unresolved");
        assert.equal(link.data.uncertainty, "library-member-unproven");
        assert.ok(
          report.notices.some(
            ({ code, message }) =>
              code === "go-dependency-unreadable" &&
              message.includes(`example.org/${name}@v1.0.0/${name}.go`) &&
              message.includes(
                name === "deep" ? "reader stopped" : "more than 128 MiB",
              ),
          ),
          JSON.stringify(report.notices),
        );
      }
      assert.equal(graphWork.counts["go.readerStopped"], 1);
      // What stopped the reader is tried again by the next analysis, the
      // rest is kept.
      assert.equal(graphWork.counts["go.dependencyFilesRead"], kept ? 1 : 2);
    }
    // Without a Go file the reader is not even loaded.
    resetGraphWork();
    await project({ "go.mod": MOD });
    assert.equal(graphWork.counts["go.readerStarted"], undefined);
    // The same by the installed command, on one saved graph all through.
    await oneSavedGraph(cache);
    // A cache folder that resolves inside the checkout is not used.
    const checkout = await mkdtemp(join(tmpdir(), "pymtheg-go-checkout-"));
    const previousCache = process.env.PYMTHEG_CACHE_HOME;
    try {
      await mkdir(join(checkout, "inside"));
      await symlink(join(checkout, "inside"), join(cache, "linked"));
      process.env.PYMTHEG_CACHE_HOME = join(cache, "linked");
      assert.equal(await dependencyReadsFolder(checkout), undefined);
      // Also when its last folders are not made yet: the nearest existing
      // one is inside the checkout.
      process.env.PYMTHEG_CACHE_HOME = join(cache, "linked", "not", "yet");
      assert.equal(await dependencyReadsFolder(checkout), undefined);
      // One that is not made yet outside the checkout is made and used.
      process.env.PYMTHEG_CACHE_HOME = join(cache, "first", "run");
      const made = await dependencyReadsFolder(checkout);
      assert.ok((await stat(made)).isDirectory());
      process.env.PYMTHEG_CACHE_HOME = previousCache;
      assert.ok(await dependencyReadsFolder(checkout));
      // Pruning, eight days on: an unused build's folder and an abandoned
      // temporary file go; a build with no stamp, a link (and what it points
      // to) and a fresh temporary file stay, as do the kept reads.
      const namespace = join(previousCache, "go-dependency-files");
      const current = (await readdir(namespace)).find(
        (name) => !name.startsWith("."),
      );
      const build = (name) => join(namespace, name.repeat(24));
      for (const name of ["0", "1", "2"])
        await mkdir(join(build(name), "aa"), { recursive: true });
      await writeFile(join(build("0"), ".used"), "");
      const elsewhere = join(checkout, "elsewhere");
      await mkdir(elsewhere);
      await writeFile(join(elsewhere, ".used"), "");
      await symlink(join(elsewhere, ".used"), join(build("2"), ".used"));
      const pointed = (await stat(join(elsewhere, ".used"))).mtimeMs;
      await symlink(elsewhere, build("3"));
      const abandoned = join(namespace, current, "aa", "x.1.0.tmp");
      const fresh = join(namespace, current, "aa", "y.1.0.tmp");
      await mkdir(dirname(abandoned), { recursive: true });
      await writeFile(abandoned, "");
      await writeFile(fresh, "");
      // The reads of `dep` and that `large` has none.
      const before = kept.length + 1;
      // Eight days after the files were written (their own time, not a clock).
      const written = (await stat(abandoned)).mtimeMs;
      const later = written + 8 * 24 * 60 * 60 * 1000;
      await utimes(fresh, new Date(later), new Date(later));
      const clock = pruneHooks.now;
      pruneHooks.now = () => later;
      pruneHooks.forget();
      try {
        assert.ok(await dependencyReadsFolder(checkout));
      } finally {
        pruneHooks.now = clock;
      }
      assert.deepEqual(
        (await readdir(namespace))
          .filter((name) => !name.startsWith("."))
          .sort(),
        [current, "1".repeat(24), "2".repeat(24), "3".repeat(24)].sort(),
      );
      await readFile(join(build("1"), ".used"));
      assert.equal((await stat(join(elsewhere, ".used"))).mtimeMs, pointed);
      await assert.rejects(readFile(abandoned));
      await readFile(fresh);
      const entries = (
        await readdir(join(namespace, current), {
          recursive: true,
          withFileTypes: true,
        })
      ).filter(
        (entry) =>
          entry.isFile() &&
          !entry.name.endsWith(".tmp") &&
          entry.name !== ".used",
      );
      assert.equal(entries.length, before);
      // A namespace that is a link is never pruned, nor used.
      const linked = join(cache, "linked-cache");
      const aside = join(cache, "aside");
      await mkdir(join(aside, "9".repeat(24)), { recursive: true });
      await writeFile(join(aside, "9".repeat(24), ".used"), "");
      await mkdir(linked);
      await symlink(aside, join(linked, "go-dependency-files"));
      process.env.PYMTHEG_CACHE_HOME = linked;
      pruneHooks.now = () => later;
      pruneHooks.forget();
      try {
        assert.equal(await dependencyReadsFolder(checkout), undefined);
        // Nor is a build's folder that is a link (here into the checkout).
        const keyLinked = join(cache, "key-linked");
        await mkdir(join(keyLinked, "go-dependency-files"), {
          recursive: true,
        });
        await symlink(
          join(checkout, "inside"),
          join(keyLinked, "go-dependency-files", current),
        );
        process.env.PYMTHEG_CACHE_HOME = keyLinked;
        assert.equal(await dependencyReadsFolder(checkout), undefined);
      } finally {
        pruneHooks.now = clock;
        process.env.PYMTHEG_CACHE_HOME = previousCache;
      }
      await readFile(join(aside, "9".repeat(24), ".used"));
      // A FIFO where the stamp goes: never opened to wait on, left as it is.
      const piped = join(cache, "piped-cache");
      await mkdir(join(piped, "go-dependency-files", current), {
        recursive: true,
      });
      execFileSync("mkfifo", [
        join(piped, "go-dependency-files", current, ".used"),
      ]);
      process.env.PYMTHEG_CACHE_HOME = piped;
      pruneHooks.forget();
      try {
        assert.ok(await dependencyReadsFolder(checkout));
      } finally {
        process.env.PYMTHEG_CACHE_HOME = previousCache;
      }
      assert.ok(
        (
          await lstat(join(piped, "go-dependency-files", current, ".used"))
        ).isFIFO(),
      );
    } finally {
      process.env.PYMTHEG_CACHE_HOME = previousCache;
      await rm(checkout, { recursive: true, force: true });
    }
    const owner = (symbol) => ({
      ecosystem: "go",
      unit: dep,
      symbol,
      version: "v1.0.0",
      versionSource: "go.mod",
      evidence: "declaring-owner",
    });
    assert.deepEqual(
      outcome(at(links, "u/u.go", "c.Name")),
      owner("Client.Name"),
    );
    assert.deepEqual(
      outcome(at(links, "u/u.go", "c.Sub")),
      owner("Client.Sub"),
    );
    // A field's type from the dependency's source: io.Writer's method.
    assert.equal(outcome(at(links, "u/u.go", "c.Sub().Out.Write")).unit, "io");
    // Promoted through an embedded field, or declared only for some builds:
    // not answered.
    assert.equal(at(links, "u/u.go", "c.Close").resolution, "unresolved");
    assert.equal(at(links, "u/u.go", "c.Fd").resolution, "unresolved");
    // Through a checkout struct embedding it: its own field; not what is
    // promoted inside it.
    assert.deepEqual(
      outcome(at(links, "u/u.go", "s.Name")),
      owner("Client.Name"),
    );
    assert.equal(at(links, "u/u.go", "s.Close").resolution, "unresolved");
    // The type's module is not downloaded.
    assert.deepEqual(at(links, "u/u.go", "g.M").data.open, {
      reason: "dependency-not-downloaded",
    });
  } finally {
    if (previous === undefined) delete process.env.GOMODCACHE;
    else process.env.GOMODCACHE = previous;
    await rm(cache, { recursive: true, force: true });
  }
});
