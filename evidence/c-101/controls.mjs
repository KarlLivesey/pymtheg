// SPDX-License-Identifier: MIT
// C-83 fixture controls for the C-101 receipt.
//
// node controls.mjs candidates <project> <index.scip> <out.jsonl>
//   Writes one candidate per control: the written `chosen` token in its
//   `run` function, offered the declaration named by the exact SCIP
//   occurrence at that token, as the Arrow graph offers a checkout target.
// node controls.mjs check <details.jsonl> <facts.json> <expanded,hygiene.txt>
//   Asserts the expected receipt decision for every control, and compares
//   the driver's macro identities with the unstable hygiene dump's labels.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseSymbol, readScip } from "../../dist/graph/languages/rust/scip.js";

const controls = [
  "retained",
  "rebound",
  "removed",
  "rewritten",
  "duplicated",
  "native",
  "shadowed",
];
const [mode, ...args] = process.argv.slice(2);

if (mode === "candidates") {
  const [project, scipPath, outPath] = args;
  const file = "probe/src/lib.rs";
  const text = readFileSync(join(project, file), "utf8");
  const lines = text.split("\n");
  const lineStart = (line) =>
    Buffer.byteLength(lines.slice(0, line).join("\n")) + (line ? 1 : 0);
  const [doc] = readScip(readFileSync(scipPath)).filter((d) => d.path === file);
  const definitions = new Map();
  for (const { range, roles, symbol } of doc.occurrences)
    if (roles & 1) definitions.set(symbol, range);
  const out = controls.map((name) => {
    const start = lines.findIndex((l) => l.startsWith(`pub mod ${name} `));
    const line = lines.findIndex(
      (l, i) => i > start && /fn run\(\).*\bchosen\(\)/.test(l),
    );
    const column = lines[line].indexOf("chosen()");
    const byteStart = lineStart(line) + column;
    const exact = doc.occurrences.filter(
      ({ range, roles }) =>
        !(roles & 1) &&
        range[0] === line &&
        range[1] === column &&
        range[3] === column + "chosen".length,
    );
    assert.equal(exact.length, 1, name);
    const declared = definitions.get(exact[0].symbol);
    const parsed = parseSymbol(exact[0].symbol);
    return {
      id: name,
      file,
      targetName: "chosen",
      byteStart,
      byteEnd: byteStart + "chosen".length,
      owner: {
        name: "run",
        byteStart:
          lineStart(line) + lines[line].length - lines[line].trimStart().length,
      },
      offers: [
        {
          file,
          name: parsed.path.at(-1),
          scipTarget: parsed.path.join("::"),
          byteStart: lineStart(declared[0]) + declared[1],
          byteEnd: lineStart(declared[0]) + declared[3],
        },
      ],
    };
  });
  writeFileSync(outPath, out.map((c) => JSON.stringify(c)).join("\n") + "\n");
  console.log(
    JSON.stringify(
      Object.fromEntries(out.map((c) => [c.id, c.offers[0].scipTarget])),
    ),
  );
} else if (mode === "check") {
  const decisions = new Map(
    readFileSync(args[0], "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .map((d) => [d.candidate, d]),
  );
  const expected = {
    native: { tier: "plain", failures: [] },
    retained: { tier: null, includes: ["owner-not-builtin-test"] },
    rebound: { tier: null, includes: ["owner-not-builtin-test"] },
    removed: { tier: null, includes: ["token-absent-from-hir"] },
    rewritten: {
      tier: null,
      includes: ["owner-not-builtin-test", "written-spelling"],
    },
    duplicated: {
      tier: null,
      includes: ["owner-not-builtin-test", "token-not-unique"],
    },
    shadowed: { tier: null, includes: ["token-absent-from-hir"] },
  };
  const summary = {};
  for (const [name, want] of Object.entries(expected)) {
    const d = decisions.get(name);
    assert.ok(d, name);
    assert.equal(d.tier, want.tier, name);
    if (want.failures) assert.deepEqual(d.failures, want.failures, name);
    for (const reason of want.includes ?? [])
      assert.ok(d.failures.includes(reason), `${name}: ${reason}`);
    summary[name] = {
      tier: d.tier,
      failures: d.failures,
      compilerTarget: d.target ? `${d.target.crate}${d.target.path}` : null,
    };
  }
  // The `-Zunpretty=expanded,hygiene` dump names expansions only by the
  // written path. The driver reports the macro definition behind each one.
  const [, factsPath, hygienePath] = args;
  const dump = readFileSync(hygienePath, "utf8");
  const labelled = [...dump.matchAll(/kind: Macro\(Attr, "test"\)/g)].length;
  const facts = JSON.parse(readFileSync(factsPath, "utf8"));
  const identities = {};
  for (const expn of facts.expansions)
    if (expn.kind === "Macro(Attr, test)") {
      const id = `${expn.macro.crate}${expn.macro.path}`;
      identities[id] = (identities[id] ?? 0) + 1;
    }
  assert.equal(labelled, 3);
  assert.deepEqual(identities, {
    "core::macros::builtin::test": 2,
    "witness_attributes::erase": 1,
  });
  console.log(
    JSON.stringify(
      {
        controls: summary,
        attributeNamedTest: {
          unstableHygieneDumpLabels: labelled,
          driverMacroDefinitions: identities,
        },
      },
      null,
      2,
    ),
  );
} else {
  throw new Error("use candidates or check");
}
