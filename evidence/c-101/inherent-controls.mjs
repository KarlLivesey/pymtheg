// SPDX-License-Identifier: MIT
// Inherent associated-call controls for the C-101 receipt
// (fixture-inherent/).
//
// node inherent-controls.mjs candidates <project> <out.jsonl>
//   One candidate per case: the whole written callee path, offered the
//   declarations a name-based join could choose.
// node inherent-controls.mjs check <details.jsonl>
//   Asserts the expected class and decision for every case.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const file = "src/lib.rs";
const helpers = "helpers/src/lib.rs";
// case: [module, written path, owner fn, offers as [marker, fn, conditions,
//   file]]
const cases = {
  concrete: [
    "concrete",
    "crate::Thing::make",
    "run",
    [["impl Thing {", "make"]],
  ],
  imported: ["imported", "Thing::make", "run", [["impl Thing {", "make"]]],
  namesake: [
    "namesake",
    "Thing::shared",
    "run",
    [["impl Named for Thing", "shared"]],
  ],
  namesake_matched: [
    "namesake",
    "Thing::shared",
    "run",
    [["impl Thing {", "shared"]],
  ],
  trait_only: [
    "trait_only",
    "Other::shared",
    "run",
    [["impl Named for Other", "shared"]],
  ],
  trait_qualified: [
    "trait_qualified",
    "<Thing as Named>::shared",
    "run",
    [["impl Named for Thing", "shared"]],
  ],
  trait_path: [
    "trait_path",
    "Named::describe",
    "run",
    [["pub trait Named", "describe"]],
  ],
  generic_receiver: [
    "generic_receiver",
    "T::shared",
    "pick",
    [["pub trait Named", "shared"]],
  ],
  generic_impl: [
    "generic_impl",
    "Wrapper::new",
    "run",
    [["impl<T: Default> Wrapper<T>", "new"]],
  ],
  written_arguments: [
    "written_arguments",
    "Wrapper::<u32>::new",
    "run",
    [["impl<T: Default> Wrapper<T>", "new"]],
  ],
  alias: ["alias", "Alias::make", "run", [["impl Thing {", "make"]]],
  generated: [
    "generated",
    "Thing::made",
    "run",
    [["macro_rules! make_impl", "made"]],
  ],
  conditional: [
    "conditional",
    "Thing::gated",
    "run",
    [['#[cfg(not(feature = "never"))]', "gated", ['not(feature = "never")']]],
  ],
  conditional_two: [
    "conditional",
    "Thing::gated",
    "run",
    [
      ['#[cfg(not(feature = "never"))]', "gated", ['not(feature = "never")']],
      ['#[cfg(feature = "never")]', "gated", ['feature = "never"']],
    ],
  ],
  absent: ["imported", "Thing::make", "run", []],
  standard: ["standard", "Thing::make", "run", [["impl Thing {", "make"]]],
  repeated: ["repeated", "Thing::make", "run", [["impl Thing {", "make"]]],
  cross_crate: [
    "cross_crate",
    "helpers::Helper::build",
    "run",
    [["impl Helper {", "build", [], helpers]],
  ],
  cross_generated: [
    "cross_generated",
    "helpers::Helper::kept",
    "run",
    [["#[helpers_macros::keep]", "kept", [], helpers]],
  ],
};
// Expected: compiler class (null: not a type-relative call) and failures.
const expected = {
  concrete: ["concrete inherent", []],
  imported: ["concrete inherent", []],
  namesake: ["concrete inherent", ["anchor-mismatch"]],
  namesake_matched: ["concrete inherent", []],
  trait_only: ["trait selection", ["not-concrete-inherent"]],
  trait_qualified: [null],
  trait_path: [null],
  generic_receiver: ["trait selection", ["not-concrete-inherent"]],
  generic_impl: ["concrete inherent", []],
  written_arguments: ["concrete inherent", ["written-type-arguments"]],
  alias: ["inherent, through a type alias", ["not-concrete-inherent"]],
  generated: ["concrete inherent", ["target-generated"]],
  conditional: ["concrete inherent", ["cfg-alternative"]],
  conditional_two: ["concrete inherent", ["anchor-ambiguous"]],
  absent: ["concrete inherent", ["anchor-absent"]],
  standard: ["concrete inherent", ["additional-macro"]],
  repeated: ["concrete inherent", ["segment-not-unique", "additional-macro"]],
  cross_crate: ["concrete inherent", []],
  cross_generated: ["concrete inherent", ["target-definition-unproven"]],
};
const [mode, ...args] = process.argv.slice(2);
if (mode === "candidates") {
  const [project, outPath] = args;
  const texts = new Map();
  const read = (name) => {
    if (!texts.has(name))
      texts.set(name, readFileSync(join(project, name), "utf8"));
    return texts.get(name);
  };
  const text = read(file);
  const byte = (source, index) => Buffer.byteLength(source.slice(0, index));
  const out = Object.entries(cases).map(
    ([id, [module, written, ownerName, offers]]) => {
      const start = text.search(new RegExp(`^pub mod ${module} \\{`, "m"));
      assert.ok(start >= 0, id);
      const fn = text.indexOf(`fn ${ownerName}`, start);
      const call = text.indexOf(written, fn);
      assert.ok(call > fn, id);
      return {
        id,
        file,
        targetName: written,
        byteStart: byte(text, call),
        byteEnd: byte(text, call + written.length),
        owner: { name: ownerName, byteStart: byte(text, fn) },
        offers: offers.map(([marker, name, conditions, declaring]) => {
          const source = read(declaring ?? file);
          const at = source.indexOf(marker);
          assert.ok(at >= 0, `${id}: ${marker}`);
          const ident = source.indexOf(`fn ${name}`, at) + 3;
          return {
            file: declaring ?? file,
            name,
            kind: "method",
            byteStart: byte(source, ident),
            byteEnd: byte(source, ident + name.length),
            conditions: conditions ?? [],
          };
        }),
      };
    },
  );
  writeFileSync(outPath, out.map((c) => JSON.stringify(c)).join("\n") + "\n");
} else if (mode === "check") {
  const decisions = new Map(
    readFileSync(args[0], "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .map((d) => [d.candidate, d]),
  );
  const summary = {};
  for (const [id, [cls, reasons]] of Object.entries(expected)) {
    const d = decisions.get(id);
    if (cls === null) {
      assert.equal(d, undefined, id);
      summary[id] = { class: "not a type-relative call", receipt: false };
      continue;
    }
    assert.ok(d, id);
    assert.equal(d.class, cls, id);
    assert.equal(d.receipt, reasons.length === 0, `${id}: ${d.failures}`);
    for (const reason of reasons)
      assert.ok(d.failures.includes(reason), `${id}: ${reason}`);
    summary[id] = {
      class: d.class,
      receipt: d.receipt,
      failures: d.failures,
      genericImpl: d.genericImpl,
      compilerTarget: d.target ? `${d.target.crate}${d.target.path}` : null,
    };
  }
  console.log(JSON.stringify(summary, null, 2));
} else {
  throw new Error("use candidates or check");
}
