// SPDX-License-Identifier: MIT
// C-101: the C-83 census with Arrow's expected totals. It also writes the
// unqualified native-test body-call cohort, one JSON row per line, to a
// scratch file named by the fourth argument, and the qualified cohort to an
// optional fifth. Only aggregates go to stdout.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { Language, Parser } from "web-tree-sitter";
import {
  attributeEffect,
  attributeRules,
} from "../../dist/graph/languages/rust/parse.js";
import { parseSymbol, readScip } from "../../dist/graph/languages/rust/scip.js";
import { storedLibraryIdentity } from "../../scripts/sweep/coverage-rules.mjs";

const [dbPath, scipPath, receiptPath, rowsPath, qualifiedPath] =
  process.argv.slice(2);
assert.ok(rowsPath, "pass a scratch path for the cohort rows");
const bytes = readFileSync(scipPath);
const receipt = JSON.parse(readFileSync(receiptPath));
const scipHash = createHash("sha256").update(bytes).digest("hex");
assert.equal(scipHash, receipt.scipHash);
assert.deepEqual(receipt.partial, []);
assert.deepEqual(receipt.withheld ?? {}, {});

const db = new DatabaseSync(dbPath, { readOnly: true });
const checkout = "withheld:opaque-expansion";
const library = "library:withheld:opaque-expansion";
const builtinTestSymbol =
  "rust-analyzer cargo core https://github.com/rust-lang/rust/library/core macros/builtin/test:";
const outcomes = db.prepare(`
  SELECT l.id, l.file, l.kind, l.resolution, l.body, l.module,
    t.unit, t.symbol, t.evidence
  FROM graph_links l LEFT JOIN graph_library_targets t
    ON l.resolution='library' AND t.link=l.id AND t.role='target'
  WHERE l.module='rust' ORDER BY l.file
`);
const getFile = db.prepare("SELECT body FROM graph_files WHERE path=?");
const getMarkedSymbols = db.prepare(`
  SELECT body FROM graph_symbols WHERE file=?
  AND json_extract(body,'$.data.underOpaqueAttribute')=1
`);
const gatedPaths = new Set(
  db
    .prepare(
      `
    SELECT DISTINCT file FROM graph_links WHERE module='rust'
    AND json_extract(body,'$.data.toolchainOutcome') IN (?,?)
  `,
    )
    .all(checkout, library)
    .map(({ file }) => file),
);
const docs = new Map();
for (const doc of readScip(bytes)) {
  if (!gatedPaths.has(doc.path)) continue;
  if (!docs.has(doc.path)) docs.set(doc.path, []);
  docs.get(doc.path).push(doc.occurrences);
}

const require = createRequire(import.meta.url);
await Parser.init({
  locateFile: () => require.resolve("web-tree-sitter/web-tree-sitter.wasm"),
});
const parser = new Parser();
parser.setLanguage(
  await Language.load(
    fileURLToPath(
      new URL("../../grammars/rust/tree-sitter-rust.wasm", import.meta.url),
    ),
  ),
);
const containers = new Set([
  "source_file",
  "block",
  "declaration_list",
  "parameters",
  "closure_parameters",
  "field_declaration_list",
  "ordered_field_declaration_list",
  "enum_variant_list",
  "match_block",
  "field_initializer_list",
  "arguments",
  "type_arguments",
  "type_parameters",
  "tuple_expression",
  "array_expression",
]);

function directAttributeRanges(text) {
  const tree = parser.parse(text);
  const ranges = [];
  try {
    const visit = (node) => {
      const inner = node.type === "inner_attribute_item";
      if (inner || node.type === "attribute_item") {
        let item = node.parent;
        if (!inner && containers.has(item?.type)) {
          item = node.nextNamedSibling;
          while (
            item &&
            (item.type === "attribute_item" || item.type.endsWith("comment"))
          )
            item = item.nextNamedSibling;
        }
        const meta = node.namedChildren.find(
          (child) => child.type === "attribute",
        );
        const head = meta?.namedChildren[0];
        if (item)
          ranges.push({
            start: node.startIndex,
            end: node.endIndex,
            itemStart: item.startIndex,
            itemEnd: item.endIndex,
            itemKind: item.type,
            ...(item.childForFieldName("body")
              ? {
                  body: {
                    start: item.childForFieldName("body").startIndex,
                    end: item.childForFieldName("body").endIndex,
                  },
                }
              : {}),
            ...(head &&
            /^(?:::)?[a-zA-Z_][a-zA-Z0-9_]*(?:::[a-zA-Z_][a-zA-Z0-9_]*)*$/.test(
              head.text,
            )
              ? { direct: { name: head.text, start: head.startIndex } }
              : {}),
          });
        return;
      }
      for (const child of node.namedChildren) visit(child);
    };
    visit(tree.rootNode);
  } finally {
    tree.delete();
  }
  return ranges;
}
const covers = (outer, inner) =>
  outer.start <= inner.start && inner.end <= outer.end;
const sanitized = (value) =>
  /^[a-zA-Z0-9_:-]+$/.test(value) ? value : "(other spelling)";
function attributes(file) {
  const { text, result } = JSON.parse(getFile.get(file).body);
  const slots = directAttributeRanges(text);
  const marked = getMarkedSymbols.all(file).map(({ body }) => JSON.parse(body));
  const lines = [];
  for (let start = 0; start <= text.length; ) {
    lines.push(start);
    const end = text.indexOf("\n", start);
    if (end < 0) break;
    start = end + 1;
  }
  const documents = docs.get(file);
  const tokens = new Map();
  if (documents?.length === 1) {
    for (const { range, roles, symbol } of documents[0]) {
      if (roles & 1 || range[0] !== range[2]) continue;
      const key = [range[0], range[1], range[3]].join(":");
      const set = tokens.get(key) ?? new Set();
      set.add(symbol);
      tokens.set(key, set);
    }
  }
  const captured = result.data?.opaqueAttributes ?? [];
  const capturedStarts = new Set(captured.map(({ start }) => start));
  // The file-level resolver list concerns lexical items. A variant or
  // method can still record a direct attribute on its own stored symbol.
  const directOnly = slots.flatMap(({ direct, itemKind }) =>
    direct && !capturedStarts.has(direct.start)
      ? [{ ...direct, lexicalOnly: itemKind }]
      : [],
  );
  const names = [...captured, ...directOnly].flatMap((attr) => {
    const match = slots.find(
      ({ start, end }) => start <= attr.start && attr.start < end,
    );
    if (!match) return [];
    const segments = attr.name.split("::");
    const leaf = segments.at(-1);
    const outerStart = attr.start;
    const end = outerStart + attr.name.length;
    const start = end - leaf.length;
    let line = lines.findIndex((lineStart) => lineStart > start) - 1;
    if (line === -2) line = lines.length - 1;
    const symbols =
      text.slice(outerStart, end) === attr.name && line >= 0
        ? tokens.get(
            [
              line,
              Buffer.byteLength(text.slice(lines[line], start)),
              Buffer.byteLength(text.slice(lines[line], end)),
            ].join(":"),
          )
        : undefined;
    let identity = "no-exact-scip";
    let nativeTestIdentity = false;
    if (documents?.length > 1) identity = "duplicate-scip-document";
    if (symbols?.size > 1) identity = "multiple-scip-identities";
    if (symbols?.size === 1) {
      const symbol = [...symbols][0];
      const parsed = parseSymbol(symbol);
      nativeTestIdentity = symbol === builtinTestSymbol;
      identity = parsed.local
        ? "local"
        : [
            sanitized(parsed.kinds.at(-1) ?? "?"),
            sanitized(parsed.crate),
            sanitized(parsed.last),
          ].join(":");
    }
    const rule = attributeRules.get(segments[0]);
    const category = attr.helper
      ? "syntactic-helper-candidate"
      : attr.lexicalOnly
        ? `direct-only-${attr.lexicalOnly}`
        : attributeEffect(attr.name) !== "opaque"
          ? `${rule.category}-${rule.effect}`
          : attr.name.includes("::")
            ? "qualified-unknown"
            : "unqualified-unknown";
    return [{ ...match, attr, category, identity, nativeTestIdentity }];
  });
  return { marked, names, text };
}

const totals = {
  rust: 0,
  level2: 0,
  gateRows: 0,
  distinctOpenRows: 0,
  uniqueOpenSites: 0,
};
const openSites = new Set();
const openSitesByCohort = { checkout: new Set(), library: new Set() };
const cohorts = {};
const matches = {};
const rowMatches = {};
const stacks = {};
const physical = new Map();
const openCategories = {};
const exclusiveNativeTests = {};
const nativeDirectCalls = {};
const diagnosticBuckets = {};
const cohortRows = [];
const qualifiedRows = [];
const getSymbol = db.prepare(
  "SELECT file, name, kind, body FROM graph_symbols WHERE id=?",
);
const byteAt = (text, index) => Buffer.byteLength(text.slice(0, index));
function cohortRow(row, current) {
  const { data = {}, range, targetName } = JSON.parse(row.body);
  const { text } = current;
  const [test] = current.names.filter(
    ({ attr, itemStart, itemEnd }) =>
      attr.name === "test" && itemStart <= range.start && range.end <= itemEnd,
  );
  return {
    id: row.id,
    file: row.file,
    resolution: row.resolution,
    targetName,
    written: text.slice(range.start, range.end),
    byteStart: byteAt(text, range.start),
    byteEnd: byteAt(text, range.end),
    testItemByteStart: byteAt(text, test.itemStart),
    owner: (() => {
      const body = JSON.parse(row.body);
      const symbol = body.sourceId && getSymbol.get(body.sourceId);
      if (!symbol || symbol.file !== row.file) return null;
      const range = JSON.parse(symbol.body).range;
      return {
        name: symbol.name,
        kind: symbol.kind,
        byteStart: byteAt(text, range.start),
        byteEnd: byteAt(text, range.end),
      };
    })(),
    macroArguments: data.macroArgumentNames ?? [],
    conditions: data.conditions ?? [],
    scope: data.scope,
    textSha256: createHash("sha256").update(text).digest("hex"),
    offers: (data.targets ?? []).map((id) => {
      const symbol = getSymbol.get(id);
      if (!symbol) return { id, missing: true };
      const body = JSON.parse(symbol.body);
      const source = JSON.parse(getFile.get(symbol.file).body).text;
      return {
        id,
        file: symbol.file,
        name: symbol.name,
        kind: symbol.kind,
        byteStart: byteAt(source, body.range.start),
        byteEnd: byteAt(source, body.range.end),
        scope: body.data?.scope ?? "",
        ...(qualifiedPath ? { conditions: body.data?.conditions ?? [] } : {}),
      };
    }),
  };
}
const bump = (counts, key) => {
  counts[key] = (counts[key] ?? 0) + 1;
};
let currentPath;
let current;
for (const row of outcomes.iterate()) {
  const { data = {}, range, targetName } = JSON.parse(row.body);
  const level2 =
    row.resolution === "resolved" ||
    (row.resolution === "library" &&
      storedLibraryIdentity({ ...row, library: row }).level === 2);
  totals.rust++;
  if (level2) totals.level2++;
  const outcome = data.toolchainOutcome;
  if (outcome !== checkout && outcome !== library) continue;
  totals.gateRows++;
  const cohort = outcome === checkout ? "checkout" : "library";
  const open = !level2;
  if (open) {
    totals.distinctOpenRows++;
    const site = JSON.stringify([row.file, range.start, range.end]);
    openSites.add(site);
    openSitesByCohort[cohort].add(site);
  }
  const aggregate = (cohorts[cohort] ??= { rows: 0, open: 0, resolutions: {} });
  aggregate.rows++;
  if (open) aggregate.open++;
  bump(aggregate.resolutions, row.resolution);
  if (currentPath !== row.file) {
    currentPath = row.file;
    current = attributes(row.file);
  }
  const carriers = current.marked.filter((s) => covers(s.range, range));
  const names = new Set(carriers.flatMap((s) => s.data.opaqueAttributes ?? []));
  const at = current.names.filter(
    ({ attr, itemStart, itemEnd }) =>
      names.has(attr.name) && covers({ start: itemStart, end: itemEnd }, range),
  );
  const missingNames = [...names].filter(
    (name) => !at.some(({ attr }) => attr.name === name),
  );
  const present = new Map();
  for (const evidence of at) {
    const id = JSON.stringify([row.file, evidence.start, evidence.end]);
    const list = present.get(id) ?? [];
    list.push(evidence);
    present.set(id, list);
  }
  const coverage = !carriers.length
    ? "no-stored-carrier"
    : !present.size
      ? "no-physical-match"
      : missingNames.length
        ? "some-names-unmatched"
        : present.size === 1
          ? "single-physical"
          : "multi-physical";
  bump(rowMatches, `${cohort}:${coverage}`);
  if (open) {
    bump(matches, `${cohort}:${coverage}`);
    if (missingNames.length) {
      for (const name of missingNames) bump(diagnosticBuckets, sanitized(name));
    }
    for (const category of new Set(at.map(({ category }) => category))) {
      bump(openCategories, category);
    }
    if (
      coverage === "single-physical" &&
      at.every(
        ({ attr, nativeTestIdentity }) =>
          attr.name === "test" && nativeTestIdentity,
      )
    ) {
      bump(exclusiveNativeTests, `${cohort}:${row.kind}`);
      if (
        row.kind === "calls" &&
        at.every(
          ({ attr, body, direct, itemKind }) =>
            direct?.name === "test" &&
            direct.start === attr.start &&
            itemKind === "function_item" &&
            body &&
            covers(body, range),
        )
      ) {
        if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(targetName)) {
          bump(nativeDirectCalls, `${cohort}:unqualified`);
          if (cohort === "checkout") cohortRows.push(cohortRow(row, current));
        } else if (
          /^(?:::)?[a-zA-Z_][a-zA-Z0-9_]*(?:::[a-zA-Z_][a-zA-Z0-9_]*)+$/.test(
            targetName,
          )
        ) {
          bump(nativeDirectCalls, `${cohort}:qualified`);
          if (cohort === "checkout" && qualifiedPath)
            qualifiedRows.push(cohortRow(row, current));
        } else bump(nativeDirectCalls, `${cohort}:other`);
      }
    }
    const stack = [
      ...new Set(at.map(({ attr }) => sanitized(attr.name))),
    ].sort();
    bump(stacks, stack.join(" + ") || "(unattributed)");
  }
  for (const [id, evidence] of present) {
    if (!physical.has(id))
      physical.set(id, {
        labels: new Set(),
        rows: 0,
        open: 0,
        exclusiveOpen: 0,
      });
    const summary = physical.get(id);
    summary.rows++;
    if (open) summary.open++;
    if (open && coverage === "single-physical") summary.exclusiveOpen++;
    for (const { attr, category, identity } of evidence)
      summary.labels.add(
        [sanitized(attr.name), category, identity].join(" | "),
      );
  }
}
totals.uniqueOpenSites = openSites.size;
totals.sharedCohortSites = [...openSitesByCohort.checkout].filter((site) =>
  openSitesByCohort.library.has(site),
).length;
const groups = {};
for (const { labels, rows, open, exclusiveOpen } of physical.values()) {
  const key = [...labels].sort().join(" + ");
  const group = (groups[key] ??= {
    instances: 0,
    rows: 0,
    open: 0,
    exclusiveOpen: 0,
  });
  group.instances++;
  group.rows += rows;
  group.open += open;
  group.exclusiveOpen += exclusiveOpen;
}
assert.equal(totals.rust, 511934);
assert.equal(totals.level2, 371120);
assert.equal(cohorts.checkout.open, 34928);
assert.equal(cohorts.library.open, 31068);
assert.equal(
  totals.distinctOpenRows,
  cohorts.checkout.open + cohorts.library.open,
);
assert.equal(cohortRows.length, nativeDirectCalls["checkout:unqualified"]);
writeFileSync(
  rowsPath,
  cohortRows.map((r) => JSON.stringify(r)).join("\n") + "\n",
);
if (qualifiedPath) {
  assert.equal(qualifiedRows.length, nativeDirectCalls["checkout:qualified"]);
  writeFileSync(
    qualifiedPath,
    qualifiedRows.map((r) => JSON.stringify(r)).join("\n") + "\n",
  );
}
const cohortFiles = {};
for (const { file } of cohortRows) bump(cohortFiles, file);
parser.delete();
db.close();
console.log(
  JSON.stringify(
    {
      scipHash,
      builtinTestSymbol,
      totals,
      cohorts,
      matches,
      rowMatches,
      physicalAttributes: physical.size,
      groups,
      stacks,
      openCategories,
      exclusiveNativeTests,
      nativeDirectCalls,
      missingNames: diagnosticBuckets,
      cohortFiles,
    },
    null,
    2,
  ),
);
