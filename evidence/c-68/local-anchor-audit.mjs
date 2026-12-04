// SPDX-License-Identifier: MIT
// Run from a built checkout on the dev server:
// node evidence/c-68/local-anchor-audit.mjs CHECKOUT SCIP_FILE
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileFacts } from "../../dist/graph/identity.js";
import { SqliteGraphStore } from "../../dist/graph/index.js";
import { readScip } from "../../dist/graph/languages/rust/scip.js";
import { joinScip, nameSite } from "../../dist/graph/languages/rust/toolchain-join.js";

const [checkout, scipPath] = process.argv.slice(2);
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const storePath = join(checkout, ".pymtheg/rebuildable/graph.sqlite");
const { facts, partial, scipHash } = read(scipPath.replace(/\.scip$/, ".json"));
const bytes = readFileSync(scipPath);
assert.deepEqual(partial, []);
assert.equal(createHash("sha256").update(bytes).digest("hex"), scipHash);

const store = new SqliteGraphStore(storePath, undefined, { readOnly: true });
const files = store.files().filter((f) => f.module === "rust" && f.result.status !== "failed");
store.close();
const inputs = files.map((f) => ({ ...f, graph: fileFacts(store.projectId, f) }));
const documents = readScip(bytes);
const joined = joinScip(documents, inputs.map((f) => ({ ...f, symbolIds: f.graph.symbols.map((s) => s.id) })), facts, true);
const byPath = new Map();
for (const doc of documents) if (!byPath.has(doc.path)) byPath.set(doc.path, doc);
const db = new DatabaseSync(storePath, { readOnly: true });
const open = new Set(Array.from(db.prepare(`
  SELECT id FROM graph_links
  WHERE module = 'rust' AND resolution IN ('unresolved', 'ambiguous')
`).iterate(), (row) => row.id));
db.close();

const counts = { local: 0, openValueOrType: 0, sameWrittenDefinition: 0, exactCapturedAnchor: 0 };
const anchors = {};
for (const file of inputs) {
  const reasons = joined.reasons.get(file.path);
  if (!reasons?.includes("none:local")) continue;
  const source = Buffer.from(file.text);
  const lines = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === 10) lines.push(i + 1);
  const sites = new Map();
  const defs = new Map();
  for (const { range: [line, column, endLine, endColumn], roles, symbol } of byPath.get(file.path).occurrences) {
    const start = lines[line] + column;
    const end = lines[endLine] + endColumn;
    if (!(start <= end && end <= source.length)) continue;
    const key = `${start}:${end}`;
    const at = sites.get(key) ?? new Set();
    at.add(symbol);
    sites.set(key, at);
    if (!symbol.startsWith("local ") || !(roles & 1)) continue;
    const definitions = defs.get(symbol) ?? [];
    definitions.push({ start, end });
    defs.set(symbol, definitions);
  }
  const byte = (unit) => Buffer.byteLength(file.text.slice(0, unit));
  const symbols = new Map(file.graph.symbols.map((symbol) => [symbol.key, symbol]));
  for (const [index, reason] of reasons.entries()) {
    if (reason !== "none:local") continue;
    counts.local++;
    const link = file.graph.links[index];
    if (!open.has(link.id) || !["values", "types"].includes(link.kind)) continue;
    counts.openValueOrType++;
    const site = nameSite(file.text, link.range, link.targetName);
    assert.ok(site);
    const accepted = sites.get(`${byte(site.s)}:${byte(site.e)}`);
    assert.equal(accepted?.size, 1);
    const definitions = defs.get([...accepted][0]);
    if (definitions?.length !== 1) continue;
    const [{ start, end }] = definitions;
    const written = source.toString("utf8", start, end).replace(/^r#/, "");
    if (written !== file.text.slice(site.s, site.e).replace(/^r#/, "")) continue;
    counts.sameWrittenDefinition++;
    const data = link.data ?? {};
    const anchor = data.localBinding ?? data.typeParameter;
    const owner = symbols.get(data.localBinding ? link.sourceKey : data.typeParameterOwner);
    if (!anchor || !owner || anchor.name !== written ||
        !(owner.range.start <= anchor.start && anchor.end <= owner.range.end) ||
        byte(anchor.start) !== start || byte(anchor.end) !== end) continue;
    counts.exactCapturedAnchor++;
    const kind = data.localBinding ? "local" : data.typeParameterNamespace;
    anchors[kind] = (anchors[kind] ?? 0) + 1;
  }
}
assert.equal(counts.local, joined.counts["none:local"] ?? 0);
console.log(JSON.stringify({ scipHash, counts, anchors }, null, 2));
