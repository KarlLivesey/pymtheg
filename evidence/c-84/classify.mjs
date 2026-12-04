import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const { parseSymbol } = await import(
  pathToFileURL(join(process.cwd(), "dist/graph/languages/rust/scip.js"))
);
const [input, out] = process.argv.slice(2),
  rows = JSON.parse(readFileSync(input));
const categories = {},
  byCategory = {},
  gates = {};
for (const row of rows) {
  let category = row.join;
  if (row.join === "unapplied:library-blanket" && row.symbols.length === 1) {
    const p = parseSymbol(row.symbols[0]),
      i = p.path.findIndex((s, i) => s === "impl" && p.kinds[i] === "type");
    const self = p.kinds[i + 1] === "typeparam" ? p.path[i + 1] : "";
    const trait = p.kinds[i + 2] === "typeparam" ? p.path[i + 2] : "";
    category = trait
      ? "trait-impl-owner-unproven"
      : /^\[[^;]+\]$/.test(self)
        ? "inherent-slice-owner"
        : /^\[.*;.*\]$/.test(self)
          ? "inherent-array-owner"
          : /^dyn\s/.test(self)
            ? "inherent-dyn-object-owner"
            : self.includes("::")
              ? "inherent-qualified-owner"
              : /^\*/.test(self)
                ? "inherent-pointer-owner"
                : "other-inherent-owner";
    row.implOwner = { self, trait };
  }
  row.category = category;
  const gate =
    category +
    " | " +
    (row.insideOpaque
      ? "opaque"
      : row.conditionalSet
        ? "conditional-set"
        : "no-opaque-or-conditional-set");
  gates[gate] = (gates[gate] ?? 0) + 1;
  categories[category] = (categories[category] ?? 0) + 1;
  let list = byCategory[category];
  if (!list) byCategory[category] = list = [];
  if (list.length < 8) list.push(row);
}
writeFileSync(out + ".rows.json", JSON.stringify(rows));
writeFileSync(
  out + ".json",
  JSON.stringify(
    { total: rows.length, categories, gates, examples: byCategory },
    null,
    2,
  ),
);
console.log(JSON.stringify(categories));
