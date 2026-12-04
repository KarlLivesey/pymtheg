// SPDX-License-Identifier: MIT
// Qualified-call controls for the C-101 receipt (fixture-qualified/).
//
// node qualified-controls.mjs candidates <project> <out.jsonl>
//   One candidate per case: the whole written callee path in its `run`
//   function, offered the declaration a name-based join could choose.
// node qualified-controls.mjs check <details.jsonl>
//   Asserts the expected decision for every case.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const file = "src/lib.rs";
// case: [written path, offered module (or marker), offered fn, conditions,
//   declaring file when not src/lib.rs]
const cases = {
  plain: ["crate::left::chosen", "pub mod left {", "chosen"],
  imported: ["left::chosen", "pub mod left {", "chosen"],
  parent: ["super::helper", "pub mod parent {", "helper"],
  generic: ["crate::left::pick::<u32>", "pub mod left {", "pick"],
  alias: ["other::chosen", "pub mod left {", "chosen"],
  alias_mismatch: ["left::chosen", "pub mod left {", "chosen"],
  same_name: ["crate::right::chosen", "pub mod left {", "chosen"],
  same_name_matched: ["crate::right::chosen", "pub mod right {", "chosen"],
  shadowed: ["left::chosen", "pub mod left {", "chosen"],
  conditional: [
    "crate::gated::chosen",
    "pub mod gated {",
    "chosen",
    ['not(feature = "never")'],
  ],
  generated: ["crate::made::chosen", "macro_rules! make_module", "chosen"],
  associated: ["crate::Thing::make", "impl Thing {", "make"],
  trait_call: ["<crate::Thing as Maker>::make", "impl Maker for Thing", "make"],
  method_path: ["crate::Thing::read", "impl Thing {", "read"],
  variant: ["crate::Choice::One", null, null],
  library: ["::core::convert::identity", null, null],
  standard: ["crate::left::chosen", "pub mod left {", "chosen"],
  repeated: ["crate::left::chosen", "pub mod left {", "chosen"],
  cross_crate: ["helpers::shared", null, "shared", [], "helpers/src/lib.rs"],
  cross_generated: ["helpers::kept", null, "kept", [], "helpers/src/lib.rs"],
};
const expected = {
  plain: [],
  imported: [],
  parent: [],
  generic: [],
  alias: [],
  alias_mismatch: ["offer-target-mismatch"],
  same_name: ["offer-target-mismatch"],
  same_name_matched: [],
  shadowed: ["offer-target-mismatch"],
  conditional: ["conditional-declaration"],
  generated: ["target-generated"],
  associated: ["associated-call"],
  trait_call: ["qualified-self"],
  method_path: ["associated-call"],
  variant: ["constructor"],
  library: ["target-not-in-checkout"],
  standard: ["additional-macro"],
  repeated: ["additional-macro", "segment-not-unique"],
  cross_crate: [],
  cross_generated: ["target-definition-unproven"],
};
const [mode, ...args] = process.argv.slice(2);
if (mode === "candidates") {
  const [project, outPath] = args;
  const text = readFileSync(join(project, file), "utf8");
  const byte = (index) => Buffer.byteLength(text.slice(0, index));
  const out = Object.entries(cases).map(
    ([id, [written, marker, name, conditions, declaring]]) => {
      const module = text.search(
        new RegExp(`^pub mod ${id.replace(/_matched$/, "")} \\{`, "m"),
      );
      assert.ok(module >= 0, id);
      const fn = text.indexOf("fn run()", module);
      const call = text.indexOf(written, fn);
      assert.ok(call > fn, id);
      const offers = [];
      if (marker || declaring) {
        const other = declaring
          ? readFileSync(join(project, declaring), "utf8")
          : text;
        const declaration = other.indexOf(
          `fn ${name}`,
          marker ? other.indexOf(marker) : 0,
        );
        const ident = declaration + 3;
        const offset = (index) => Buffer.byteLength(other.slice(0, index));
        offers.push({
          file: declaring ?? file,
          name,
          kind: "function",
          byteStart: offset(ident),
          byteEnd: offset(ident + name.length),
          conditions: conditions ?? [],
        });
      }
      return {
        id,
        file,
        targetName: written,
        byteStart: byte(call),
        byteEnd: byte(call + written.length),
        owner: { name: "run", byteStart: byte(fn) },
        offers,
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
  for (const [id, reasons] of Object.entries(expected)) {
    const d = decisions.get(id);
    assert.ok(d, id);
    assert.equal(d.receipt, reasons.length === 0, `${id}: ${d.failures}`);
    for (const reason of reasons)
      assert.ok(d.failures.includes(reason), `${id}: ${reason}`);
    summary[id] = {
      receipt: d.receipt,
      failures: d.failures,
      aliased: d.aliased,
      compilerTarget: d.target ? `${d.target.crate}${d.target.path}` : null,
    };
  }
  assert.equal(summary.alias.aliased, true);
  console.log(JSON.stringify(summary, null, 2));
} else {
  throw new Error("use candidates or check");
}
