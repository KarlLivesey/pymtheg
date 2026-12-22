// SPDX-License-Identifier: MIT
// W3-L: the opt-in Go toolchain route. Fixtures under
// test/fixtures/graph-go-toolchain/ are compiler-checked (Go 1.27.4):
//   basic, config: `go build ./... && go vet ./...` pass (config also with
//     CGO_ENABLED=1 and with GOOS=windows);
//   conversion: `go build ./... && go vet ./...` pass;
//   library: `go build ./... && go vet ./...` pass (standard library only);
//   vendored: `go build ./...` fails in the vendored packages only: dep (a
//     function body, "cannot use "three"") and dep/broken (a declaration);
//   typeerror: `go build ./...` fails in package bad only ("cannot use
//     "three" (untyped string constant) as int value"), `go build ./good` passes.
// These tests need the user's `go` (the toolchain route's own requirement);
// without one on PATH they are skipped, and say so.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  indexProject,
  languageRegistry,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import go from "../dist/graph/languages/go/index.js";
import { graphConfig, graphToolchains } from "../dist/shared/config.js";
import * as graphStore from "../dist/graph/store.js";

const FIXTURES = fileURLToPath(
  new URL("./fixtures/graph-go-toolchain/", import.meta.url),
);
const haveGo = (process.env.PATH ?? "")
  .split(delimiter)
  .some((dir) => dir && existsSync(join(dir, "go")));
const needsGo = haveGo ? {} : { skip: "no go on PATH (toolchain route)" };

/**
 * The toolchain directory of the calls that bring no scratch of their own:
 * one for the file, so the route builds its helper once (it keeps the
 * helper there, by its source and Go version) rather than once per test.
 */
let sharedToolchain;
after(
  () =>
    sharedToolchain && rm(sharedToolchain, { recursive: true, force: true }),
);

/** Indexes a fixture; returns a readable dump and the report. */
async function index(fixture, options = {}, scratch) {
  const own = !scratch;
  const toolchainDirectory = own
    ? (sharedToolchain ??= await mkdtemp(join(tmpdir(), "pymtheg-go-shared-")))
    : join(scratch, "toolchain");
  scratch ??= await mkdtemp(join(tmpdir(), "pymtheg-go-toolchain-"));
  const store = openSqliteGraphStore(join(scratch, "graph.sqlite"), "tc");
  try {
    const report = await indexProject(
      join(FIXTURES, fixture),
      languageRegistry([go]),
      graphStore.graphStorage(store),
      { toolchainDirectory, ...options },
    );
    const symbols = graphStore.findSymbols(store);
    const name = (id) => {
      const s = symbols.find((item) => item.id === id);
      return s ? `${s.file}:${s.identity}` : null;
    };
    const links = graphStore
      .links(store)
      .map((link) => ({
        file: link.file,
        kind: link.kind,
        at: link.targetName,
        start: link.range.start,
        target: name(link.targetId),
        // A resolved set's targets, or an open set's would-be targets.
        candidates: (link.candidates.length
          ? link.candidates.map((c) => name(c.id))
          : (link.data?.targets ?? []).map(name)
        ).sort(),
        data: link.data ?? null,
        ...(link.libraries
          ? {
              resolution: link.resolution,
              libraries: link.libraries.map(({ ...rest }) => {
                delete rest.id;
                return rest;
              }),
            }
          : {}),
      }))
      .sort((a, b) =>
        `${a.file}\u0000${a.start}\u0000${a.kind}` <
        `${b.file}\u0000${b.start}\u0000${b.kind}`
          ? -1
          : 1,
      );
    const files = graphStore.files(store).map((file) => ({
      path: file.path,
      result: file.result,
    }));
    return { report, links, files, symbols };
  } finally {
    graphStore.close(store);
    if (own) await rm(scratch, { recursive: true, force: true });
  }
}
const on = { toolchains: { go: true } };
const link = (dump, file, at, kind = "calls") => {
  const found = dump.links.filter(
    (item) => item.file === file && item.at === at && item.kind === kind,
  );
  assert.equal(found.length, 1, `${file} ${at}: ${found.length}`);
  return found[0];
};
const note = (report, status) =>
  report.toolchains?.find((item) => item.note.status === status)?.note;

test("the setting: only this machine's trusted answer turns Go on; graph.toolchain.go may only turn it off", () => {
  // D22 (C-44): the route needs the local trust answer; committed settings
  // cannot turn it on, and a committed tool path is never used.
  const trusted = { trust: "trusted" };
  assert.deepEqual(
    graphToolchains({ version: 1, scenarios: {} }, undefined),
    {},
  );
  assert.deepEqual(
    graphToolchains(
      {
        version: 1,
        scenarios: {},
        graph: graphConfig({ toolchain: { go: true } }),
      },
      undefined,
    ),
    {},
  );
  assert.deepEqual(graphToolchains({ version: 1, scenarios: {} }, trusted), {
    go: true,
    rust: true,
  });
  assert.deepEqual(
    graphToolchains(
      {
        version: 1,
        scenarios: {},
        graph: graphConfig({ toolchain: { go: false } }),
      },
      trusted,
    ),
    { rust: true },
  );
  assert.deepEqual(graphConfig({ toolchain: { go: "/usr/lib/go/bin/go" } }), {
    toolchain: { go: "/usr/lib/go/bin/go" },
  });
  assert.throws(() => graphConfig({ toolchain: { go: "go" } }), /absolute/);
  // C-43: rust is a route too; other names are still unknown.
  assert.deepEqual(graphConfig({ toolchain: { rust: true } }), {
    toolchain: { rust: true },
  });
  assert.throws(() => graphConfig({ toolchain: { python: true } }), /Unknown/);
});

test("opt-in off: no toolchain fact anywhere, the same with no, empty or false settings; with go missing the index succeeds source-only and the report says why", async () => {
  const plain = await index("basic");
  const empty = await index("basic", { toolchains: {} });
  const off = await index("basic", { toolchains: { go: false } });
  assert.equal(plain.report.toolchains, undefined);
  assert.deepEqual(empty.links, plain.links);
  assert.deepEqual(off.links, plain.links);
  assert.deepEqual(off.files, plain.files);
  assert.doesNotMatch(JSON.stringify(plain.files), /"tc"|"toolchain"/);
  const missing = await index("basic", {
    ...on,
    environment: { PATH: "/nonexistent-dir" },
  });
  assert.deepEqual(missing.report.toolchains, [
    {
      module: "go",
      note: { status: "unavailable", reason: "go was not found on PATH" },
    },
  ]);
  assert.deepEqual(missing.report.analysisErrors, []);
  assert.deepEqual(missing.links, plain.links);
  assert.deepEqual(missing.files, plain.files);
  const bad = await index("basic", {
    toolchains: { go: "/nonexistent-dir/go" },
  });
  assert.match(
    note(bad.report, "unavailable").reason,
    /\/nonexistent-dir\/go does not exist/,
  );
});

/** Path, size and content of every file under a directory. */
function treeHash(dir) {
  const hash = createHash("sha256");
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const info = statSync(p);
      hash.update(`${p} ${info.size}\n`);
      if (info.isDirectory()) walk(p);
      else hash.update(readFileSync(p));
    }
  };
  walk(dir);
  return hash.digest("hex");
}

test(
  "upgrades: inferred types, generics, promotion; interface calls confirmed; verified implements; a package with a type error and its importers stay source-only; the project is never written and no run directory is left behind",
  needsGo,
  async () => {
    const fixtures = treeHash(FIXTURES);
    {
      const off = await index("basic");
      const dump = await index("basic", on);
      const available = note(dump.report, "available");
      assert.ok(available, JSON.stringify(dump.report.toolchains));
      assert.equal(available.universeClean, true);
      assert.deepEqual(note(dump.report, "merged").disagreements, []);
      // A method on a generic function's result, and on a generic method's
      // result: unresolved source-only, definite with the toolchain.
      // A checked library callee replaces methods guessed by name, and a
      // constraint's method is the interface's.
      for (const [at, reason, owner] of [
        ["buffer.Load().Write", "receiver-type-unknown", "Buffer.Write"],
        ["v.String", "type-parameter", "Stringer.String"],
      ]) {
        const { target, data, candidates } = link(off, "app/app.go", at);
        assert.equal(target, null);
        assert.equal(data.open?.reason ?? data.reason, reason, at);
        assert.equal(candidates.length > 1, !!data.open, at);
        const checked = link(dump, "app/app.go", at);
        assert.equal(checked.libraries[0].symbol, owner);
        assert.deepEqual(checked.candidates, []);
      }
      for (const at of ["store.First(files).Write", "b.Get().Write"]) {
        assert.equal(link(off, "app/app.go", at).target, null, at);
        const up = link(dump, "app/app.go", at);
        assert.equal(up.target, "store/store.go:(*File).Write", at);
        assert.equal(up.data.toolchain.origin, "toolchain");
        assert.equal(up.data.toolchain.upgrade, "definite");
        assert.equal(up.data.toolchain.from, "unresolved");
        assert.match(up.data.toolchain.go, /^go1\./);
        assert.match(up.data.toolchain.configuration, /cgo off/);
      }
      // Promotion through an embedded pointer: confirmed.
      assert.equal(
        link(dump, "app/app.go", "c.Close").target,
        "store/store.go:(*Base).Close",
      );
      // An interface call: the interface method, source-only and confirmed.
      for (const graph of [off, dump])
        assert.equal(
          link(graph, "app/app.go", "w.Write").target,
          "store/store.go:Writer.Write",
        );
      assert.equal(
        link(dump, "app/app.go", "w.Write").data.toolchain.from,
        "definite",
      );
      // implements: the toolchain's pairs are definite, to the interface, and
      // the same-count Logger is not one; the generic Pool's source-only link
      // stands (the toolchain does not instantiate generics).
      const pairs = dump.links.filter((item) => item.kind === "implements");
      const verified = pairs
        .filter((item) => item.data.origin === "toolchain")
        .map((item) => [item.file, item.at, item.target])
        .sort();
      assert.deepEqual(verified, [
        ["store/store.go", "Writer", "store/store.go:Writer"],
        ["store/store_test.go", "Pinger", "store/store.go:Pinger"],
      ]);
      const writer = pairs.find((item) => item.at === "Writer");
      assert.equal(writer.data.pointerReceiver, true);
      // Pool[T]'s Shut() error names no type parameter: every instantiation
      // implements Shutter, proven from source.
      const shutter = pairs.find((item) => item.at === "Shutter");
      assert.equal(shutter.target, "store/store.go:Shutter");
    }
    // A package with a type error: it and its importers stay source-only;
    // no toolchain implements.
    {
      const off = await index("typeerror");
      const dump = await index("typeerror", on);
      const available = note(dump.report, "available");
      assert.equal(available.universeClean, false);
      assert.equal(available.packages.clean, 1);
      const status = (path) =>
        dump.files.find((file) => file.path === path).result.data.toolchain
          .status;
      assert.equal(status("good/good.go"), "in-configuration");
      assert.equal(status("bad/bad.go"), "package-has-errors");
      assert.equal(status("uses/uses.go"), "package-has-errors");
      // The importer's link is exactly the source-only one, with no toolchain origin.
      const before = link(off, "uses/uses.go", "bad.Name");
      const after = link(dump, "uses/uses.go", "bad.Name");
      assert.equal(after.target, before.target);
      assert.equal(after.data.toolchain, undefined);
      assert.equal(after.data.tc, undefined);
      // The clean package's own call is confirmed ...
      assert.equal(
        link(dump, "good/good.go", "Talk").data.toolchain.origin,
        "toolchain",
      );
      // ... and so is its interface call; implements pairs from the
      // toolchain need an error-free universe.
      assert.equal(
        link(dump, "good/good.go", "s.Speak").target,
        link(off, "good/good.go", "s.Speak").target,
      );
      assert.ok(
        dump.links
          .filter((item) => item.kind === "implements")
          .every((item) => item.data.origin !== "toolchain"),
      );
    }
    assert.equal(treeHash(FIXTURES), fixtures);
    const left = readdirSync(join(sharedToolchain, "go")).filter((name) =>
      name.startsWith("run-"),
    );
    assert.deepEqual(left, []);
  },
);

test(
  "a cgo file and a build-tagged file are outside the configuration, source-only",
  needsGo,
  async () => {
    const off = await index("config");
    const dump = await index("config", on);
    const file = (path) =>
      dump.files.find((item) => item.path === path).result.data.toolchain;
    assert.equal(file("native/native.go").status, "in-configuration");
    for (const path of ["native/cnative.go", "native/native_windows.go"]) {
      assert.equal(file(path).status, "outside-configuration", path);
      assert.match(file(path).reason, /build constraints/, path);
      const inside = dump.links.filter(
        (item) => item.file === path && item.kind !== "contains",
      );
      assert.ok(inside.length > 0, path);
      for (const item of inside) {
        assert.equal(item.data?.toolchain, undefined, path);
        const before = off.links.find(
          (other) =>
            other.file === item.file &&
            other.start === item.start &&
            other.kind === item.kind &&
            other.at === item.at,
        );
        assert.equal(item.target, before.target, `${path} ${item.at}`);
      }
    }
  },
);

test(
  "cancellation: an aborted index stops the toolchain route and leaves nothing running",
  needsGo,
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "pymtheg-go-toolchain-"));
    try {
      const controller = new AbortController();
      controller.abort();
      // C-54: the route rethrows the signal's own reason, so the index is
      // cancelled as a whole (it was recorded as an analysis error before).
      await assert.rejects(
        index("basic", { ...on, signal: controller.signal }, scratch),
        (error) => error === controller.signal.reason,
      );
      const dir = join(scratch, "toolchain", "go");
      const left = existsSync(dir)
        ? readdirSync(dir).filter((name) => name.startsWith("run-"))
        : [];
      assert.deepEqual(left, []);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  },
);

test(
  "a vendored module's import and calls are consistent definite links; only errors in its declarations withhold them",
  needsGo,
  async () => {
    const off = await index("vendored");
    const dump = await index("vendored", on);
    // Vendor mode: source-only resolves the import as go/types does.
    assert.equal(
      link(off, "use/use.go", "example.com/dep", "imports").target,
      "vendor/example.com/dep/dep.go:dep",
    );
    const imp = link(dump, "use/use.go", "example.com/dep", "imports");
    assert.equal(imp.target, "vendor/example.com/dep/dep.go:dep");
    assert.equal(imp.data.toolchain.origin, "toolchain");
    assert.equal(
      link(dump, "use/use.go", "dep.New().Do").target,
      "vendor/example.com/dep/dep.go:(*Client).Do",
    );
    // A type error inside a dependency's function body withholds nothing; one
    // in a dependency's declarations withholds what depends on it.
    const status = (path) =>
      dump.files.find((file) => file.path === path).result.data.toolchain
        .status;
    assert.equal(status("use/use.go"), "in-configuration");
    assert.equal(status("declared/declared.go"), "package-has-errors");
    assert.equal(
      link(dump, "declared/declared.go", "broken.Name").data.toolchain,
      undefined,
    );
  },
);

test(
  "a disagreement is recorded and the toolchain's target used",
  needsGo,
  async () => {
    const off = await index("disagree");
    const dump = await index("disagree", on);
    assert.equal(
      link(off, "q/q.go", "Helper").target,
      "q/helper_windows.go:Helper",
    );
    const call = link(dump, "q/q.go", "Helper");
    assert.equal(call.target, "p/p.go:Helper");
    assert.equal(call.data.toolchain.sourceOnly, "q/helper_windows.go:Helper");
    const [disagreement] = note(dump.report, "merged").disagreements;
    assert.deepEqual(
      {
        file: disagreement.file,
        name: disagreement.name,
        sourceOnly: disagreement.sourceOnly,
      },
      {
        file: "q/q.go",
        name: "Helper",
        sourceOnly: "q/helper_windows.go:Helper",
      },
    );
  },
);
