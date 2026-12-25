#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// macros: how the standard library's stable root macros read their
// arguments, asked of the pinned toolchain (rustc with its `rust-src`
// component). A developer step, like generate.mjs; the shipped product
// reads the result and never needs Rust for it.
//
//   npm run build
//   node scripts/rust-std/macros.mjs --out src/graph/languages/rust/std/macros.txt
//
// Format: a `#` header with the rustc version, then one line per macro,
// sorted: `name<TAB>args|first|consume[<TAB>semi][<TAB>neutral][<TAB>result=TYPE]`:
// the shape (std-macro-shapes.ts); `neutral` for a macro the toolchain shows
// scope-neutral (std-macro-facts.ts), which a source-only index assumes
// without running the user's rustc; and the result type head, a primitive or
// a standard library table key (std-macro-results.ts).
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

const args = process.argv.slice(2);
const out = args[args.indexOf("--out") + 1];
if (!args.includes("--out") || !out) throw Error("--out is required");
const { standardMacroShapes } = await import(
  "../../dist/graph/languages/rust/std-macro-shapes.js"
);
const { standardMacroFacts } = await import(
  "../../dist/graph/languages/rust/std-macro-facts.js"
);
const { standardMacroResults } = await import(
  "../../dist/graph/languages/rust/std-macro-results.js"
);
const { standardMacroUnits } = await import(
  "../../dist/graph/languages/rust/library-std.js"
);
const shapes = await standardMacroShapes({ root: tmpdir(), trusted: true });
const facts = await standardMacroFacts({ root: tmpdir(), trusted: true });
const results = await standardMacroResults({ root: tmpdir(), trusted: true });
if (!shapes || !facts || !results)
  throw Error("rustc with rust-src is required");
const neutral = new Set(facts.neutral);
const lines = [...shapes]
  .filter(([name]) => standardMacroUnits(name).size > 0)
  .sort(([a], [b]) => (a < b ? -1 : 1))
  .map(([name, s]) =>
    [
      name,
      s.shape,
      ...(s.semi ? ["semi"] : []),
      ...(neutral.has(name) ? ["neutral"] : []),
      ...(results.has(name) ? [`result=${results.get(name)}`] : []),
    ].join("\t"),
  );
const version = execFileSync("rustc", ["-V"], { encoding: "utf8" }).trim();
writeFileSync(out, `# ${version}\n${lines.join("\n")}\n`);
console.log(`${lines.length} macros -> ${out}`);
