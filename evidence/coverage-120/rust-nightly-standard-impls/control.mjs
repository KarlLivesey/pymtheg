// SPDX-License-Identifier: MIT
// Run with the pinned nightly executables first on PATH.
// Usage: node control.mjs BASE_BUILD CANDIDATE_BUILD SCRATCH
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const [beforeBuild, afterBuild, scratch] = process.argv.slice(2);
const probe = (tool, ...args) =>
  execFileSync(tool, args, { encoding: "utf8" }).trim();
const analyzerVersion = probe("rust-analyzer", "--version");
const identity = probe("rustc", "-vV");
const sysroot = probe("rustc", "--print", "sysroot");
assert.equal(
  analyzerVersion,
  "rust-analyzer 1.98.0-nightly (23a3312 2026-05-23)",
);
assert.match(
  identity,
  /^commit-hash: 23a3312d92a1c4ba0373f1e25277be20ba8bb28c$/m,
);

const load = (build, module) =>
  import(pathToFileURL(join(build, "dist", module)));
const source = `
pub fn via_into(value: u16) -> u32 { value.into() }
pub fn via_to_string(value: &String) -> String { value.to_string() }
pub fn via_clone(value: &String) -> String { value.clone() }
pub fn via_to_owned(value: &str) -> String { value.to_owned() }
pub trait Custom { fn to_owned(&self) -> u32; }
pub fn dynamic(value: &dyn Custom) -> u32 { value.to_owned() }
`;
const expected = new Map([
  ["via_into", "convert::<T as Into<U>>::into"],
  ["via_to_string", "string::<T as ToString>::to_string"],
  ["via_clone", "<string::String as Clone>::clone"],
  ["via_to_owned", "str::<str as ToOwned>::to_owned"],
]);
async function index(build, name) {
  const { indexProject, LanguageRegistry, SqliteGraphStore } = await load(
    build,
    "graph/index.js",
  );
  const { default: rust } = await load(build, "graph/languages/rust/index.js");
  const work = join(scratch, name);
  const root = join(work, "checkout");
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(
    join(root, "Cargo.toml"),
    '[package]\nname="stdlib-impl-control"\nversion="0.1.0"\nedition="2021"\n',
  );
  await writeFile(join(root, "src/lib.rs"), source);
  execFileSync("cargo", ["check", "--offline", "--all-targets"], { cwd: root });
  const store = new SqliteGraphStore(join(work, "graph.sqlite"), "control");
  const answers = [];
  try {
    for (const phase of ["cold", "warm"]) {
      const report = await indexProject(
        root,
        new LanguageRegistry([rust]),
        store,
        {
          toolchains: { rust: true },
          toolchainDirectory: join(work, "toolchain"),
          environment: process.env,
        },
      );
      assert.deepEqual(
        [
          ...report.errors,
          ...report.analysisErrors,
          ...report.resolutionErrors,
        ],
        [],
      );
      const route = report.toolchains.find(
        ({ note }) => note.status === "available",
      )?.note;
      assert.ok(route, name + " " + phase);
      assert.deepEqual(route.partial ?? [], []);
      assert.equal(route.cached, phase === "warm");
      const symbols = new Map(
        store.findSymbols().map((symbol) => [symbol.id, symbol.identity]),
      );
      const rows = store
        .moduleLinks("rust")
        .filter((link) => link.kind === "calls")
        .map((link) => [
          symbols.get(link.sourceId),
          link.resolution,
          link.libraries?.[0]?.symbol ?? null,
        ]);
      answers.push(rows);
    }
  } finally {
    store.close();
  }
  assert.deepEqual(answers[0], answers[1]);
  return Object.fromEntries(
    answers[1].map(([owner, ...result]) => [owner, result]),
  );
}
const before = await index(beforeBuild, "before");
const after = await index(afterBuild, "after");
for (const [owner, target] of expected)
  assert.deepEqual(after[owner], ["library", target]);
for (const [owner, prior] of Object.entries(before))
  if (prior[0] === "library" || prior[0] === "resolved" || owner === "dynamic")
    assert.deepEqual(after[owner], prior);
assert.deepEqual(after.dynamic, ["unresolved", null]);

const { verifiedStandardImpls } = await load(
  afterBuild,
  "graph/languages/rust/toolchain.js",
);
const standard = await verifiedStandardImpls({
  sysroot,
  identity,
  analyzerVersion,
});
assert.equal(standard.methods.size, 4);
const wrongAnalyzer = await verifiedStandardImpls({
  sysroot,
  identity,
  analyzerVersion: "different",
});
assert.equal(wrongAnalyzer.methods.size, 0);
const controlSysroot = join(scratch, "sysroot");
const relativeSource = "lib/rustlib/src/rust/library/";
const changed = join(controlSysroot, relativeSource, "alloc/src/str.rs");
const unchanged = join(
  controlSysroot,
  relativeSource,
  "core/src/convert/mod.rs",
);
await mkdir(dirname(changed), { recursive: true });
await mkdir(dirname(unchanged), { recursive: true });
await writeFile(changed, "modified declaration source");
await writeFile(
  unchanged,
  await readFile(join(sysroot, relativeSource, "core/src/convert/mod.rs")),
);
const partial = await verifiedStandardImpls({
  sysroot: controlSysroot,
  identity,
  analyzerVersion,
});
assert.deepEqual([...partial.methods.values()], [expected.get("via_into")]);

console.log(
  JSON.stringify({
    analyzerVersion,
    before,
    after,
    wrongAnalyzerAccepted: false,
    changedSourceAccepted: false,
  }),
);
