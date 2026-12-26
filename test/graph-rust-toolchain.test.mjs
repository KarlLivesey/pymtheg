// SPDX-License-Identifier: MIT
import "./isolated-config.ts";
// C-43: the opt-in Rust toolchain route (rust-analyzer SCIP) with a
// controlled fake toolchain: which answers a link takes, the route's states
// and what the user sees of them.
import assert from "node:assert/strict";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { describe, test as nodeTest } from "node:test";
import { formatGraph } from "../dist/cli/graph.js";
import { executeGraph } from "../dist/graph/commands.js";
import {
  exchanged,
  exchanges,
} from "../dist/graph/languages/rust/index-exchange.js";
import {
  HOLDS_VALUE,
  scriptFailures,
} from "../dist/graph/languages/rust/toolchain-script-messages.js";
import {
  withoutValues,
  withScriptVariables,
} from "../dist/graph/languages/rust/toolchain-script-variables.js";
import {
  cleanOutput,
  keptMessage,
  toolMessage,
} from "../dist/graph/tool-message.js";
import { macroUses } from "../dist/graph/languages/rust/macro-uses.js";
import { graphWork } from "../dist/graph/work.js";
import {
  toolchainWorkDirectory,
  trustFile,
} from "../dist/project/local-trust.js";
import { initializeWorkspace } from "../dist/project/workspace.js";
import { graphConfig, graphToolchains } from "../dist/shared/config.js";
import {
  GATES,
  GO,
  at,
  decidedLink,
  environment,
  fakeToolchain,
  gateCase,
  gateScip,
  goLinks,
  index,
  metadata,
  note,
  runs,
  sameRows,
  scratch,
  sym,
  writeProject,
} from "./rust-toolchain-harness.ts";
import {
  foldersApart,
  gapsByFile,
} from "../dist/graph/languages/rust/toolchain-script-gaps.js";
import { nestedRunView, secondRunView } from "../dist/graph/rust-second-run.js";
import * as graphView from "../dist/mcp/graph-view.js";

// Each test has its own project, tools and Cargo cache, passed to the index
// it runs (nothing is set for the whole process), so the tests run at once.
const cases = [];
const test = (...args) => cases.push(args);

test("settings: this machine's trusted answer runs the Rust route; committed settings only turn it off; tool paths are local", () => {
  // C-44: only the local answer grants trust (D22).
  const config = (graph) => ({
    version: 1,
    scenarios: {},
    graph: graphConfig(graph),
  });
  const trusted = { trust: "trusted" };
  assert.deepEqual(graphToolchains(config({}), trusted), {
    go: true,
    rust: true,
  });
  assert.deepEqual(
    graphToolchains(config({ trust: "trusted" }), undefined),
    {},
  );
  assert.deepEqual(
    graphToolchains(config({ toolchain: { rust: true } }), undefined),
    {},
  );
  assert.deepEqual(
    graphToolchains(config({ toolchain: { rust: false } }), trusted),
    { go: true },
  );
  // A committed path is never used; a local one is.
  assert.deepEqual(
    graphToolchains(config({ toolchain: { rust: "/repo/ra" } }), trusted),
    { go: true, rust: true },
  );
  assert.deepEqual(
    graphToolchains(config({}), {
      ...trusted,
      toolchain: { rust: "/opt/ra/rust-analyzer" },
    }),
    { go: true, rust: "/opt/ra/rust-analyzer" },
  );
  assert.deepEqual(
    graphToolchains(config({ trust: "source-only" }), trusted),
    {},
  );
  assert.throws(
    () => graphConfig({ toolchain: { rust: "rust-analyzer" } }),
    /graph.toolchain.rust must be true, false or an absolute path to rust-analyzer/,
  );
});

test("gates: a checkout answer at the link's own name site upgrades an unresolved link and records it; a confirming answer only marks the link", async () => {
  const { dump, caller, gated, decided, join: counts } = await gateCase();
  assert.equal(caller.resolution, "resolved");
  assert.equal(caller.targetSymbol.name, "go");
  assert.equal(caller.targetSymbol.file, "src/a.rs");
  const { routeOff, ...record } = caller.data.toolchain;
  assert.equal(record.target, caller.targetId);
  delete record.target;
  assert.deepEqual(record, {
    origin: "toolchain",
    rustAnalyzer: "rust-analyzer 1.98.1 (fake 2026-09-01)",
    configuration:
      "x86_64-unknown-linux-gnu (host), default features, all targets, cfg(test) on, build scripts and proc macros on, offline",
    upgrade: "definite",
    from: "unresolved",
    selection: "none-seen",
  });
  // The route-off data is kept whole beside the answer.
  assert.equal(typeof routeOff, "object");
  assert.equal(caller.data.uncertainty, undefined);
  // D17 clarified: an answer is definite for its configuration. The same
  // answer under a cfg other than test is decided, labelled.
  assert.equal(gated.resolution, "resolved");
  assert.equal(gated.data.toolchain.selection, "seen");
  assert.equal(gated.data.toolchain.selectionReason, "cfg-link");
  // `o.run()` meets the cfg-gated impls of b::Other: decided, labelled.
  const run = decidedLink(dump, "o.run");
  assert.equal(run.data.toolchain.selectionReason, "selected-receiver");
  assert.ok(counts.answer >= 4);
  const helper = dump.links.find(
    (l) =>
      l.file === "src/lib.rs" &&
      l.kind === "calls" &&
      l.targetName === "a::helper",
  );
  assert.equal(helper.targetSymbol.file, "src/a.rs");
  assert.equal(helper.data.toolchain.from, "definite");
  assert.equal(helper.data.toolchain.target, undefined);
  assert.equal(decided["definite:definite"], 1);
  // The plain call, the cfg-gated twin and the cfg impl twin are upgraded.
  assert.equal(
    dump.state.upgradedLinks,
    3,
    JSON.stringify(
      dump.links
        .filter(
          (l) => l.data?.toolchain && l.data.toolchain.from !== "definite",
        )
        .map((l) => [l.kind, l.targetName, l.resolution]),
    ),
  );
  // D17 clarified: the state gives the upgrades by label, so every report can
  // give Level 2 counting only none-seen links.
  assert.equal(dump.state.upgradedSeen, 2);
  assert.equal(dump.state.upgradedNoneSeen, 1);
  assert.equal(dump.state.confirmedLinks, 1);
});

/** Code under conditions the gate project's configuration does not meet. */
const OFF = `use far::*;
pub fn helper() {}
#[cfg(unix)]
fn twin() {}
#[cfg(windows)]
fn twin() {}
#[cfg(windows)]
fn on_windows() { twin(); }
#[cfg(feature = "extra")]
mod own { fn helper() {} fn f() { helper(); } }
#[cfg(feature = "extra")]
mod used { use other::helper; fn f() { helper(); } }
#[cfg(feature = "extra")]
fn plain() { helper(); }
#[cfg(feature = "extra")]
impl Named for helper { fn helper() {} fn f() { helper(); } }
#[external_attr]
pub fn made() {}
#[cfg(feature = "extra")]
fn uses_made() { made(); }
#[cfg(feature = "extra")]
mod globs { use far::*; fn f() { made(); } fn g() { elsewhere(); } }
`;

test("gates: in code its configuration switches off, an answer stands only when it would be the same with the code on", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, {
      ...GATES,
      "src/lib.rs": GATES["src/lib.rs"] + "mod off;\n",
      "src/off.rs": OFF,
      ".cargo/config.toml": "[net]\noffline = true\n",
    });
    const scip = join(root, "answer.scip");
    const outer = sym("off/helper().");
    const calls = [...OFF.matchAll(/(helper|twin|made|elsewhere)\(\);/g)].map(
      (m) => {
        const before = OFF.slice(0, m.index).split("\n");
        const column = before.at(-1).length;
        return [
          before.length - 1,
          column,
          column + m[1].length,
          { helper: outer, elsewhere: sym("caller().") }[m[1]] ??
            sym(`off/${m[1]}().`),
        ];
      },
    );
    writeFileSync(
      scip,
      gateScip(undefined, {
        docs: {
          "src/off.rs": [
            [...at(OFF, "pub fn helper", "helper"), outer, true],
            [...at(OFF, "fn twin", "twin"), sym("off/twin()."), true],
            [...at(OFF, "fn made", "made"), sym("off/made()."), true],
            ...calls,
          ],
        },
      }),
    );
    const off = OFF.split("\n").flatMap((line, i) =>
      /^#\[cfg\((windows|feature)/.test(line)
        ? [
            `at crate gates, file @ROOT@/src/off.rs: WeakWarning Ra("inactive-code", WeakWarning) from LineCol { line: ${i}, col: 0 } to LineCol { line: ${i + 1}, col: ${OFF.split("\n")[i + 1].length} }: code is inactive due to #[cfg] directives: it is disabled\n`,
          ]
        : [],
    );
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      metadata: metadata(),
      diagnostics:
        off.join("") +
        'at crate gates, file @ROOT@/src/lib.rs: WeakWarning Ra("inactive-code", WeakWarning) from LineCol { line: 9, col: 0 } to LineCol { line: 12, col: 1 }: code is inactive due to #[cfg] directives: feature = "extra" is disabled\nat crate gates, file @ROOT@/src/lib.rs: WeakWarning Ra("inactive-code", WeakWarning) from LineCol { line: 4, col: 0 } to LineCol { line: 7, col: 1 }: code is inactive due to #[cfg] directives: test is disabled\ndiagnostic scan complete\n',
    });
    mkdirSync(join(root, "backing"));
    symlinkSync(join(root, "backing"), join(root, "alias"), "dir");
    for (const [toolchainDirectory, cached] of [
      ["direct", false],
      ["alias", false],
      ["alias", true],
    ]) {
      const dump = await index(project, root, {
        environment: environment(tools),
        toolchainDirectory,
      });
      assert.equal(dump.state.cached, cached);
      const [caller, gated] = goLinks(dump).sort(
        (x, y) => x.range.start - y.range.start,
      );
      assert.equal(caller.resolution, "resolved");
      assert.equal(gated.resolution, "unresolved");
      assert.equal(gated.data.toolchain, undefined);
      assert.deepEqual(
        dump.links
          .filter((l) => l.file === "src/off.rs" && l.kind === "calls")
          .sort((x, y) => x.range.start - y.range.start)
          .map((l) => [
            l.targetSymbol?.range.start ?? null,
            l.data.toolchainOutcome ?? l.data.toolchain?.configuration,
          ]),
        [
          // A Windows call does not land on the Unix twin.
          [null, "withheld:switched-off"],
          // What a switched-off module declares or imports comes first.
          [OFF.indexOf("fn helper() {} fn f"), "withheld:switched-off"],
          [null, "withheld:switched-off"],
          // Nothing there binds the name: the item outside is meant.
          [
            OFF.indexOf("pub fn helper"),
            `${dump.state.configuration}, which switches this code off`,
          ],
          // An impl and its members bind no bare name.
          [
            OFF.indexOf("pub fn helper"),
            `${dump.state.configuration}, which switches this code off`,
          ],
          // An attribute macro over the item is no condition.
          [
            OFF.indexOf("pub fn made"),
            `${dump.state.configuration}, which switches this code off`,
          ],
          // A glob there may bind a name found outside, unless the same glob
          // is what bound it there.
          [null, "withheld:switched-off"],
          [
            GATES["src/lib.rs"].indexOf("pub fn caller"),
            `${dump.state.configuration}, which switches this code off`,
          ],
        ],
      );
    }
  });
});

test("gates: a symbol of the wrong kind, defined more than once, a trait's method with no declaration seen, a local binding or two symbols at the site takes no answer", async () => {
  for (const [name, answer, overrides, why] of [
    [
      "a symbol of the wrong kind (a module for a call)",
      [sym("a/")],
      {},
      "filter:kind-incompatible",
    ],
    [
      "a symbol defined more than once in the index",
      [GO],
      { collision: true },
      "filter:collision",
    ],
    [
      "a trait's method the index has no declaration of",
      [sym("a/Speak#go().")],
      {},
      "unapplied:generated",
    ],
    ["a local binding", ["local 4"], {}, "none:local"],
    [
      "two symbols at the site",
      [GO, sym("a/helper().")],
      {},
      "none:several-symbols-at-site",
    ],
  ]) {
    const { caller, join: counts } = await gateCase(answer, overrides);
    assert.equal(
      caller.resolution,
      "unresolved",
      `${name}: ${caller.resolution}`,
    );
    assert.equal(caller.data.toolchain, undefined, name);
    assert.ok(counts[why] >= 1, `${name}, ${why}: ${JSON.stringify(counts)}`);
  }
  // A method of the type's own that no code has: the call leads to the type,
  // unless the crate has a second type of that name.
  const made = [sym("a/impl#[Thing]made().")];
  const { caller, dump } = await gateCase(made, {}, { query: ["caller"] });
  const shown = dump.query.data.links.find((link) => link.id === caller.id);
  assert.deepEqual(
    [caller.resolution, shown.target?.name, shown.unwrittenMethod],
    ["resolved", "Thing", "made"],
  );
  const other = at(GATES["src/b.rs"], "pub struct Other", "Other");
  const two = await gateCase(made, {
    docs: { "src/b.rs": [[...other, sym("b/Thing#"), true]] },
  });
  assert.equal(two.caller.resolution, "unresolved");
});

test("gates: a source-only target the toolchain disagrees with is kept and counted, whether a library or a checkout target", async () => {
  // `Vec::new()`: source-only names std's `Vec::new`, the answer a checkout
  // function; `a::helper`: the answer names `b::helper`.
  const { dump, decided } = await gateCase([GO], {
    vecNew: sym("a/helper()."),
    helper: sym("b/helper()."),
    // An import (a surface link, parsed before the file's calls) written
    // after the call: the sample is in written order.
    later: sym("a/helper()."),
  });
  const made = dump.links.find(
    (l) => l.file === "src/lib.rs" && l.targetName === "Vec::new",
  );
  assert.equal(made.resolution, "library", JSON.stringify(made));
  assert.equal(made.data.toolchain, undefined);
  // One run of the resolver decides and labels, so the label knows it.
  assert.equal(made.data.toolchainOutcome, "kept:source-only-library");
  // The state counts the stored links, so not this one.
  const stored = dump.links.filter(
    (l) => l.data?.toolchain && l.data.toolchain.from !== "definite",
  ).length;
  assert.equal(dump.state.upgradedLinks, stored);
  assert.equal(dump.state.upgradedSeen + dump.state.upgradedNoneSeen, stored);
  const helper = dump.links.find(
    (l) =>
      l.file === "src/lib.rs" &&
      l.kind === "calls" &&
      l.targetName === "a::helper",
  );
  assert.equal(helper.resolution, "resolved");
  assert.equal(helper.targetSymbol.file, "src/a.rs");
  assert.equal(helper.data.toolchain, undefined);
  assert.equal(decided["kept:source-only-differs"], 2);
  const merged = note(dump.report, "merged");
  assert.deepEqual(
    merged.disagreements.map((d) => d.name),
    ["a::helper", "crate::b::helper"],
  );
  assert.equal(dump.state.disagreements, 2);
});

// ---------------------------------------------------------------- states

/**
 * The gate project with `t.go` answered by `answer` and `dep` locked at 1.2.3,
 * in a folder of the checkout when `folder` names one.
 */
async function libraryCase(root, answer, folder = "") {
  const project = join(root, "project");
  writeProject(join(project, folder), {
    ...GATES,
    "Cargo.lock":
      'version = 4\n\n[[package]]\nname = "gates"\nversion = "0.1.0"\n\n[[package]]\nname = "dep"\nversion = "1.2.3"\n',
  });
  const scip = join(root, "answer.scip");
  writeFileSync(scip, gateScip([answer]));
  const tools = fakeToolchain(join(root, "tools"), {
    scip,
    metadata: metadata(),
  });
  const dump = await index(project, root, {
    environment: environment(tools),
    store: "library.sqlite",
    query: ["caller"],
  });
  assert.equal(dump.state.state, "used", JSON.stringify(dump.state));
  const off = await index(project, root, {
    environment: environment(tools),
    store: "library.sqlite",
    toolchains: null,
  });
  const cold = await index(project, root, {
    environment: environment(tools),
    store: "cold.sqlite",
    toolchains: null,
  });
  sameRows(off, cold);
  const [caller, gated] = goLinks(
    dump,
    folder ? `${folder}/src/lib.rs` : undefined,
  ).sort((x, y) => x.range.start - y.range.start);
  return { dump, caller, gated, cold };
}

test("D24: an unresolved link answered with a standard-library item becomes a library target keyed by the unit and declaring path, with the written path; an answer in another dependency is decided for this configuration and labelled dependency-on-trace (D17); with no setting the index stores no toolchain data", async () => {
  await scratch(async (root) => {
    const { dump, caller, gated, cold } = await libraryCase(
      root,
      "rust-analyzer cargo core 1.98.1 mem/swap().",
    );
    assert.equal(caller.resolution, "library");
    assert.deepEqual(
      caller.libraries.map((t) => ({
        ecosystem: t.ecosystem,
        unit: t.unit,
        symbol: t.symbol,
        evidence: t.evidence,
      })),
      [
        {
          ecosystem: "rust-std",
          unit: "core",
          symbol: "mem::swap",
          evidence: "toolchain-declaring-path",
        },
      ],
    );
    // Offered by the analysis with the written path; applied in the resolve
    // phase (the stored target's evidence records it).
    assert.equal(caller.data.toolchainLibrary.written, "t.go");
    assert.equal(caller.data.toolchain, undefined);
    const queried = dump.query.data.links.find((link) => link.id === caller.id);
    assert.equal(queried.decidedBy, "toolchain");
    const response = {
      ...dump.query,
      command: "callees",
      indexExists: true,
      counts: {
        files: 3,
        symbols: 0,
        links: dump.links.length,
        unresolved: 0,
        library: 1,
      },
      sync: { mode: "unchanged", durationMs: null },
      failedFiles: [],
      staleFiles: [],
      warnings: [],
      modules: [],
    };
    assert.match(formatGraph(response), /library \(toolchain\) calls:/);
    const mcp = graphView
      .page(graphView.createGraphView(response), "links", 0, 100)
      .items.find((row) => row.ref === caller.id);
    assert.equal(mcp.decidedBy, "toolchain");
    // The twin under cfg(feature = "extra") (answered here with the
    // checkout item) is decided for this configuration, labelled.
    assert.equal(gated.resolution, "resolved");
    assert.equal(gated.data.toolchain.selectionReason, "cfg-link");
    // Off: no setting stores no toolchain data, the rows of an index before
    // C-43.
    assert.equal(cold.report.toolchains, undefined);
    assert.equal(
      cold.links.some(
        (l) => l.data && ("toolchain" in l.data || "tc" in l.data),
      ),
      false,
    );
    const [unanswered] = goLinks(cold);
    assert.equal(unanswered.resolution, "unresolved");
  });
  await scratch(async (root) => {
    const { caller: dependency } = await libraryCase(
      root,
      "rust-analyzer cargo dep 1.2.3 inner/impl#[Thing]go().",
    );
    assert.equal(
      dependency.resolution,
      "library",
      JSON.stringify(dependency.data),
    );
    assert.equal(dependency.libraries[0].ecosystem, "cargo");
    assert.equal(dependency.libraries[0].unit, "dep");
    assert.equal(dependency.data.toolchainLibrary.selection, "seen");
    assert.equal(
      dependency.data.toolchainLibrary.selectionReason,
      "dependency-on-trace",
    );
    assert.equal(dependency.libraries[0].versionSource, "Cargo.lock");
  });
  // The lock that states the version is the one beside the code's own
  // manifest: naming another refused every answer of the module.
  await scratch(async (root) => {
    const { caller: dependency } = await libraryCase(
      root,
      "rust-analyzer cargo dep 1.2.3 inner/impl#[Thing]go().",
      "rust",
    );
    assert.equal(dependency.resolution, "library");
    assert.equal(dependency.libraries[0].version, "1.2.3");
    assert.equal(dependency.libraries[0].versionSource, "rust/Cargo.lock");
  });
});

// ---------------------------------------------------------------- states

test("unavailable: no rust-analyzer, no rust-src, no Cargo.toml, a missing configured binary", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, GATES);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    const empty = join(root, "empty");
    mkdirSync(empty);
    const none = await index(project, root, {
      environment: { PATH: empty, HOME: root },
    });
    assert.equal(none.state.state, "unavailable");
    assert.equal(
      none.state.reason,
      "rust-analyzer was not found on PATH (rustup component add rust-analyzer)",
    );
    const noSrc = fakeToolchain(join(root, "nosrc"), {
      scip,
      metadata: metadata(),
      rustSrc: false,
    });
    const missing = await index(project, root, {
      environment: environment(noSrc),
      toolchainDirectory: "t2",
    });
    assert.equal(missing.state.state, "unavailable");
    assert.match(
      missing.state.reason,
      /^rust-src is not installed for .*sysroot \(rustup component add rust-src\)$/,
    );
    assert.equal(runs(noSrc), 0);
    const named = await index(project, root, {
      environment: environment(noSrc),
      toolchains: { rust: join(root, "no-such", "rust-analyzer") },
      toolchainDirectory: "t3",
    });
    assert.match(named.state.reason, /no-such\/rust-analyzer does not exist$/);
    const bare = join(root, "bare");
    writeProject(bare, {
      "src/lib.rs": GATES["src/lib.rs"],
      "src/a.rs": GATES["src/a.rs"],
      "src/b.rs": GATES["src/b.rs"],
    });
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      metadata: metadata(),
    });
    const noManifest = await index(bare, root, {
      environment: environment(tools),
      toolchainDirectory: "t4",
    });
    assert.equal(noManifest.state.reason, "no Cargo.toml at the project root");
    // Unavailable leaves every link source-only.
    for (const dump of [none, missing, named, noManifest])
      assert.equal(
        dump.links.some((l) => l.data?.toolchain),
        false,
      );
  });
});

const LOGIN = "Zq7planted";
test("partial: offline cargo metadata fails, or a proc macro fails to expand; no answer is applied", async () => {
  for (const [behaviour, reason] of [
    [
      { metadata: null },
      /^cargo metadata failed offline \(dependencies not in the crate cache\?\): error: failed to get `dep`/,
    ],
    // A login in an address: in no answer and in no file written (below).
    [
      {
        metadata: null,
        metadataSays: `warning: virtual workspace\nerror: failed to download \`dep v1.0.0 (registry \`sparse+http://me:${LOGIN}@localhost/i/?token=${LOGIN}\`)\` "authorization": "Bearer ${LOGIN}"`,
      },
      /: error: failed to download `dep v1\.0\.0 \(registry `sparse\+http:\/\/localhost\/i\/\?token=…`\)` "authorization": "…"$/,
    ],
    [
      {
        metadata: metadata(),
        tree: "gates v0.1.0 (/project)|",
        devTreeOnly: true,
      },
      /^cargo tree gave no packages without dev-dependencies/,
    ],
    [
      {
        metadata: metadata(),
        diagnostics:
          'at crate gates, file @ROOT@/src/lib.rs: Error Ra("macro-error", Error) from LineCol { line: 2, col: 4 } to LineCol { line: 2, col: 9 }: proc-macro panicked: planted panic\ndiagnostic scan complete\n',
      },
      /^a proc macro failed to expand in 1 file: src\/lib\.rs: proc-macro panicked: planted panic \(line 3\)$/,
    ],
  ]) {
    await scratch(async (root) => {
      const project = join(root, "project");
      writeProject(project, GATES);
      const scip = join(root, "answer.scip");
      writeFileSync(scip, gateScip());
      const tools = fakeToolchain(join(root, "tools"), { scip, ...behaviour });
      // The user's own configuration, which a run copies.
      mkdirSync(join(root, "tools", "cargo-home"));
      writeFileSync(
        join(root, "tools", "cargo-home", "config.toml"),
        `[registries.own]\nindex = "sparse+http://${LOGIN}@localhost/i/"\n`,
      );
      const dump = await index(project, root, {
        environment: environment(tools),
      });
      assert.equal(dump.state.state, "partial", dump.state.reason);
      assert.ok(!JSON.stringify(dump).includes(LOGIN));
      const written = readdirSync(root, {
        recursive: true,
        withFileTypes: true,
      }).filter((file) => file.isFile());
      assert.ok(written.some(({ name }) => name.endsWith(".sqlite")));
      assert.deepEqual(
        written
          .map(({ parentPath, name }) => join(parentPath, name))
          .filter((path) => !path.startsWith(join(root, "tools")))
          .filter((path) => readFileSync(path).includes(LOGIN)),
        [],
      );
      assert.match(dump.state.reason, reason);
      assert.equal(dump.state.upgradedLinks, 0);
      assert.equal(
        dump.links.some((l) => l.data?.toolchain),
        false,
      );
      assert.equal(note(dump.report, "merged"), undefined);
      // Never cached: whatever made it partial may be fixed outside the key.
      const again = await index(project, root, {
        environment: environment(tools),
      });
      // The state first: a rare CI failure saw `cached` missing, which only
      // a state other than partial or used leaves out.
      assert.equal(again.state.state, "partial", JSON.stringify(again.state));
      assert.equal(again.state.cached, false);
    });
  }
});

test("build scripts: an unfinished one withholds only the answers in or through its package", async () => {
  // What a script said is shown without the values it was given, in whatever
  // form it writes them; where one may be left, nothing of it is shown.
  const KEY = "FIRSTLINEsecret\nMIDsecret\nLASTLINEsecret";
  const FLAGS = '-DNAME="tedSecret99"';
  for (const [value, said, shown] of [
    [KEY, `bad key ${KEY}`, "bad key $V"],
    [KEY, `bad key ${KEY.replaceAll("\n", ", ")}`, "bad key $V, $V, $V"],
    [FLAGS, `bad ${JSON.stringify(FLAGS)}`, 'bad "$V"'],
    [FLAGS, `bad ${JSON.stringify(JSON.stringify(FLAGS))}`, HOLDS_VALUE],
    [FLAGS, "only tedSecret99 of it", HOLDS_VALUE],
    [KEY, `${"x".repeat(230)} FIRSTLINEsec`, HOLDS_VALUE],
    [KEY, `${"x".repeat(230)} ${KEY}`, `${"x".repeat(230)} $V`],
    [KEY, "FIRST\u0007LINE\u200dsec", HOLDS_VALUE],
    [KEY, "bad MIDSECRET", HOLDS_VALUE],
    // A path that is there, beside another in the same folder.
    [
      resolve("package.json"),
      `no /opt/libfoo.so for ${resolve("package.json")}`,
      "no /opt/libfoo.so for $V",
    ],
    ["build", "cannot build it", "cannot $V it"],
    ["a b c d", "abcd", HOLDS_VALUE],
    ["yes", "yes, no", "yes, no"],
  ]) {
    const stderr = `error: failed to run custom build command for \`needs v0.1.0 (/p)\`\n\nCaused by:\n  process didn't exit successfully: \`/t/build/needs-1/build-script-build\` (exit status: 101)\n  --- stderr\n\n  thread 'main' (7) panicked at build.rs:2:3:\n${said
      .split("\n")
      .map((line) => `  ${line}`)
      .join(
        "\n",
      )}\n  note: run with \`RUST_BACKTRACE=1\` environment variable to display a backtrace\n`;
    const { reason } = scriptFailures(
      stderr,
      ["needs"],
      { packages: [] },
      (text) => withoutValues(text, { V: value }),
    ).get("needs");
    assert.equal(reason, shown, said);
  }
  // Nor with the login an address holds, in whatever form it is written.
  for (const [said, shown] of [
    [`https://me:${LOGIN}@host/r.git`, "https://host/r.git"],
    [
      `registry+http://${LOGIN}@host:80/i#dep@1.0.0`,
      "registry+http://host:80/i#dep@1.0.0",
    ],
    [`git+ssh://git:${LOGIN}@host/r`, "git+ssh://host/r"],
    [`sparse+http//me:a/${LOGIN}@host/`, "sparse+http//host/"],
    [`git@${LOGIN}@host:org/r.git`, "host:org/r.git"],
    [`me:${LOGIN}@host/r`, "host/r"],
    [
      `https://host/r?x=1&api_key=${LOGIN}&y=2`,
      "https://host/r?x=1&api_key=…&y=2",
    ],
    [`Some("u") password: Some("${LOGIN}")`, 'Some("u") password: Some("…")'],
    [`{"authorization": "Bearer ${LOGIN}"}`, '{"authorization": "…"}'],
    [`sent Bearer ${LOGIN}`, "sent Bearer …"],
    [`PRIVATE-TOKEN: ${LOGIN}`, "PRIVATE-TOKEN: …"],
    [`//host/:_authToken=${LOGIN}`, "//host/:_authToken=…"],
    [`https://host/r?pat=${LOGIN}`, "https://host/r?pat=…"],
    [`("authorization", "${LOGIN}")`, '("authorization", "…")'],
    [
      `authorization: Some(HeaderValue { inner: "${LOGIN}" })`,
      'authorization: Some(HeaderValue { inner: "…" })',
    ],
    ["it needs basic authentication", undefined],
    [
      `Header { name: "authorization", value: "${LOGIN}" }`,
      'Header { name: "authorization", value: "…" }',
    ],
    [`Bearer: "${LOGIN}"`, 'Bearer: "…"'],
    ["the bearer token was rejected", undefined],
    ["Basic Usage of x", undefined],
    ["go: x.io/m@v1.2.3: https://host:80/@scope/a", undefined],
  ])
    assert.equal(toolMessage(said), shown ?? said);
  // Every form, with a short login and with one as long as a cloud's session
  // token, which holds slashes: none may let through what an earlier one took.
  const url = encodeURIComponent;
  for (const token of [LOGIN, `${LOGIN}/9aZ+`.repeat(100)])
    for (const text of [
      `https://me:${token}@host.io/r`,
      `https://${token}@host.io/r`,
      `registry+https://me:${token}@host.io/i#d@1.0.0`,
      `http://me:${token}@127.0.0.1:80/i`,
      `sparse+http//me:${token}@host/`,
      `me:${token}@host.io:org/r.git`,
      `me:${token}@host.io/r`,
      `x=https%3A%2F%2Fme%3A${url(token)}%40host.io`,
      `https://host.io/r?private_token=${url(token)}&a=1`,
      `https://host.io/r#access_token=${url(token)}`,
      `https://host.io/r?sig=${url(token)}`,
      `Authorization: Bearer ${token}`,
      `\\"authorization\\": \\"Basic ${token}\\"`,
      `sent Basic ${token}`,
      `sent Bearer ${url(token)}`,
      `"x-api-key": "${token}"`,
      `//host.io/:_authToken=${token}`,
      `Cookie: a=${token}`,
      `password: Some("${token}")`,
    ])
      assert.ok(!keptMessage(`see ${text} and`).includes(LOGIN), text);
  // A text made of any piece of these forms is read to its end.
  for (const piece of [
    " (",
    "a (",
    "a: ",
    '" ',
    "//a:",
    "(a:",
    "a@",
    "%2F%2F",
    "%40",
    "?token",
    "a-",
    "_auth",
    "authorization, ",
    "bearer ",
  ])
    for (const before of ["", "authorization:", "authorization:\n"]) {
      const text = before + piece.repeat(4800 / piece.length);
      assert.ok(toolMessage(text).length <= 241);
      const output = cleanOutput(() => {});
      output.push(Buffer.from(text));
      output.end();
    }
  // Nor is a word of a value kept as the name of a variable.
  await scratch(async (folder) => {
    const { variables } = await withScriptVariables(
      { folder, target: folder },
      {},
      { MOON_KEY: "idLIMA77" },
      async ({ MOON_KEY = "" }) => ({
        stderr: `error: failed to run custom build command for \`needs v0.1.0\`\n  bad MOON_KEY ${MOON_KEY.toUpperCase()}, see MOON_HOME\n`,
      }),
    );
    assert.deepEqual(Object.keys(variables), ["MOON_HOME", "MOON_KEY"]);
  });
  // A root package's script takes the answers of its own files, of those it
  // compiles from a member's folder, and of the members that use it, for tests
  // or through another: a type can be another one there. Without a list of the
  // packages it is not told whose a file is.
  const uses = {
    top: ["types"],
    types: [],
    direct: ["top"],
    through: ["direct"],
    beside: ["types"],
  };
  const folderOf = (name) => (name === "top" ? "" : name);
  const apart = foldersApart(
    {
      packages: Object.keys(uses).map((name) => ({
        ...{ id: name, name, targets: [] },
        manifest_path: `/p/${name}/Cargo.toml`,
      })),
      workspace_members: [],
      resolve: {
        nodes: Object.entries(uses).map(([id, deps]) => ({
          id,
          deps: deps.map((pkg) => ({ pkg, dep_kinds: [{ kind: "dev" }] })),
        })),
      },
    },
    "top",
  ).map((dir) => folderOf(dir.slice(3)));
  assert.deepEqual(apart, ["types", "beside"]);
  const unfinished = {
    scriptGaps: [{ package: "top", folders: [""], apart }],
    builds: Object.keys(uses).map((name) => ({ folder: folderOf(name) })),
    documents: ["top", "types"].map((name) => ({
      path: `types/${name}.rs`,
      occurrences: [
        { roles: 1, symbol: `rust-analyzer cargo ${name} 0.1.0 a/` },
      ],
    })),
  };
  const withheld = (run) =>
    ["lib.rs", "types/top.rs", "types/types.rs", ...Object.keys(uses)].filter(
      (path) => gapsByFile(run)(path.includes(".") ? path : `${path}/a.rs`),
    );
  const own = ["lib.rs", "types/top.rs", "top", "direct", "through"];
  assert.deepEqual(withheld(unfinished), own);
  assert.equal(withheld({ ...unfinished, builds: undefined }).length, 8);
  const sys = (manifest) => ({
    packages: [
      {
        id: "dep-sys 0.1.0",
        name: "dep-sys",
        version: "0.1.0",
        manifest_path: "/registry/dep-sys/Cargo.toml",
        targets: [
          {
            kind: ["lib"],
            name: "dep_sys",
            src_path: "/registry/dep-sys/src/lib.rs",
          },
          {
            kind: ["custom-build"],
            name: "build-script-build",
            src_path: "/registry/dep-sys/build.rs",
          },
        ],
      },
    ],
    deps: [{ pkg: "dep-sys 0.1.0", dep_kinds: [{ kind: null }] }],
    nodes: [{ id: "dep-sys 0.1.0", deps: [] }],
    ...(manifest ? { manifest } : {}),
  });
  for (const [gap, behaviour, answered] of [
    // A dependency's script (a missing system library): the checkout answer is kept.
    [
      "dep-sys",
      {
        metadata: sys(),
        // As cargo tree prints a registry package: no folder after it.
        tree: "gates v0.1.0 (/project)|\ndep-sys v0.1.0|default,std",
        buildOutputs: [{ dir: "dep-sys-0123456789abcdef", output: false }],
      },
      true,
    ],
    // The checkout package's own script: its files give no answers.
    [
      "gates",
      {
        metadata: {
          targets: [
            {
              kind: ["custom-build"],
              name: "build-script-build",
              src_path: "@ROOT@/build.rs",
            },
          ],
          manifest: "@ROOT@/Cargo.toml",
        },
        buildOutputs: [{ dir: "gates-0123456789abcdef", output: false }],
      },
      false,
    ],
  ]) {
    await scratch(async (root) => {
      const project = join(root, "project");
      writeProject(project, GATES);
      const scip = join(root, "answer.scip");
      writeFileSync(scip, gateScip());
      const tools = fakeToolchain(join(root, "tools"), {
        scip,
        ...behaviour,
        metadata: metadata(behaviour.metadata),
      });
      // The second index reuses the kept index, gaps included: queries
      // need it to treat the answers as current. A full index takes only one
      // made since it began: what the script lacked may be there now.
      for (const [cached, scriptsSince] of [
        [false],
        [true, 0],
        [false, Number.MAX_SAFE_INTEGER],
      ]) {
        const dump = await index(project, root, {
          environment: environment(tools),
          ...(scriptsSince === undefined ? {} : { scriptsSince }),
        });
        assert.equal(dump.state.state, "used", JSON.stringify(dump.state));
        assert.equal(dump.state.cached, cached);
        assert.deepEqual(dump.state.degraded, [
          `build script of ${gap} did not finish`,
        ]);
        const [caller] = goLinks(dump).sort(
          (x, y) => x.range.start - y.range.start,
        );
        assert.equal(!!caller.data.toolchain, answered, gap);
      }
    });
  }
});

test("a module behind a non-default feature: by itself its links name the feature and setting; opted in, a later run's all-features pass answers it and each answer records its configuration", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    const extra = "use crate::a;\n\npub fn extra() {\n    a::helper();\n}\n";
    // Off in both passes: neither may take the other platform's twin.
    const platforms =
      "#[cfg(unix)]\nfn twin() {}\n#[cfg(windows)]\nfn twin() {}\n#[cfg(windows)]\nfn caller() { twin(); }\n";
    const inP = [
      [...at(platforms, "fn twin", "twin"), sym("p/twin()."), true],
      [...at(platforms, "twin(); }", "twin"), sym("p/twin()."), false],
    ];
    writeProject(project, {
      ...GATES,
      "src/lib.rs": `${GATES["src/lib.rs"]}#[cfg(feature = "x")]\npub mod x;\nmod p;\n`,
      "src/x.rs": extra,
      "src/p.rs": platforms,
    });
    const scip = join(root, "answer.scip");
    const scipAll = join(root, "all.scip");
    // The default pass indexes lib.rs but omits the first t.go() site.
    writeFileSync(scip, gateScip([], { docs: { "src/p.rs": inP } }));
    writeFileSync(
      scipAll,
      gateScip(undefined, {
        helper: sym("b/helper()."),
        docs: {
          "src/x.rs": [
            [...at(extra, "a::helper()", "helper"), sym("a/helper()."), false],
          ],
          "src/p.rs": inP,
        },
      }),
    );
    const features = metadata();
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      scipAll,
      metadata: {
        ...features,
        packages: features.packages.map((pkg) => ({
          ...pkg,
          features: { x: [] },
        })),
      },
      refusesAll: `warning: virtual workspace\nerror: failed to download \`dep v1.0.0 (registry \`sparse+http://me:${LOGIN}@localhost/i/\`)\``,
      diagnostics:
        [3, 5]
          .map(
            (line) =>
              `at crate gates, file @ROOT@/src/p.rs: WeakWarning Ra("inactive-code", WeakWarning) from LineCol { line: ${line - 1}, col: 0 } to LineCol { line: ${line}, col: 24 }: code is inactive due to #[cfg] directives: windows is disabled\n`,
          )
          .join("") + "diagnostic scan complete\n",
    });
    // Not by itself: how many links wait is not known here.
    const off = await index(project, root, {
      environment: environment(tools),
      store: "features.sqlite",
      toolchainDirectory: "off",
    });
    // The state first, as above: a rare loaded run saw featureGated missing.
    assert.equal(off.state.state, "used", JSON.stringify(off.state));
    assert.deepEqual(off.state.featureGated, {
      files: 1,
      links: 0,
      setting: "graph.rustAllFeatures",
    });
    assert.equal(
      off.state.secondRun.refused,
      "failed to download `dep v1.0.0 (registry `sparse+http://localhost/i/`)`",
    );
    writeFileSync(
      join(root, "tools", "behaviour.json"),
      JSON.stringify({ ...tools, refusesAll: undefined }),
    );
    assert.equal(off.state.allFeatures, undefined);
    // From 200 links on, a second run may start by itself, or says why not.
    const view = (secondRun, more = {}, links = 200) =>
      secondRunView(
        {
          ...off.state,
          featureGated: { ...off.state.featureGated, links },
          secondRun,
        },
        { usableBytes: () => 9e9, leftFree: 2e9, running: false, ...more },
      );
    const peak = (gigabytes) => ({ peakBytes: gigabytes * 1e9 });
    const may = (expected, note, ...input) => {
      const { ready, note: said } = view(...input);
      assert.equal(ready, expected);
      assert.match(said, note);
    };
    may(true, /about 5\.4 GB .* ten minutes/, peak(2));
    may(true, /looking at them now/, peak(2), { running: true });
    may(false, /about 16 GB .* 9\.0 GB are free/, peak(11));
    may(false, /leave 7\.0 GB free/, peak(2), { leftFree: 7e9 });
    may(false, /not measured yet/, {});
    may(false, /no `dep`/, { refused: "no `dep`" });
    may(false, /1 GB left. It is not tried/, peak(2), { ended: "1 GB left" });
    // Only memory is worth another look.
    assert.equal(view(peak(11)).short, true);
    assert.equal(view({}).short, false);
    // What stands in the way of a folder below the root from outside is tried
    // again, but not for ever.
    const below = (had, more = {}) => {
      const failed = [{ dir: "a", reason: "no", had }];
      const nested = { answered: 1, waiting: [], failed, small: 0 };
      const { ready, short, note } = nestedRunView(
        { ...off.state, nested },
        { usableBytes: () => 1, leftFree: 2e9, running: false, ...more },
      );
      return [ready, short, /\(a: no; (.*?)[,)]/.exec(note)[1]];
    };
    const ended = "it was tried three times";
    assert.deepEqual(
      [below(0), below(0, { ended }), below(8e8)],
      [
        [true, false, "it is tried again"],
        [false, false, ended],
        [
          false,
          false,
          "it is not tried again until the Rust code or its tools change",
        ],
      ],
    );
    const crashed = { files: 1, state: "unavailable", reason: "it crashed" };
    assert.match(
      secondRunView({ ...off.state, allFeatures: crashed }, {}).note,
      /gave no answer: it crashed\. It is not tried again/,
    );
    // `false` is an answer already.
    assert.equal(view(peak(2), { setting: false }), undefined);
    assert.equal(view(peak(2), {}, 199), undefined);
    assert.equal(runs(tools), 1);
    const [gated] = off.links.filter(
      (l) => l.file === "src/x.rs" && l.targetName === "a::helper",
    );
    assert.equal(gated.data.toolchainOutcome, "none:feature-off");
    assert.equal(
      gated.data.featureGate,
      'feature="x"; "rustAllFeatures": true under graph answers it',
    );
    const every = {
      environment: environment(tools),
      store: "features.sqlite",
      rustAllFeatures: true,
    };
    // One pass a run, the default's answers first.
    const first = await index(project, root, every);
    assert.equal(first.state.state, "used", JSON.stringify(first.state));
    assert.deepEqual(first.state.allFeatures, { files: 1, state: "pending" });
    assert.match(
      first.links.find(
        (l) => l.file === "src/x.rs" && l.targetName === "a::helper",
      ).data.featureGate,
      /^feature="x"; waits for the toolchain's second run/,
    );
    assert.equal(runs(tools), 2);
    const dump = await index(project, root, every);
    assert.equal(dump.state.state, "used", JSON.stringify(dump.state));
    assert.deepEqual(dump.state.allFeatures, { files: 1, state: "used" });
    // Both passes are kept: unchanged inputs run rust-analyzer no more.
    assert.equal(runs(tools), 3);
    const again = await index(project, root, {
      environment: environment(tools),
      rustAllFeatures: true,
    });
    assert.equal(again.state.cached, true);
    assert.equal(runs(tools), 3);
    const [inX] = dump.links.filter(
      (l) => l.file === "src/x.rs" && l.targetName === "a::helper",
    );
    assert.match(inX.data.toolchain.configuration, /, all features,/);
    assert.equal(inX.data.featureGate, undefined);
    const [inCaller] = dump.links.filter(
      (l) => l.file === "src/p.rs" && l.kind === "calls",
    );
    assert.equal(inCaller.targetId, null);
    assert.equal(inCaller.data.toolchainOutcome, "withheld:switched-off");
    const [inLib] = dump.links.filter(
      (l) => l.file === "src/lib.rs" && l.targetName === "a::helper",
    );
    assert.match(inLib.data.toolchain.configuration, /, default features,/);
    const calls = goLinks(dump).sort((a, b) => a.range.start - b.range.start);
    assert.equal(calls[0].targetSymbol.name, "go");
    assert.match(calls[0].data.toolchain.configuration, /, all features,/);
    assert.match(calls[1].data.toolchain.configuration, /, default features,/);
  });
  // A skipped file no feature gates (test data no target compiles) does
  // not cost a second run: the pass would not index it either.
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, {
      ...GATES,
      "tests/ui/case.rs": "use gates::a;\n\nfn main() {\n    a::helper();\n}\n",
    });
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      scipAll: scip,
      metadata: metadata(),
    });
    const dump = await index(project, root, {
      environment: environment(tools),
    });
    assert.equal(dump.state.state, "used", JSON.stringify(dump.state));
    assert.equal(dump.state.allFeatures, undefined);
    assert.equal(runs(tools), 1);
  });
});

// ---------------------------------------------------------------- off is unchanged

test("graph answers report the Rust route's state beside Go's", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, GATES);
    // Trusted on this machine, with a local rust-analyzer path that does not exist.
    await initializeWorkspace(project, undefined, { trust: "trusted" });
    // The user's own answer file (C-44), outside the checkout.
    const file = trustFile();
    const answers = JSON.parse(readFileSync(file, "utf8"));
    answers.checkouts[realpathSync(project)].toolchain = {
      go: false,
      rust: join(root, "none", "rust-analyzer"),
    };
    writeFileSync(file, JSON.stringify(answers));
    const response = await executeGraph({ command: "index", root: project });
    assert.equal(response.trust, "trusted");
    assert.deepEqual(Object.keys(response.toolchain).sort(), [
      "rust",
      "setting",
    ]);
    assert.equal(response.toolchain.rust.state, "unavailable");
    assert.match(
      response.toolchain.rust.reason,
      /none\/rust-analyzer does not exist$/,
    );
    // A run that was killed left its copy of the project: an index with
    // nothing to do removes it, and keeps the rest.
    const warm = join(
      toolchainWorkDirectory(realpathSync(project)),
      "rust",
      `warm-${"0".repeat(32)}`,
    );
    mkdirSync(join(warm, "project", "src"), { recursive: true });
    await executeGraph({ command: "index", root: project });
    assert.deepEqual(readdirSync(warm), []);
  });
});

test("builds: the work of what can take another's place grows with what is asked, not with every place times every two conditions", () => {
  const feature = (i) => `feature="f${i}"`;
  const project = () => {
    const symbolFact = new Map();
    const importsByFile = new Map();
    const symbol = (id, kind, name, more) =>
      symbolFact.set(id, {
        ...{ id, kind, name, identity: name, file: "src/lib.rs", scope: "" },
        ...{ start: 0, end: 0, conditions: [], alternatives: [] },
        ...{ twiceTyped: [], fieldVersions: [], files: [], derives: [] },
        ...more,
      });
    const rest = { moduleChain: new Map(), written: new Map() };
    const facts = { symbolFact, importsByFile, macroUses: {}, ...rest };
    return { symbol, facts: { ...facts, gatedStatements: new Map() } };
  };
  /** Whether an item is another in builds where a cause of `swaps` holds. */
  const asks = (made, swaps) => {
    const place = { swaps, decides: () => false };
    return (id) =>
      exchanged(made, place, "src/lib.rs", id, undefined, "x", undefined, true);
  };
  const work = (run) => {
    const names = ["pairsFollowed", "pairsWalked", "causesJudged"];
    const now = () =>
      names.map((name) => graphWork.counts[`analyze.rust.${name}`] ?? 0);
    const before = now();
    run();
    return now().map((count, i) => count - before[i]);
  };

  // A name a `use` brings beside a glob's: another item in some build only
  // where the glob can be there without the `use`, which hides it.
  const beside = (own, glob) => {
    const { symbol, facts } = project();
    symbol("m", "module", "m");
    symbol("S", "struct", "Span", { scope: "m" });
    const use = { scope: "", targets: [], notTrait: false };
    facts.importsByFile.set("src/lib.rs", [
      { ...use, name: "Span", path: "clock::Span", conditions: own },
      { ...use, name: "*", glob: true, path: "self::m::*", conditions: glob },
    ]);
    return asks(exchanges(facts, new Map(), true), () => true)("S");
  };
  const [one, two] = [feature(1), feature(2)];
  assert.deepEqual(
    [
      beside([one], []),
      beside([one], [two]),
      beside([one], [one, two]),
      beside([], [two]),
    ],
    [true, true, false, false],
  );

  // The same, with each way that a second item of the name is written. `a::S`
  // derives the trait whose method `b::S` writes, and has no such item.
  const written = (code) => {
    const { symbol, facts } = project();
    for (const [name, more] of [
      ["a", { derives: ["Clone"] }],
      ["b", {}],
    ]) {
      symbol(name, "module", name);
      symbol(`${name}.S`, "struct", "S", { scope: name, ...more });
    }
    const [impl, own] = ["impl Clone for S", { scope: "b", owner: "S" }];
    symbol("b.impl", "impl", "impl", { scope: "b", identity: impl });
    symbol("b.clone", "method", "clone", {
      ...own,
      identity: `${impl}::clone`,
    });
    const use = (path, conditions = [], scope = "c") => {
      const name = path.split("::").at(-1);
      const targets = name === "S" ? [path.split("::").at(-2) + ".S"] : [];
      const glob = name === "*";
      return { scope, name, path, glob, conditions, targets, notTrait: false };
    };
    symbol("c", "module", "c");
    const { uses = [], macros = [], items = [], unknown } = code(use);
    for (const [id, more] of items)
      symbol(id, "module", id.split(".").at(-1), more);
    facts.importsByFile.set("src/lib.rs", uses);
    facts.macroUses["src/lib.rs"] = macros;
    // Where no value is known, any two conditions can take turns.
    const swaps = unknown ? () => true : swapsWith([one]);
    const place = { swaps, decides: () => false };
    return exchanged(
      ...[exchanges(facts, new Map()), place, "src/lib.rs", "b.clone"],
      ...[undefined, "clone", undefined, false],
    );
  };
  /** A place that is built with these conditions and without them. */
  const swapsWith = (on) => (cause) => {
    const has = (list, set) =>
      list.every((each) =>
        each.startsWith("not(")
          ? !set.includes(each.slice(4, -1))
          : set.includes(each),
      );
    return [on, []].some(
      (set, i, both) =>
        has(cause.gone, set) &&
        !(cause.gone.length && has(cause.gone, both[1 - i])) &&
        has(cause.comes, both[1 - i]) &&
        (cause.gone.length > 0 || !has(cause.comes, set)),
    );
  };
  const not = `not(${one})`;
  assert.deepEqual(
    [
      (use) => ({ uses: [use("crate::a::S", [not]), use("crate::b::*")] }),
      // Two by name: under the same condition they come and go together.
      ...[one, two].map((other) => (use) => ({
        uses: [use("a::S", [one]), use("b::S", [other])],
        unknown: true,
      })),
      (use) => ({ uses: [use("a::S", [one]), use("b::S", [not])] }),
      // `super` is the file's own module, with a `use` of its own.
      (use) => ({
        uses: [use("a::S", [], ""), use("super::*"), use("super::b::S", [one])],
      }),
      // Two globs of modules that have the name in one build each, and show it.
      ...[false, true].map((hidden) => (use) => ({
        items: [["g"], ["h"]],
        uses: [
          { ...use("a::S", [not], "g"), hidden },
          use("b::S", [one], "h"),
          use("crate::g::*"),
          use("crate::h::*"),
        ],
      })),
      // In a function, over what the module has in every build; the function's
      // own condition is none.
      ...[[], [one]].map((conditions) => (use) => ({
        items: [["c.f", { kind: "function", scope: "c", conditions }]],
        uses: [use("a::S"), use("crate::b::*", [one], "c::f")],
      })),
      // In a macro call, whatever is brought there under another name.
      ...["S", "Other"].map((name) => (use) => ({
        uses: [use("crate::b::*")],
        macros: [{ scope: "c", name, path: "crate::a::S", conditions: [not] }],
      })),
    ].map(written),
    [true, false, true, true, true, true, false, true, false, true, false],
  );

  // What a function of a macro call uses, or a text there says, is not used
  // around the call.
  const call = (text) =>
    macroUses([
      {
        path: "a.rs",
        text,
        result: {
          symbols: [],
          links: [
            { kind: "macros", targetName: "m", range: { start: 0, end: 1 } },
          ],
        },
      },
    ])["a.rs"]?.map(({ name }) => name);
  const inside = `#[cfg(${one})] use a::S;`;
  assert.deepEqual(
    [
      call(`m! { ${inside} }`),
      call(`m! { fn f() { ${inside} } mod n { ${inside} } }`),
      call(`m! { /* ${inside} */ g("; use a::S;"); }`),
      // Two conditions, and texts that hold a quote, a bracket or a comment.
      call(`m! { ${inside} #[cfg(not(${one}))] use b::S; }`),
      call(
        `m! { ${inside} #[doc = "t"] fn f<'a>() { ('"', '{'); } ${inside} }`,
      ),
      call(
        `m! { r#"a " { b"# /* a /* " */ } */ g("a \\" // {") // "\n ${inside} }`,
      ),
    ],
    [["S"], undefined, undefined, ["S", "S"], ["S", "S"], ["S"]],
  );
  // A variant is no type by its name, unless a glob names its enum.
  const variant = (...paths) => {
    const { symbol, facts } = project();
    symbol("V", "variant", "Text", { identity: "Value::Text" });
    symbol("W", "variant", "Text", { identity: "Other::Text" });
    for (const [id, condition] of [
      ["f", one],
      ["g", not],
    ])
      symbol(id, "function", "make", { type: "Text", conditions: [condition] });
    const glob = { scope: "", targets: [], conditions: [], notTrait: false };
    facts.importsByFile.set(
      "src/lib.rs",
      paths.map((path) => ({ ...glob, name: "*", glob: true, path })),
    );
    return asks(exchanges(facts, new Map(), true), () => true)("V");
  };
  assert.equal(variant("crate::m::*"), false);
  assert.equal(variant("crate::Value::*", "crate::Other::*"), true);
  // A type of the language is itself where the path says it.
  const { symbol, facts } = project();
  for (const [id, type, condition] of [
    ["f", "u128", one],
    ["g", "u64", not],
  ])
    symbol(id, "function", "make", { type, conditions: [condition] });
  const bytes = { unit: "core", symbol: "num::u128::from_le_bytes" };
  const primitives = exchanges(facts, new Map(), true);
  const place = { swaps: () => true, decides: () => false };
  assert.deepEqual(
    ["u128", undefined].map((head) =>
      exchanged(
        ...[primitives, place, "src/lib.rs", undefined, bytes],
        ...["from_le_bytes", undefined, true, head],
      ),
    ),
    [false, true],
  );

  // `size` functions with two versions, each leading to the same types: a
  // pair is followed once, however many conditions and places lead there.
  const types = (size) => {
    const { symbol, facts } = project();
    for (const which of ["A", "B"]) {
      const fields = Array.from({ length: size }, (_, i) => [
        `f${i}`,
        `${which}Part${i}`,
      ]);
      symbol(which, "struct", which, { fieldTypes: new Map(fields) });
      for (const [, name] of fields) symbol(name, "struct", name);
      for (let i = 0; i < size; i++)
        symbol(`${which}${i}`, "function", `make${i}`, {
          type: which,
          conditions: [which === "A" ? feature(i) : `not(${feature(i)})`],
        });
    }
    const made = exchanges(facts, new Map(), true);
    const always = asks(made, () => true);
    assert.deepEqual(["A", "APart1", "A1", "none"].map(always), [
      ...[true, true, true, false],
    ]);
    assert.equal(asks(made, () => false)("APart1"), false);
    const only = asks(made, ({ gone }) => gone.includes(feature(1)));
    assert.deepEqual(["A2", "APart1", "A1"].map(only), [false, true, true]);
  };
  for (const size of [20, 40])
    assert.equal(work(() => types(size))[0], 4 * size + 2);

  // `size` globs, each behind a feature of its own: every two are a cause, so
  // there are size² of them, and as many pairs. Each of `size` places asks
  // about one module, which `size` of the causes concern: size² in all, four
  // times as much at double the size. Every cause at every place is size³.
  const globs = (size) => {
    const { symbol, facts } = project();
    const uses = Array.from({ length: size }, (_, i) => {
      const conditions = [feature(i)];
      symbol(`m${i}`, "module", `gen_${i}`, { conditions });
      return {
        ...{ scope: "", name: "*", glob: true, conditions, targets: [] },
        ...{ path: `self::gen_${i}::*`, notTrait: false },
      };
    });
    facts.importsByFile.set("src/lib.rs", uses);
    const made = exchanges(facts, new Map(), true);
    for (let i = 0; i < size; i++) {
      const ask = asks(made, ({ gone }) => gone.includes(feature(i)));
      assert.equal(ask(`m${i}`), true);
      assert.equal(ask(`m${(i + 1) % size}`), false);
    }
  };
  const [small, large] = [20, 40].map((size) =>
    work(() => globs(size)).reduce((sum, count) => sum + count),
  );
  assert.ok(small > 20 * 20 && large < 4.5 * small, `${small}, then ${large}`);
});

describe("Rust toolchain route", { concurrency: true }, () => {
  for (const args of cases) nodeTest(...args);
});
