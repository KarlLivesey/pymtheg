// SPDX-License-Identifier: MIT
// C-112: parse every .rs file of a checkout with one build root and print a
// digest per file, then compare two such outputs.
//   node corpus-parse.mjs <buildRoot> <checkout> > out.json
//   node corpus-parse.mjs compare <stock.json> <candidate.json>
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const sha256 = (v) => createHash("sha256").update(v).digest("hex");
if (process.argv[2] === "compare") {
  const [a, b] = process.argv
    .slice(3)
    .map((p) => JSON.parse(readFileSync(p, "utf8")));
  const changed = Object.keys(a)
    .filter((path) => a[path].sha256 !== b[path].sha256)
    .map((path) => ({ path, stock: a[path], candidate: b[path] }));
  const count = (o, s) => Object.values(o).filter((r) => r.status === s).length;
  console.log(
    JSON.stringify(
      {
        files: Object.keys(a).length,
        stock: {
          clean: count(a, "clean"),
          partial: count(a, "partial"),
          failed: count(a, "failed"),
        },
        candidate: {
          clean: count(b, "clean"),
          partial: count(b, "partial"),
          failed: count(b, "failed"),
        },
        changed: changed.map(({ path, stock, candidate }) => ({
          path,
          stock: {
            status: stock.status,
            symbols: stock.symbols,
            links: stock.links,
            diagnostic: stock.diagnostic,
          },
          candidate: {
            status: candidate.status,
            symbols: candidate.symbols,
            links: candidate.links,
            diagnostic: candidate.diagnostic,
          },
        })),
      },
      null,
      2,
    ),
  );
} else {
  const [root, checkout] = process.argv.slice(2).map((p) => resolve(p));
  const { parseRust } = await import(
    pathToFileURL(join(root, "dist/graph/languages/rust/parse.js")).href
  );
  const files = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === ".git") continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && e.name.endsWith(".rs")) files.push(p);
    }
  };
  walk(checkout);
  files.sort();
  const out = {};
  for (const file of files) {
    const path = relative(checkout, file);
    const result = await parseRust({ path, text: readFileSync(file, "utf8") });
    out[path] = {
      status: result.status,
      symbols: result.symbols.length,
      links: result.links.length,
      diagnostic: result.diagnostics[0]?.message ?? null,
      sha256: sha256(JSON.stringify(result)),
    };
  }
  console.log(JSON.stringify(out));
}
