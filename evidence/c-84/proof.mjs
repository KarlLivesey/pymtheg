// Assertions over actual compiler output; no hypothetical graph credit.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
const { parseSymbol } = await import(
  pathToFileURL(join(process.cwd(), "dist/graph/languages/rust/scip.js"))
);
const work = process.argv[2];
const rows = JSON.parse(readFileSync(join(work, "controls-audit.rows.json")));
const cases = JSON.parse(
  readFileSync(join(work, "controls/controls-results.json")),
);
const row = (owner, name) => {
  const found = rows.filter((r) => r.owner === owner && r.name === name);
  assert.equal(found.length, 1);
  return found[0];
};
const assertions = [];
for (const method of ["iter", "len"]) {
  const concrete = row("slice_concrete", "x." + method),
    generic = row("slice_generic", "x." + method);
  for (const r of [concrete, generic]) {
    assert.equal(r.join, "unapplied:library-blanket");
    assert.equal(r.symbols.length, 1);
    assert.equal(r.insideOpaque, false);
    assert.equal(r.conditionalSet, false);
    const p = parseSymbol(r.symbols[0]);
    assert.deepEqual(p.path.slice(-3), ["impl", "[T]", method]);
    assert.equal(p.kinds.at(-1), "method");
    assert.equal(r.libraryPath, undefined);
  }
  assert.deepEqual(concrete.symbols, generic.symbols);
  assertions.push(
    "concrete and generic slice " +
      method +
      " share one inherent declaration, rejected only by owner normalization",
  );
}
assert.equal(row("slice_concrete", "x.get").join, "unapplied:library-blanket");
for (const [a, b, name] of [
  ["generic_dispatch", "dyn_dispatch", "x.len"],
  ["external_generic", "external_dyn", "x.run"],
]) {
  const generic = row(a, name),
    dynamic = row(b, name);
  assert.equal(generic.join, "none:trait-declaration");
  assert.equal(dynamic.join, "none:trait-declaration");
  assert.deepEqual(generic.symbols, dynamic.symbols);
  assertions.push(a + " and " + b + " remain trait declarations");
}
for (const method of ["is", "downcast_ref"]) {
  const r = row("any_inherent", "x." + method);
  assert.equal(r.join, "unapplied:library-blanket");
  const p = parseSymbol(r.symbols[0]);
  assert.deepEqual(p.path.slice(-3), ["impl", "dyn Any + 'static", method]);
  assert.equal(p.kinds.at(-2), "typeparam");
}
assertions.push(
  "dyn Any is/downcast_ref are inherent impl methods, distinct from virtual trait declarations",
);
const ac = row("array_concrete", "x.map"),
  ag = row("array_generic", "x.map");
assert.equal(ac.join, "unapplied:library-blanket");
assert.equal(ag.join, "unapplied:library-blanket");
assert.deepEqual(ac.symbols, ag.symbols);
assert.deepEqual(parseSymbol(ac.symbols[0]).path.slice(-3), [
  "impl",
  "[T; N]",
  "map",
]);
assertions.push(
  "concrete and generic array map share one inherent structural owner declaration",
);
const nominal = row("nominal_bare", "nominal::Thing.run"),
  blanket = row("blanket_bare", "blanket::Thing.run");
assert.deepEqual(
  parseSymbol(nominal.symbols[0]).path,
  parseSymbol(blanket.symbols[0]).path,
);
assert.deepEqual(
  parseSymbol(nominal.symbols[0]).kinds,
  parseSymbol(blanket.symbols[0]).kinds,
);
assert.equal(nominal.join, "unapplied:library-blanket");
assert.equal(blanket.join, "unapplied:library-blanket");
assertions.push(
  "nominal Thing and a shadowing generic Thing encode identical impl owner shapes; both remain withheld",
);
assert.equal(
  row("nominal_constructor", "nominal::Bag(1u8).run").join,
  "library",
);
assert.equal(
  row("nominal_constructor", "nominal::Bag(1u8).run").libraryPath,
  "<Bag as Probe>::run",
);
assert.equal(row("vector", "x.capacity").libraryPath, "vec::Vec::capacity");
assertions.push(
  "existing nominal type-constructor and Vec inherent offers still succeed",
);
const published = cases.runs[1].rows;
assert.equal(
  published.find(
    (r) => r.owner === "nominal_constructor" && r.name.endsWith(".run"),
  ).library[0].evidence,
  "toolchain-declaring-path",
);
assert.equal(
  published.find((r) => r.owner === "vector").library[0].evidence,
  "toolchain-declaring-path",
);
assert.equal(
  published.find((r) => r.owner === "text").library[0].symbol,
  "str::len",
);
assert.equal(
  published.find((r) => r.owner === "text").outcome,
  "library:kept-other-key",
);
assert.equal(cases.runs[1].cached, true);
assertions.push(
  "cold and cached warm compiler route used; concrete positives publish and source-only str identity keeps precedence",
);
const invalid = join(work, "controls/invalid-inherent.rs");
writeFileSync(invalid, "impl<T> T { pub fn invented(&self) {} }\n");
const negative = spawnSync(
  "rustc",
  ["--crate-type", "lib", "--crate-name", "invalid_inherent", invalid],
  { encoding: "utf8" },
);
assert.notEqual(negative.status, 0);
assert.match(negative.stderr, /E0118/);
assertions.push(
  "actual rustc rejects an inherent implementation on a generic parameter with E0118",
);
const sysroot = execFileSync("rustc", ["--print", "sysroot"], {
  encoding: "utf8",
}).trim();
const std = readFileSync(
  join(sysroot, "lib/rustlib/src/rust/library/core/src/slice/mod.rs"),
);
assert.match(std.toString(), /impl<T> \[T\]/);
const result = {
  scipSha256: cases.scipSha256,
  cargoCheck: cases.cargoCheck,
  cachedWarm: true,
  assertions,
  negativeGenericInherent: { status: negative.status, errorCode: "E0118" },
  sliceDeclarationSource: {
    file: "core/src/slice/mod.rs",
    sha256: createHash("sha256").update(std).digest("hex"),
    declaration: "impl<T> [T]",
  },
  tools: {
    rustc: execFileSync("rustc", ["--version"], { encoding: "utf8" }).trim(),
    cargo: execFileSync("cargo", ["--version"], { encoding: "utf8" }).trim(),
    rustAnalyzer: execFileSync("rust-analyzer", ["--version"], {
      encoding: "utf8",
    }).trim(),
  },
};
writeFileSync(join(work, "proof.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result));
