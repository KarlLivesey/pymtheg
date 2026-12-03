// SPDX-License-Identifier: MIT
import "./isolated-config.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSymbol } from "../dist/graph/languages/rust/scip.js";
import {
  libraryPath,
  joinScip,
} from "../dist/graph/languages/rust/toolchain-join.js";
import { verifiedStandardImpls } from "../dist/graph/languages/rust/toolchain.js";
const symbol = (crate, tail) =>
  `rust-analyzer cargo ${crate} ${["core", "alloc"].includes(crate) ? "https://github.com/rust-lang/rust/library/" + crate : "version"} ${tail}`;

test("C-86: exact core and alloc inherent slice methods retain declaring owners", () => {
  for (const crate of ["core", "alloc"])
    for (const method of ["iter", "len", "get", "to_vec"])
      assert.equal(
        libraryPath(
          parseSymbol(symbol(crate, `slice/impl#[\`[T]\`]${method}().`)),
        ),
        `slice::[T]::${method}`,
      );
});

test("C-86: slice-like positional, package, type and trait forms remain unnameable", () => {
  const tails = [
    "slice/impl#[`[U]`]iter().",
    "slice/impl#[`[u8]`]iter().",
    "slice/impl#[`[T; N]`]map().",
    "slice/impl#[`&[T]`]iter().",
    "slice/impl#[`*const T`]read().",
    "slice/impl#[`dyn Any`]is().",
    "other/impl#[`[T]`]iter().",
    "slice/nested/impl#[`[T]`]iter().",
    "slice/impl#[`[T]`][Clone]clone().",
    "slice/impl#[`[T]`]Item#",
    "slice/impl#[`[T]`]field.",
    "slice/impl#[`[T]`]iter().extra().",
  ];
  for (const tail of tails)
    assert.equal(
      libraryPath(parseSymbol(symbol("core", tail))),
      undefined,
      tail,
    );
  assert.equal(
    libraryPath(
      parseSymbol("rust-analyzer cargo core 1.0.0 slice/impl#[`[T]`]iter()."),
    ),
    undefined,
  );
  const good = parseSymbol(symbol("core", "slice/impl#[`[T]`]iter()."));
  assert.equal(
    libraryPath({ ...good, kinds: [...good.kinds, "type"] }),
    undefined,
  );
  for (const crate of ["std", "test", "fake", "core-lookalike"])
    assert.equal(
      libraryPath(parseSymbol(symbol(crate, "slice/impl#[`[T]`]iter()."))),
      undefined,
      crate,
    );
  for (const self of ["T", "Thing", "File", "String"])
    assert.equal(
      libraryPath(
        parseSymbol(symbol("core", `slice/impl#[${self}][Clone]clone().`)),
      ),
      undefined,
    );
});

test("C-86: existing nominal constructor paths stay distinct", () => {
  assert.equal(
    libraryPath(
      parseSymbol(symbol("alloc", "vec/impl#[`Vec<T, A>`]capacity().")),
    ),
    "vec::Vec::capacity",
  );
  assert.equal(
    libraryPath(parseSymbol(symbol("nominal", "impl#[`Bag<T>`][Probe]run()."))),
    "<Bag as Probe>::run",
  );
});

test("C-86: production join rejects incomplete slice descriptors without changing legacy nominal decoding", () => {
  const text = "fn caller(x: &[u8]) { x.iter(); }";
  const start = text.indexOf("iter");
  const files = [
    {
      path: "src/lib.rs",
      text,
      symbolIds: ["caller"],
      result: {
        status: "clean",
        diagnostics: [],
        symbols: [
          {
            key: "caller",
            name: "caller",
            kind: "function",
            range: { start: 0, end: text.length },
          },
        ],
        links: [
          {
            sourceKey: "caller",
            kind: "calls",
            targetName: "x.iter",
            range: { start: start - 2, end: start + 4 },
          },
        ],
      },
    },
  ];
  const run = (tail) =>
    joinScip(
      [
        {
          path: "src/lib.rs",
          occurrences: [
            {
              range: [0, start, 0, start + 4],
              symbol: symbol("core", tail),
              roles: 0,
            },
          ],
        },
      ],
      files,
      { procMacroPackages: [] },
      true,
    );
  const malformed = ["slice/impl#[`[T]`]iter(", "slice/impl#[`[T]`]iter().["];
  assert.deepEqual(
    malformed.map(
      (tail) => run(tail).libraryAnswers.get("src/lib.rs")?.size ?? 0,
    ),
    [0, 0],
  );
  for (const tail of malformed)
    assert.equal(
      libraryPath(parseSymbol(symbol("core", tail))),
      undefined,
      tail,
    );
  for (const tail of [
    "slice/impl#[`[T]`]iter(().",
    "slice/impl#[`[T]`]iter().`",
  ])
    assert.equal(
      libraryPath(parseSymbol(symbol("core", tail))),
      undefined,
      tail,
    );
  const good = run("slice/impl#[`[T]`]iter().");
  assert.equal(
    good.libraryAnswers.get("src/lib.rs").get(0).symbol,
    "slice::[T]::iter",
  );
  // Completeness is an additional requirement only for the new structural case.
  for (const tail of [
    "vec/impl#[`Vec<T, A>`]iter(",
    "vec/impl#[`Vec<T, A>`]iter().[",
  ])
    assert.equal(
      libraryPath(parseSymbol(symbol("core", tail))),
      "vec::Vec::iter",
    );
});

const haveTools = ["rustc", "cargo", "rust-analyzer"].every(
  (tool) => spawnSync(tool, ["--version"], { stdio: "ignore" }).status === 0,
);
test(
  "C-86: pinned compiler slices publish cold and warm while generic/dispatch controls stay open",
  { skip: !haveTools },
  async (t) => {
    const work = await mkdtemp(join(tmpdir(), "pym-slice-owners-"));
    t.after(() => rm(work, { recursive: true, force: true }));
    execFileSync(
      process.execPath,
      [
        fileURLToPath(
          new URL("../evidence/c-86/compiler-fixture.mjs", import.meta.url),
        ),
        work,
      ],
      { encoding: "utf8", maxBuffer: 2 * 1024 * 1024 },
    );
    const result = JSON.parse(
      await readFile(join(work, "controls-results.json"), "utf8"),
    );
    assert.equal(result.cargoCheck, "passed");
    assert.equal(result.runs[1].cached, true);
    assert.deepEqual(result.runs[1].rows, result.runs[0].rows);
    for (const owner of ["slice_concrete", "slice_generic"])
      for (const row of result.runs[1].rows.filter((r) => r.owner === owner)) {
        assert.equal(row.resolution, "library");
        assert.equal(row.library[0].unit, "core");
        assert.equal(
          row.library[0].symbol,
          "slice::[T]::" + row.name.split(".").at(-1),
        );
      }
    for (const owner of [
      "generic_dispatch",
      "dyn_dispatch",
      "external_generic",
      "external_dyn",
      "nominal_bare",
      "blanket_bare",
      "array_concrete",
      "array_generic",
      "any_inherent",
    ])
      for (const row of result.runs[1].rows.filter((r) => r.owner === owner))
        assert.equal(row.resolution, "unresolved", owner);
    const probe = (tool, ...args) =>
      execFileSync(tool, args, { encoding: "utf8" }).trim();
    const verified = await verifiedStandardImpls({
      sysroot: probe("rustc", "--print", "sysroot"),
      identity: probe("rustc", "-vV"),
      analyzerVersion: probe("rust-analyzer", "--version"),
    });
    const blanket = result.runs[1].rows.find((r) => r.owner === "blanket_std");
    assert.ok(blanket);
    const toString = "string::<T as ToString>::to_string";
    if (
      verified.methods.has(
        symbol("alloc", "string/impl#[T][ToString]to_string()."),
      )
    ) {
      assert.equal(blanket.resolution, "library");
      assert.deepEqual(blanket.library, [
        {
          unit: "alloc",
          symbol: toString,
          evidence: "toolchain-declaring-path",
        },
      ]);
    } else {
      assert.equal(blanket.resolution, "unresolved");
    }
    const cold = JSON.parse(
        await readFile(join(work, "cold-rows.json"), "utf8"),
      ),
      warm = new Map(
        JSON.parse(await readFile(join(work, "warm-rows.json"), "utf8")).map(
          (r) => [r.id, r],
        ),
      );
    const slices = cold.filter((r) =>
      r.libraries?.some((l) => l.symbol?.startsWith("slice::[T]::")),
    );
    assert.equal(slices.length, 5);
    for (const row of slices) {
      assert.deepEqual(warm.get(row.id), row);
      if (row.targetName === "x.iter" || row.targetName === "x.len") {
        assert.equal(row.libraries[0].evidence, "declaring-owner");
        continue;
      }
      assert.equal(row.targetName, "x.get");
      assert.equal(row.libraries[0].evidence, "toolchain-declaring-path");
      assert.equal(
        row.data.toolchainLibrary.routeOff.uncertainty,
        "receiver-type-unverified",
      );
      assert.equal(row.data.toolchainLibrary.routeOff.blocked, true);
      assert.equal(row.data.blocked, undefined);
    }
  },
);
