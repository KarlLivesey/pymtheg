// Evidence-only reconciliation of stored receiver-blocked calls with raw SCIP.
// Arguments are external copied-input paths; full rows stay in scratch.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
const load = (p) => import(pathToFileURL(join(process.cwd(), "dist", p)));
const { fileFacts } = await load("graph/identity.js");
const { readScip, parseSymbol } = await load("graph/languages/rust/scip.js");
const { joinScip, nameSite, libraryPath } = await load(
  "graph/languages/rust/toolchain-join.js",
);
const [input, out] = process.argv.slice(2);
const hash = (b) => createHash("sha256").update(b).digest("hex");
const scip = join(
  input,
  readdirSync(input).find((p) => p.endsWith(".scip")),
);
const bytes = readFileSync(scip),
  receiptBytes = readFileSync(scip.replace(/scip$/, "json"));
const receipt = JSON.parse(receiptBytes);
assert.equal(hash(bytes), receipt.scipHash);
assert.deepEqual(receipt.partial, []);
const documents = readScip(bytes);
const dbPath = join(input, "checkout/.pymtheg/rebuildable/graph.sqlite");
const db = new DatabaseSync(dbPath, { readOnly: true });
const meta = db.prepare("SELECT * FROM graph_meta").all();
const projectId = meta.find(
  (r) => r.key === "project" || r.key === "projectId" || r.key === "project-id",
)?.value;
assert.ok(projectId, "project identity must be read from the stored graph");
const stored = db
  .prepare(
    process.env.C84_ALL_CALLS === "1"
      ? "SELECT body,resolution FROM graph_links WHERE module='rust' AND kind='calls'"
      : "SELECT body,resolution FROM graph_links WHERE module='rust' AND kind='calls' AND resolution='unresolved' AND json_extract(body,'$.data.uncertainty') LIKE 'receiver-type-unverified%'",
  )
  .all()
  .map((r) => ({ ...JSON.parse(r.body), resolution: r.resolution }));
const signature = (l) =>
  JSON.stringify([
    l.kind,
    l.range.start,
    l.range.end,
    l.targetName,
    l.sourceKey,
  ]);
const selected = new Map();
for (const row of stored) {
  let group = selected.get(row.file);
  if (!group) selected.set(row.file, (group = new Map()));
  assert.ok(!group.has(signature(row)));
  group.set(signature(row), row);
}
const files = [],
  sites = [];
const get = db.prepare("SELECT body FROM graph_files WHERE path=?");
for (const { path } of db
  .prepare("SELECT path FROM graph_files ORDER BY path")
  .all()) {
  const f = JSON.parse(get.get(path).body);
  if (f.module !== "rust") continue;
  const links = [];
  const group = selected.get(path);
  f.result.links.forEach((l, originalIndex) => {
    const row = group?.get(signature(l));
    if (row) {
      sites.push({
        file: path,
        index: links.length,
        originalIndex,
        parsed: l,
        stored: row,
      });
      links.push(l);
    }
  });
  f.result.links = links;
  if (f.result.status === "failed" || path in receipt.withheld) continue;
  files.push({
    ...f,
    symbolIds: fileFacts(projectId, f).symbols.map((s) => s.id),
  });
}
const joinResult = joinScip(documents, files, receipt.facts, true);
const byFile = new Map(files.map((f) => [f.path, f]));
const docs = new Map();
const definitions = new Map();
for (const doc of documents) {
  let list = docs.get(doc.path);
  if (!list) docs.set(doc.path, (list = []));
  list.push(...doc.occurrences);
  for (const o of doc.occurrences)
    if (o.roles & 1) {
      const key = o.symbol.startsWith("local ")
        ? doc.path + "|" + o.symbol
        : o.symbol;
      let ds = definitions.get(key);
      if (!ds) definitions.set(key, (ds = []));
      ds.push({ file: doc.path, range: o.range });
    }
}
const bumps = (o, k) => (o[k] = (o[k] ?? 0) + 1);
const counts = {},
  publication = {},
  descriptors = {},
  examples = {};
const rows = [];
const positions = new Map();
function point(f, n) {
  let starts = positions.get(f.path);
  if (!starts) {
    starts = [0];
    for (let i = 0; i < f.text.length; i++)
      if (f.text[i] === "\n") starts.push(i + 1);
    positions.set(f.path, starts);
  }
  let lo = 0,
    hi = starts.length;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] <= n) lo = mid;
    else hi = mid;
  }
  return [lo, Buffer.byteLength(f.text.slice(starts[lo], n))];
}
for (const site of sites) {
  const f = byFile.get(site.file),
    l = site.parsed;
  const reason = f
    ? joinResult.reasons.get(site.file)?.[site.index]
    : site.file in receipt.withheld
      ? "none:withheld-file"
      : "none:failed-file";
  const span = f && nameSite(f.text, l.range, l.targetName);
  let occurrences = [];
  if (span) {
    const [sl, sb] = point(f, span.s),
      [el, eb] = point(f, span.e);
    occurrences = (docs.get(site.file) ?? []).filter(
      (o) =>
        o.range[0] === sl &&
        o.range[1] === sb &&
        o.range[2] === el &&
        o.range[3] === eb,
    );
  }
  const symbols = [...new Set(occurrences.map((o) => o.symbol))];
  const symbol = symbols.length === 1 ? symbols[0] : undefined;
  const parsedSymbol = symbol && parseSymbol(symbol);
  const descriptor = parsedSymbol
    ? parsedSymbol.kinds.at(-1) + ":" + parsedSymbol.kinds.at(-2)
    : "none";
  const answer = joinResult.answers.get(site.file)?.get(site.index);
  const library = joinResult.libraryAnswers.get(site.file)?.get(site.index);
  const d = site.stored.data ?? {},
    a = l.data ?? {};
  const outcome =
    d.toolchainOutcome ??
    (d.toolchainLibrary
      ? "retained-library-offer"
      : d.toolchain
        ? "retained-checkout-offer"
        : "no-offer-record");
  bumps(counts, reason);
  bumps(publication, outcome);
  bumps(descriptors, descriptor);
  const row = {
    owner: f?.result.symbols.find((s) => s.key === l.sourceKey)?.identity,
    insideOpaque: !!f?.result.symbols.some(
      (s) =>
        s.data?.underOpaqueAttribute &&
        s.range.start <= l.range.start &&
        s.range.end >= l.range.end,
    ),
    conditionalSet: !!(
      a.targets?.length &&
      String(a.uncertainty)
        .split(";")
        .map((s) => s.trim())
        .includes("conditional-name-may-be-absent")
    ),
    file: site.file,
    range: l.range,
    name: l.targetName,
    join: reason,
    span: span ?? null,
    symbols,
    descriptor,
    definitionCount: symbol
      ? (definitions.get(
          symbol.startsWith("local ") ? site.file + "|" + symbol : symbol,
        )?.length ?? 0)
      : 0,
    libraryPath: parsedSymbol ? libraryPath(parsedSymbol) : undefined,
    joinedCheckout: !!answer,
    joinedLibrary: library,
    analyzedOffer: {
      checkout: !!a.toolchain,
      library: !!a.toolchainLibrary,
      outcome: a.toolchainOutcome,
    },
    published: {
      outcome,
      resolution: site.stored.resolution,
      uncertainty: d.uncertainty,
    },
    receiver: {
      type: a.receiverType,
      expr: a.receiverExpr,
      gap: a.receiverGap,
      typing: a.receiverTyping,
    },
  };
  rows.push(row);
  const bucket = reason + " | " + outcome;
  let ex = examples[bucket];
  if (!ex) examples[bucket] = ex = [];
  if (ex.length < 4) ex.push(row);
}
db.close();
writeFileSync(out + ".rows.json", JSON.stringify(rows));
const summary = {
  scipSha256: hash(bytes),
  receiptSha256: hash(receiptBytes),
  databaseSha256: hash(readFileSync(dbPath)),
  rawDocuments: documents.length,
  withheldFiles: Object.keys(receipt.withheld),
  partial: receipt.partial,
  totalFirstReceiverBlockedCalls: stored.length,
  audited: rows.length,
  joinCounts: counts,
  publicationCounts: publication,
  descriptorCounts: descriptors,
  examples,
};
assert.equal(rows.length, stored.length);
writeFileSync(out + ".json", JSON.stringify(summary, null, 2));
console.log(
  JSON.stringify({
    scipSha256: summary.scipSha256,
    calls: stored.length,
    join: counts,
    publication,
  }),
);
