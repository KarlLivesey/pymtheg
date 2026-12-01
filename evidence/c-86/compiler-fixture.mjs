// Actual pinned compiler route; controlled source fixtures, no product changes.
import assert from "node:assert/strict";
import {
  mkdirSync,
  writeFileSync,
  readdirSync,
  readFileSync,
  copyFileSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
const load = (p) => import(pathToFileURL(join(process.cwd(), "dist", p)));
const { indexProject, LanguageRegistry, SqliteGraphStore } =
  await load("graph/index.js");
const { default: rust } = await load("graph/languages/rust/index.js");
const work = process.argv[2],
  app = join(work, "checkout");
const sources = {
  "nominal/Cargo.toml":
    '[package]\nname="nominal"\nversion="0.1.0"\nedition="2021"\n',
  "nominal/src/lib.rs":
    "pub struct Thing; pub struct Bag<T>(pub T); pub trait Probe { fn run(&self) -> usize; } impl Probe for Thing { fn run(&self) -> usize { 1 } } impl<T> Probe for Bag<T> { fn run(&self) -> usize { 2 } }\n",
  "blanket/Cargo.toml":
    '[package]\nname="blanket"\nversion="0.1.0"\nedition="2021"\n',
  "blanket/src/lib.rs":
    "pub struct Thing; pub trait Probe { fn run(&self) -> usize; } impl<Thing> Probe for Thing { fn run(&self) -> usize { 3 } }\n",
  "checkout/Cargo.toml":
    '[package]\nname="controls"\nversion="0.1.0"\nedition="2021"\n[dependencies]\nnominal={path="../nominal"}\nblanket={path="../blanket"}\n',
  "checkout/src/lib.rs": `pub fn slice_concrete(x: &[u8]) { let _ = x.iter(); let _ = x.len(); let _ = x.get(0); }
pub fn slice_generic<T>(x: &[T]) { let _ = x.iter(); let _ = x.len(); }
pub fn vector<T>(x: &Vec<T>) { let _ = x.capacity(); }
pub fn text(x: &str) { let _ = x.len(); }
pub trait HasLen { fn len(&self) -> usize; }
pub fn generic_dispatch<T: HasLen>(x: &T) { let _ = x.len(); }
pub fn dyn_dispatch(x: &dyn HasLen) { let _ = x.len(); }
pub fn nominal_bare() { use nominal::Probe; let _ = nominal::Thing.run(); }
pub fn nominal_constructor() { use nominal::Probe; let _ = nominal::Bag(1u8).run(); }
pub fn blanket_bare() { use blanket::Probe; let _ = blanket::Thing.run(); }
pub fn external_generic<T: nominal::Probe>(x: &T) { let _ = x.run(); }
pub fn external_dyn(x: &dyn nominal::Probe) { let _ = x.run(); }
pub fn blanket_std(x: &String) { let _ = x.to_string(); }
pub fn any_inherent(x: &dyn std::any::Any) { let _ = x.is::<u8>(); let _ = x.downcast_ref::<u8>(); }
pub fn array_concrete(x: [u8; 4]) { let _ = x.map(|v| v); }
pub fn array_generic<T, const N: usize>(x: [T; N]) { let _ = x.map(|v| v); }
`,
};
for (const [path, text] of Object.entries(sources)) {
  const p = join(work, path);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
}
execFileSync("cargo", ["check", "--offline"], {
  cwd: app,
  stdio: ["ignore", "pipe", "pipe"],
});
mkdirSync(join(app, ".pymtheg/rebuildable"), { recursive: true });
const store = new SqliteGraphStore(
  join(app, ".pymtheg/rebuildable/graph.sqlite"),
  "c84-controls",
);
const runs = [];
for (const phase of ["cold", "warm"]) {
  const report = await indexProject(app, new LanguageRegistry([rust]), store, {
    toolchains: { rust: true },
    toolchainDirectory: join(work, "toolchain"),
    environment: process.env,
    signal: new AbortController().signal,
  });
  assert.deepEqual(
    [...report.errors, ...report.analysisErrors, ...report.resolutionErrors],
    [],
  );
  const available = report.toolchains.find(
    (t) => t.note.status === "available",
  )?.note;
  assert.ok(available, "actual compiler route must provide verified facts");
  assert.deepEqual(available.partial ?? [], []);
  writeFileSync(join(work, phase + "-rows.json"), JSON.stringify(store.moduleLinks("rust")));
  const symbols = new Map(store.findSymbols().map((s) => [s.id, s]));
  const rows = store
    .moduleLinks("rust")
    .filter((l) => l.kind === "calls")
    .map((l) => ({
      file: l.file,
      owner: symbols.get(l.sourceId)?.identity,
      name: l.targetName,
      range: l.range,
      resolution: l.resolution,
      library: l.libraries?.map(({ unit, symbol, evidence }) => ({
        unit,
        symbol,
        evidence,
      })),
      outcome: l.data?.toolchainOutcome,
      uncertainty: l.data?.uncertainty,
    }));
  runs.push({ phase, cached: available.cached, rows });
}
store.close();
function search(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? search(join(dir, e.name)) : [join(dir, e.name)],
  );
}
const scip = search(join(work, "toolchain")).find((p) => p.endsWith(".scip"));
const digest = createHash("sha256").update(readFileSync(scip)).digest("hex");
copyFileSync(scip, join(work, "control.scip"));
copyFileSync(scip.replace(/scip$/, "json"), join(work, "control.json"));
writeFileSync(
  join(work, "controls-results.json"),
  JSON.stringify({ cargoCheck: "passed", scipSha256: digest, runs }, null, 2),
);
console.log(
  JSON.stringify({
    cargoCheck: "passed",
    scipSha256: digest,
    cached: runs[1].cached,
    rows: runs[1].rows,
  }),
);
