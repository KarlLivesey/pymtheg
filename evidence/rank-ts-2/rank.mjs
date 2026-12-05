// SPDX-License-Identifier: MIT
// Usage: node evidence/rank-ts-2/rank.mjs SCAN.json [--by cause|feature|reason|both]
// Pairs each pin (installed graph when it finished, else source-only), then
// ranks uncovered links by language feature with cumulative Level 2.
import { readFileSync } from "node:fs";

const [input, , by = "feature"] = process.argv.slice(2);
const scan = JSON.parse(readFileSync(input, "utf8"));
const pins = [], buckets = new Map();
const total = { links: 0, level2: 0, js: 0, jsLevel2: 0, bundleLinks: 0, bundleLevel2: 0 };
const ambiguous = { links: 0, closedNamed: 0, byReason: {} };
// Level 2 links resting on a recorded convention, and library targets by evidence (the price of removing a rule).
const hardCodingCost = { assumes: {}, libraryEvidence: {} };

// Feature keys group the fine syntactic classes into the language feature a rule would target.
const group = (feature) => feature
  .replace(/^(call|member) through nested member of /, "$1 through nested member of ")
  .replace(/ \((package or alias|relative module)\)$/, " ($1)");

/** The syntactic role of the site, coarse enough for one rule. */
function site(feature) {
  if (/^call of a function returned|^computed member call|^call through a cast|^immediately invoked|^call of a conditional|^expression callee/.test(feature))
    return "on a callee that is an expression (f(a)(b), obj[key](), IIFE)";
  if (/result of a call|nested member of call result|awaited value/.test(feature)) return "on the result of another call (fluent chain)";
  if (/callback parameter/.test(feature)) return "on a callback parameter";
  if (/unannotated parameter \(JavaScript\)/.test(feature)) return "on an untyped JavaScript parameter";
  if (/unannotated parameter|parameter typed any|parameter with/.test(feature)) return "on a parameter";
  if (/from call result|from require\(\) result|from JSON\.parse/.test(feature)) return "on a value returned by a call";
  if (/new instance|new of|new expression/.test(feature)) return "on a constructed instance";
  if (/undeclared global/.test(feature)) return "on a global";
  if (/imported binding/.test(feature)) return "on an imported binding";
  if (/this/.test(feature)) return "on this";
  if (/^type reference|qualified type|extends\/implements/.test(feature)) return "in a type position";
  if (/^(import|re-export|dynamic import|require\(\))/.test(feature)) return "in an import";
  if (/JSX/.test(feature)) return "in JSX";
  return "elsewhere";
}

/** Plain-language cause: the stored reason, refined by the site where one reason covers several features. */
function cause(reason, feature, outcome) {
  if (outcome === "ambiguous") return "candidate set already complete (union, overloads or merged declarations)";
  if (outcome === "library") return "library member named only by its package (mapped-type member or untyped package)";
  switch (reason) {
    case "workspace-entry-unavailable": case "workspace-build-output-missing": case "workspace-manifest-unreadable":
      return "sibling workspace package used through an unbuilt entry";
    case "incomplete-config": return "file outside any readable project configuration";
    case "missing-module": case "unresolved-alias": case "not-a-module": case "directory-import-not-allowed-in-esm":
      return "import of a module missing from the checkout (generated, unresolved alias or script file)";
    case "computed-specifier": return "computed module specifier";
    case "untyped-require": return "untyped require() result";
    case "external-package": return "name from a package whose declarations are not available";
    case "missing-global-types": return "global whose type package is not installed";
    case "external": return "declaration outside the checkout whose library unit is not identified";
    case "local": return "checkout declaration with no graph symbol (local function value, parameter or local type)";
    case "any-receiver": return "member of a value typed any";
    case "unknown-receiver": return "member of a value typed unknown";
    case "no-symbol": return `compiler returns no symbol, ${site(feature)}`;
    case "receiver-unverified": case "object-producer-unverified": return "member whose object producer is not verified";
    case "competing-test-globals": return "test global with several candidate frameworks";
    case "index-signature": return "property read through an index signature";
    case "compiler-limit": case "invalid-code": case "taint-budget-exhausted": return "unreadable or failed code";
    case "ambiguous-project": return "file in several project configurations with different answers";
    case "library-member-written": return "written member of a library object";
    case "renamed-export": return "renamed export alias";
    case "target-unavailable": return "declaration the compiler names but the graph cannot read";
    default: return `other (${reason})`;
  }
}

/** Where a fix for the cause would come from. */
function route(key) {
  if (/bundle scope/.test(key)) return "scope (scoreboard)";
  if (/package whose declarations|type package is not installed|library unit is not identified|named only by its package|written member of a library/.test(key))
    return "declaration files";
  if (/unbuilt entry|module missing from the checkout|untyped require/.test(key)) return "package source";
  if (/project configuration/.test(key)) return "project configuration";
  return "TS semantics";
}

for (const pin of scan.pins) {
  const mode = pin.installed?.outcome === "finished" ? "installed" : pin.bare?.outcome === "finished" ? "bare" : null;
  const row = { id: pin.id, bare: pin.bare?.outcome ?? "pending", installed: pin.installed?.outcome ?? "pending", scored: mode };
  for (const m of ["bare", "installed"]) if (pin[m]?.totals)
    row[`${m}Level2`] = +(100 * pin[m].totals.level2 / pin[m].totals.links).toFixed(2);
  pins.push(row);
  if (!mode) continue;
  const graph = pin[mode];
  row.links = graph.totals.links;
  row.level2 = graph.totals.level2;
  for (const key of Object.keys(total)) total[key] += graph.totals[key];
  for (const [label, n] of Object.entries(graph.totals.assumes ?? {})) hardCodingCost.assumes[label] = (hardCodingCost.assumes[label] ?? 0) + n;
  for (const [label, n] of Object.entries(graph.totals.libraryFactsOnly ?? {}))
    hardCodingCost.libraryEvidence[label] = (hardCodingCost.libraryEvidence[label] ?? 0) + n;
  ambiguous.links += graph.ambiguous.links;
  ambiguous.closedNamed += graph.ambiguous.closedNamed;
  for (const [reason, entry] of Object.entries(graph.ambiguous.byReason)) {
    const sum = ambiguous.byReason[reason] ??= {};
    for (const [field, n] of Object.entries(entry)) sum[field] = (sum[field] ?? 0) + n;
  }
  for (const [lang, kind, outcome, reason, feature, count, samples, only = 0] of graph.buckets) {
    const scoped = lang.endsWith("-minified") ? "file in the bundle scope (minified bundle)" : null;
    const key = scoped && by === "cause" ? scoped : by === "reason" ? `${reason}` : by === "both" ? `${group(feature)} | ${reason}` :
      by === "cause" ? cause(reason, feature, outcome) : group(feature);
    const bucket = buckets.get(key) ?? { key, count: 0, only: 0, langs: {}, kinds: {}, outcomes: {}, reasons: {}, repos: new Set(), samples: [] };
    bucket.count += count;
    bucket.only += only;
    bucket.langs[lang] = (bucket.langs[lang] ?? 0) + count;
    bucket.kinds[kind] = (bucket.kinds[kind] ?? 0) + count;
    bucket.outcomes[outcome] = (bucket.outcomes[outcome] ?? 0) + count;
    bucket.reasons[reason] = (bucket.reasons[reason] ?? 0) + count;
    (bucket.features ??= {})[feature] = (bucket.features[feature] ?? 0) + count;
    bucket.repos.add(pin.id);
    (bucket.perRepo ??= {})[pin.id] = (bucket.perRepo[pin.id] ?? 0) + count;
    bucket.samples.push(...samples.map((s) => ({ ...s, kind, outcome })));
    buckets.set(key, bucket);
  }
}

const top = (record, n = 4) => Object.entries(record).sort((a, b) => b[1] - a[1]).slice(0, n)
  .map(([k, v]) => `${k} ${v}`).join(", ");
let cumulative = total.level2;
const ranked = [...buckets.values()].sort((a, b) => b.count - a.count).map((bucket, i) => {
  cumulative += bucket.count;
  // Spread samples over repositories: the first sample of each repo, in a fixed order.
  const seen = new Set();
  const samples = bucket.samples.filter((s) => !seen.has(s.repo) && seen.add(s.repo)).slice(0, 5);
  return { rank: i + 1, feature: bucket.key, route: route(bucket.key), count: bucket.count, onlyBlocker: bucket.only, percentOfLinks: +(100 * bucket.count / total.links).toFixed(3),
    cumulativeLevel2: +(100 * cumulative / total.links).toFixed(2), repos: bucket.repos.size,
    topRepos: top(bucket.perRepo, 3),
    langs: bucket.langs, kinds: top(bucket.kinds), outcomes: top(bucket.outcomes), reasons: top(bucket.reasons, 6),
    features: top(bucket.features, 5), samples };
});
console.log(JSON.stringify({ total: { ...total, percent: +(100 * total.level2 / total.links).toFixed(2),
  percentWithoutBundles: +(100 * (total.level2 - total.bundleLevel2) / (total.links - total.bundleLinks)).toFixed(2),
  uncovered: total.links - total.level2 }, pins, ambiguous, hardCodingCost, ranked }, null, 1));
