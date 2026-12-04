// SPDX-License-Identifier: MIT
// Expansion-stack controls for the C-101 receipt (fixture/ in this folder).
//
// node stack-controls.mjs candidates <project> <out.jsonl>
//   One candidate per case module: the first written `chosen` token in its
//   `run` function, offered the checkout declaration `left::chosen`.
// node stack-controls.mjs check <details.jsonl>
//   Asserts the expected receipt decision for every case.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const expected = {
  native: { tier: "plain" },
  standard: { tier: "standard-macro-stack" },
  stacked: { includes: ["owner-expansion-stack"] },
  wrapped: { includes: ["owner-expansion-stack"] },
  module: { includes: ["owner-expansion-stack"] },
  bang: { includes: ["non-standard-macro-in-stack"] },
  rules: { includes: ["non-standard-macro-in-stack"] },
  repeated: { includes: ["token-not-unique", "non-standard-macro-in-stack"] },
  excluded: { includes: ["token-absent-from-hir"] },
};
const [mode, ...args] = process.argv.slice(2);
if (mode === "candidates") {
  const [project, outPath] = args;
  const file = "cases/src/lib.rs";
  const text = readFileSync(join(project, file), "utf8");
  const byte = (index) => Buffer.byteLength(text.slice(0, index));
  const declaration = text.indexOf("pub fn chosen");
  const ident = text.indexOf("chosen", declaration);
  const out = Object.keys(expected).map((name) => {
    const module = text.search(new RegExp(`^pub mod ${name} \\{`, "m"));
    assert.ok(module >= 0, name);
    const fn = text.indexOf("fn run()", module);
    const call = text.indexOf("chosen()", fn);
    return {
      id: name,
      file,
      targetName: "chosen",
      byteStart: byte(call),
      byteEnd: byte(call + "chosen".length),
      owner: { name: "run", byteStart: byte(fn) },
      offers: [
        {
          file,
          name: "chosen",
          byteStart: byte(ident),
          byteEnd: byte(ident + "chosen".length),
        },
      ],
    };
  });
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
  for (const [name, want] of Object.entries(expected)) {
    const d = decisions.get(name);
    assert.ok(d, name);
    assert.equal(d.tier, want.tier ?? null, name);
    if (want.tier) assert.deepEqual(d.failures, [], name);
    for (const reason of want.includes ?? [])
      assert.ok(d.failures.includes(reason), `${name}: ${reason}`);
    summary[name] = {
      tier: d.tier,
      failures: d.failures,
      stack: d.stack,
      compilerTarget: d.target ? `${d.target.crate}${d.target.path}` : null,
    };
  }
  console.log(JSON.stringify(summary, null, 2));
} else {
  throw new Error("use candidates or check");
}
