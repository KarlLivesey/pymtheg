// SPDX-License-Identifier: MIT
// C-35: a digest of every stored graph row (dump.ts's canonical rows,
// SHA-256 per table and the row count), so two cold stores can be compared
// row for row after the stores themselves are deleted.
//   node scripts/store-cost/rows.ts <graph.sqlite>
import "../isolated-home.mjs";
import { createHash } from "node:crypto";
import { storeRows } from "../reindex/dump.ts";

const rows = storeRows(process.argv[2]!);
const digest: Record<string, { rows: number; sha256: string }> = {};
for (const [table, list] of Object.entries(rows)) {
  const hash = createHash("sha256");
  for (const row of list) hash.update(row + "\n");
  digest[table] = { rows: list.length, sha256: hash.digest("hex") };
}
console.log(JSON.stringify(digest, null, 1));
