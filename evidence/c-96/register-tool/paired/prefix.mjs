// SPDX-License-Identifier: MIT
// Add a per-root prefix receipt to a copied resolver with the C-96 trace.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";

const [file] = process.argv.slice(2);
let source = readFileSync(file, "utf8");
function before(anchor, text) {
  assert.equal(source.split(anchor).length, 2);
  source = source.replace(anchor, () => text + anchor);
}
before("    const c96Prefix = ", "    const c96PairRows = [];\n");
before(
  "            stage.complete++;",
  `            if (c91Part === "impl-owner-map" && stage.roots <= 235) {
                const key = [loc.file, scope, raw, ns];
                c96PairRows.push({
                    key, result: c87CreateHash("sha256").update(JSON.stringify(result)).digest("hex"),
                    complete: result.complete, reason: result.reason ?? null,
                    candidates: result.symbols.slice(0, 16).map(s => [s.file, s.identity, s.kind]),
                    symbols: result.symbols.length,
                });
                if (stage.roots === 234) console.error(JSON.stringify({
                    probe: "c96-paired-prefix", sha256: c96Prefix.copy().digest("hex"), rows: c96PairRows,
                }));
                if (stage.roots === 235) console.error(JSON.stringify({
                    probe: "c96-paired-former-cutoff", row: c96PairRows.at(-1),
                    entries: c87.calls - c91.active.entries,
                    globBases: c87Stats.globBases - c91.active.globBases,
                }));
            }
`,
);
writeFileSync(file, source);
