// SPDX-License-Identifier: MIT
import "./isolated-config.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  indexProject,
  LanguageRegistry,
  SqliteGraphStore,
} from "../dist/graph/index.js";
import rust, { rustPhases } from "../dist/graph/languages/rust/index.js";

async function fixture(t, text) {
  const root = await mkdtemp(join(tmpdir(), "pym-library-cache-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "src"));
  await writeFile(
    join(root, "Cargo.toml"),
    '[package]\nname="fixture"\nversion="0.1.0"\nedition="2021"\n',
  );
  await writeFile(join(root, "src/lib.rs"), text);
  const store = new SqliteGraphStore(
    join(root, "graph.sqlite"),
    "library-cache",
  );
  t.after(() => store.close());
  let writes = 0;
  const replace = store.replaceFile.bind(store);
  store.replaceFile = (...args) => {
    writes++;
    return replace(...args);
  };
  return { root, store, writes: () => writes };
}

// Freeze only the join answer; parsing, analysis, source resolution and
// publication use the production module, coordinator and persistent store.
function routeModule(
  site,
  { unit = "core", symbol = "option::Option::None" } = {},
) {
  let enabled = true;
  const module = {
    ...rust,
    analyze: async (ctx) => {
      const context = {
        projectId: ctx.projectId,
        contextFiles: ctx.contextFiles,
        files: ctx.files.map((f) => ({
          ...f,
          result: {
            ...f.result,
            links: f.result.links.map((l) =>
              enabled && site(l)
                ? {
                    ...l,
                    data: {
                      ...l.data,
                      tcl: { ecosystem: "rust-std", unit, symbol },
                    },
                  }
                : l,
            ),
          },
        })),
        ...(enabled
          ? {
              toolchain: {
                rustAnalyzer: "controlled",
                configuration: "controlled",
                functionTraces: {},
              },
            }
          : {}),
      };
      return rustPhases.analyze(context).files;
    },
  };
  return {
    module,
    off: () => {
      enabled = false;
    },
  };
}
async function run(f, module) {
  const report = await indexProject(
    f.root,
    new LanguageRegistry([module]),
    f.store,
  );
  assert.deepEqual(
    [...report.errors, ...report.analysisErrors, ...report.resolutionErrors],
    [],
  );
  return f.store.moduleLinks("rust");
}
const text =
  "pub fn f(x: Option<()>) -> Option<()> { match x { None => None, Some(v) => Some(v) } }\n";
const at = text.indexOf("=> None") + 3;
const site = (l) =>
  l.kind === "values" && l.targetName === "None" && l.range.start === at;

test("C-81: unchanged stored library offer compares the original source guards", async (t) => {
  const f = await fixture(t, text),
    route = routeModule(site);
  const cold = (await run(f, route.module)).find(site);
  assert.equal(cold.libraries[0].unit, "core");
  assert.equal(
    cold.data.blocked,
    undefined,
    "publication still clears open guards",
  );
  assert.equal(cold.data.toolchainLibrary.routeOff.blocked, true);
  const writes = f.writes();
  for (let turn = 0; turn < 2; turn++) {
    const warm = (await run(f, route.module)).find(site);
    assert.equal(
      f.writes(),
      writes,
      "unchanged analysis must not rewrite files",
    );
    assert.deepEqual(
      warm,
      cold,
      "retained library identity and evidence must stay byte-identical",
    );
  }
  route.off();
  const off = (await run(f, route.module)).find(site);
  assert.equal(off.resolution, "unresolved");
  assert.equal(off.data.blocked, true);
  assert.equal(off.data.uncertainty, "local-pattern-binding-unverified");
  assert.equal(off.data.toolchainLibrary, undefined);
  assert.deepEqual((await run(f, route.module)).find(site), off);
});

test("C-81: source-only checkout and library targets keep precedence on repeated offers", async (t) => {
  const cases = [
    {
      text: "pub const None: () = (); pub fn f() { let _ = None; }\n",
      resolution: "resolved",
    },
    {
      text: "pub fn f() { let _ = None; }\n",
      resolution: "library",
      unit: "std",
    },
  ];
  for (const c of cases) {
    const f = await fixture(t, c.text),
      at = c.text.lastIndexOf("None");
    const site = (l) =>
      l.kind === "values" &&
      l.targetName.startsWith("None") &&
      l.range.start === at;
    const route = routeModule(site);
    const cold = (await run(f, route.module)).find(site);
    assert.ok(cold);
    assert.equal(cold.resolution, c.resolution);
    if (c.unit) assert.equal(cold.libraries[0].unit, c.unit);
    assert.equal(cold.data.toolchainLibrary, undefined);
    for (let turn = 0; turn < 2; turn++)
      assert.deepEqual((await run(f, route.module)).find(site), cold);
  }
});

test("C-81: opaque attribute expansions do not retain a library offer", async (t) => {
  const body = "#[unknown] " + text;
  const f = await fixture(t, body),
    at = body.indexOf("=> None") + 3;
  const site = (l) =>
    l.kind === "values" && l.targetName === "None" && l.range.start === at;
  const route = routeModule(site);
  const cold = (await run(f, route.module)).find(site);
  assert.equal(cold.data.toolchainLibrary, undefined);
  assert.equal(cold.data.toolchainOutcome, "library:withheld:opaque-expansion");
  assert.equal(cold.resolution, "unresolved");
  assert.deepEqual((await run(f, route.module)).find(site), cold);
});
