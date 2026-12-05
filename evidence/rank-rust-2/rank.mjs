// Ranks uncovered Rust links by the language feature that left them uncovered.
// Usage: node rank.mjs COVERAGE_EXPORT.json DUMP.jsonl OUTPUT.json
import { createHash } from "node:crypto";
import { createReadStream, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const [exportPath, dumpPath, outputPath] = process.argv.slice(2);
const exported = JSON.parse(readFileSync(exportPath, "utf8"));
const col = Object.fromEntries(exported.columns.map((name, i) => [name, i]));

// Level 2 per repository from the exporter's own breakdown (module rust only).
const repos = [];
for (const repo of exported.repos) {
  if (repo.language !== "rust") continue;
  let total = 0, level2 = 0;
  for (const row of repo.breakdown ?? []) {
    if (row[col.module] !== "rust") continue;
    const n = row[col.count];
    total += n;
    if (row[col.outcome] === "resolved" || row[col.externalLevel] === 2) level2 += n;
  }
  repos.push({ id: repo.id, outcome: repo.outcome, links: total, level2, rate: total ? level2 / total : null });
}
const allLinks = repos.reduce((s, r) => s + r.links, 0);
const allLevel2 = repos.reduce((s, r) => s + r.level2, 0);

const tokensOf = (d) => [d.reason, d.uncertainty].filter(Boolean).join("; ").split(/;\s*/).filter(Boolean);
const toolAttribute = /^(rustfmt|clippy|diagnostic|rust_analyzer|miri)(::|$)/;
const prelude = new Set(("Option Some None Result Ok Err Vec String Box ToString ToOwned Clone Copy Send Sync Sized Unpin Drop Fn FnMut FnOnce drop " +
  "Iterator IntoIterator DoubleEndedIterator ExactSizeIterator Extend Default Eq PartialEq Ord PartialOrd AsRef AsMut Into From TryFrom TryInto " +
  "FromIterator Debug Hash Self bool char str u8 u16 u32 u64 u128 usize i8 i16 i32 i64 i128 isize f32 f64").split(" "));
const testAttribute = /(^|::)(test|main|rstest|case|fixture|bench|test_case|values|template|apply)(::|$)/;

const receiverGaps = {
  "callee-unresolved": "method chained on the result of a call whose target is unresolved (builder or library call)",
  "receiver-method-unresolved": "method chained on the result of a method whose return type is unknown",
  "field-owner": "method on a struct field whose owner type is unknown",
  "generic-field": "method on a field of a generic type",
  "field-unknown": "method on a struct field whose owner type is unknown",
  "non-local-value": "method on a static or const value",
  "impl-trait": "method on a value typed `impl Trait`",
  "associated-type": "method on a value of an associated type (T::Output)",
  "try-wrapper": "method after `?` on a Result/Option",
  "deref-owned": "method reached through Deref",
  "aggregate": "method on a tuple or array expression",
  "struct-literal-owner": "method on a struct literal",
  "callee-kind": "method on the result of a call whose callee kind is unknown",
  "declaration-placement": "method on a value whose declaration is not placed in a crate",
  "pattern-binding": "method on a variable bound by a pattern (match arm, if let, while let)",
  "closure-parameter": "method on an untyped closure parameter",
  literal: "method on a literal (string, number, char)",
  destructured: "method on a variable bound by destructuring",
  "self-type": "method on `self` whose Self type is not traced (generic impl or trait default)",
  macro: "method on a macro result (vec!, format!, …)",
  index: "method on an indexed element (a[i])",
  "iterator-item": "method on a `for` loop variable",
  "generic-call": "method on the result of a generic function call",
  "annotation-shape": "method on a variable whose annotation shape is not traced",
  "path-value": "method on a path value (const, static, unit struct)",
  binary: "method on a binary-operator expression",
  "control-flow": "method on an if/match/block expression",
  range: "method on a range expression",
  "binding-unproved": "method on a local whose binding is not proved",
  "closure-call": "method on the result of calling a closure",
  "parameter-shape": "method on a parameter whose type shape is not traced",
  type_cast: "method on an `as` cast",
  closure: "method on a closure",
  operator: "method on an operator expression",
  "call-expression": "method on a call expression",
};

function bucket(r) {
  const d = r.data ?? {};
  const tokens = tokensOf(d);
  const first = tokens[0] ?? "";
  const has = (t) => tokens.includes(t);
  if (r.resolution === "ambiguous") {
    const names = new Set((r.candidates ?? []).map((c) => `${c.name}|${c.kind}`));
    return names.size === 1
      ? "candidate set: same-named declarations under different cfg/build alternatives"
      : "candidate set: several checkout declarations (dispatch or overload)";
  }
  if (has("failed-file-unseen-declarations") || has("parser-internal-error")) return "next to a file that failed to parse";
  if (r.resolution === "library") return "whole-crate import (`extern crate x` / `use x;`): unit known, no symbol";
  if (first === "opaque-item-may-shadow-name" || first === "item-under-opaque-attribute") {
    const attributes = d.opaqueItemAttributes ?? [];
    if (attributes.length && attributes.every((a) => toolAttribute.test(a)))
      return "inside an item with a rustc tool attribute (#[rustfmt::skip], #[diagnostic::on_unimplemented]) treated as opaque";
    if (attributes.length && attributes.every((a) => a === "test" || a === "bench"))
      return "inside a built-in #[test] function where a glob or macro-generated `test` might shadow the attribute";
    if (attributes.length) {
      return attributes.some((a) => testAttribute.test(a))
        ? "inside a function under a third-party test/main attribute macro (#[tokio::test], #[rstest], #[case], #[actix_web::main] …)"
        : "inside an item under another third-party attribute macro (#[pin_project], #[async_trait], #[get(..)] …)";
    }
    if (first === "item-under-opaque-attribute") return "item that itself carries a third-party attribute macro";
    if (r.kind === "values" && d.localBinding) return "local variable or parameter in a module with macro-generated items";
    if (r.kind === "macros" && d.libraryMacroFlavor === "derive") return "derive name in a module with macro-generated items";
    if (r.kind === "macros") return "macro call in a module with macro-generated items (std macros such as assert_eq!, format!)";
    if (r.kind === "imports") return "`use` of a name in a module with macro-generated items";
    return prelude.has(r.targetName.split("::")[0].replace(/<.*$/, ""))
      ? "prelude or primitive name (Option, Err, Vec, Send, u8 …) in a module with macro-generated items"
      : "non-prelude name (own item, explicit `use` or glob import) in a module with macro-generated items";
  }
  if (first === "receiver-type-unverified") {
    const gap = d.receiverTyping?.gap ?? d.receiverGap;
    if (gap && receiverGaps[gap]) return receiverGaps[gap];
    if (gap) return `method on receiver (${gap})`;
    if (d.receiverExpr?.k === "await") return "method on an `.await` result";
    if (has("too-many-targets")) return "method on a typed receiver: name matches too many checkout methods";
    return d.targets?.length
      ? "method on a receiver with a written type (Self, parameter, constructor result): same-named checkout methods exist but the type was not proved"
      : "method on a receiver of known type that no checkout declaration provides (std or library method: unwrap, len, into …)";
  }
  if (first === "path-type-unverified") return "associated function on a type path that is std, library or unresolved (Vec::new, Command::new)";
  if (first === "trait-dispatch") return "trait method call with several implementations (dispatch)";
  if (first === "inherent-applicability-unverified") return "inherent method on a generic receiver (impl applicability)";
  if (first === "later-probe-step") return "method found only at a later auto-ref/deref probe step";
  if (first === "namespace-binding-unverified") return "path through a std or library name whose namespace is unknown (enum variant, module)";
  if (first === "lexical-binding-unverified") return "local variable or parameter reference not proved";
  if (first === "local-pattern-binding-unverified") return "name in a pattern that may bind or match a constant";
  if (first === "dependency-presence-unverified") return "crate whose Cargo dependency edge is unverified (optional, target-specific, renamed)";
  if (first === "import-export-namespace-unverified") return "`use` of a library name whose namespace is unknown without the library";
  if (first === "glob-import-has-no-single-symbol") return "glob import `use x::*`";
  if (first === "associated-member-lookup-unverified" || first === "associated-owner-unverified") return "associated type or const through a trait or generic (Self::Item, T::Error)";
  if (first === "crate-placement-unavailable" || first === "library-site-or-placement-unverified") return "file not placed in any Cargo target";
  if (first === "edition-unverified") return "crate edition unknown";
  if (first.startsWith("macro-")) return "inside a checked-in macro_rules body or its arguments";
  if (first === "conditional-name-may-be-absent" || first === "cfg-condition-unverified" || first === "conditional-binding-may-shadow-name") return "cfg-gated declaration may be absent where the caller builds";
  if (first === "import-cycle-unverified") return "cyclic re-exports";
  if (first === "namespace/import/alias structure is unknown" || first === "name-binding-unverified" || first === "namespace-position-unverified") return "import or alias structure not established";
  if (first === "self-target-unverified") return "`Self` target not established";
  if (first === "edition-unverified") return "crate edition unknown";
  if (!first) return "(no stored reason)";
  return `other: ${first}`;
}

// The concrete shape inside a bucket: attribute, path head, receiver root.
function root(e) {
  while (e && (e.k === "m" || e.k === "await" || e.k === "try" || e.k === "ref" || e.k === "deref" || e.k === "u") && e.e) e = e.e;
  return e;
}
function detail(r) {
  const d = r.data ?? {};
  const attributes = d.opaqueItemAttributes ?? [];
  if (attributes.length) return [...new Set(attributes.map((a) => a.replace(/::.*$/, "")))].map((a) => `attr ${a}`);
  const first = tokensOf(d)[0];
  if (first === "path-type-unverified") return [`head ${(d.pathSyntax ?? r.targetName).split("::").slice(0, -1).join("::").replace(/<.*$/, "") || "?"}`];
  if (first === "receiver-type-unverified") {
    const e = root(d.receiverExpr);
    if (e?.k === "type") return [`type ${e.t}`, `method ${d.method}`];
    if (e?.k === "p") return [`root ${String(e.p).split("::").slice(0, -1).join("::") || e.p}`, `method ${d.method}`];
    if (e?.k === "f") return [`fn ${e.n ?? e.p ?? "?"}`, `method ${d.method}`];
    if (d.receiverType) return [`type ${d.receiverType.replace(/<.*$/, "")}`, `method ${d.method}`];
    return [`method ${d.method}`];
  }
  if (r.kind === "macros" || r.kind === "imports") return [`name ${r.targetName.split("::").at(-1)}`];
  return [];
}
const buckets = new Map();
const seed = "rank-rust-v1";
let uncovered = 0, candidateSets = 0, candidateResolvable = 0, traitDispatch = 0;
const multi = new Map();
const neededSets = [];
for await (const line of createInterface({ input: createReadStream(dumpPath) })) {
  const r = JSON.parse(line);
  uncovered++;
  const label = bucket(r);
  const b = buckets.get(label) ?? { label, links: 0, byKind: {}, byRepo: {}, secondaryOpaque: 0, outsideLevel0: 0, samples: [], extra: {} };
  b.links++;
  b.byKind[r.kind] = (b.byKind[r.kind] ?? 0) + 1;
  b.byRepo[r.repo] = (b.byRepo[r.repo] ?? 0) + 1;
  const tokens = tokensOf(r.data ?? {});
  if (tokens.slice(1).some((t) => t === "opaque-item-may-shadow-name" || t === "item-under-opaque-attribute")) b.secondaryOpaque++;
  if (r.level === 0) b.outsideLevel0++;
  for (const key of detail(r)) b.extra[key] = (b.extra[key] ?? 0) + 1;
  const rank = createHash("sha256").update(`${seed}|${r.repo}|${r.file}|${r.line}|${r.targetName}`).digest("hex");
  b.samples.push({ rank, repo: r.repo, file: r.file, line: r.line, code: r.code.slice(0, 160), kind: r.kind, target: r.targetName.slice(0, 80), reason: tokens.join("; ") });
  b.samples.sort((x, y) => (x.rank < y.rank ? -1 : 1));
  // Keep distinct repositories first among the lowest hashes.
  if (b.samples.length > 12) b.samples.length = 12;
  buckets.set(label, b);
  if (r.resolution === "ambiguous") {
    candidateSets++;
    const names = new Set((r.candidates ?? []).map((c) => `${c.name}|${c.kind}`));
    if (r.candidates?.length && names.size === 1) candidateResolvable++;
  }
  if (tokens[0] === "trait-dispatch" && r.data?.targets?.length) traitDispatch++;
  if (tokens.length > 1) multi.set(tokens[0], (multi.get(tokens[0]) ?? 0) + 1);
  // Every bucket this link needs: its primary one and the bucket each further
  // blocker would put it in. too-many-targets only qualifies another reason.
  const needed = new Set([label]);
  for (const t of new Set(tokens.slice(1))) {
    if (t === "too-many-targets") continue;
    needed.add(bucket({ ...r, data: { ...r.data, reason: undefined, uncertainty: t } }));
  }
  neededSets.push([...needed]);
}
const ranked = [...buckets.values()].sort((a, b) => b.links - a.links);
const only = new Map();
for (const needed of neededSets) if (needed.length === 1) only.set(needed[0], (only.get(needed[0]) ?? 0) + 1);
const order = new Map(ranked.map((b, i) => [b.label, i]));
const unlockedAt = new Array(ranked.length).fill(0);
for (const needed of neededSets) unlockedAt[Math.max(...needed.map((l) => order.get(l) ?? ranked.length - 1))]++;
let cumulative = allLevel2, optimistic = allLevel2;
for (const [i, b] of ranked.entries()) {
  cumulative += unlockedAt[i];
  optimistic += b.links;
  b.linksWithOnlyThisBlocker = only.get(b.label) ?? 0;
  b.newlyCoveredInOrder = unlockedAt[i];
  b.cumulativeLevel2PrimaryOnly = +(100 * optimistic / allLinks).toFixed(2);
  b.percentOfAllLinks = +(100 * b.links / allLinks).toFixed(3);
  b.cumulativeLevel2IfFixedInOrder = +(100 * cumulative / allLinks).toFixed(2);
  const seen = new Set();
  const picked = [];
  for (const s of b.samples) if (!seen.has(s.repo) && picked.length < 3) { seen.add(s.repo); picked.push(s); }
  for (const s of b.samples) if (picked.length < 3 && !picked.includes(s)) picked.push(s);
  b.samples = picked.map(({ rank, ...s }) => s);
  const shares = repos.filter((x) => x.links).map((x) => 100 * (b.byRepo[x.id] ?? 0) / x.links);
  b.reposWithAny = shares.filter((x) => x > 0).length;
  b.reposOver1Percent = shares.filter((x) => x >= 1).length;
  b.meanRepoSharePercent = +(shares.reduce((a, x) => a + x, 0) / shares.length).toFixed(2);
  b.extra = Object.fromEntries(Object.entries(b.extra).sort((x, y) => y[1] - x[1]).slice(0, 8));
}
const result = {
  schema: "pymtheg.rank/v1",
  language: "rust",
  links: allLinks, level2: allLevel2, level2Rate: +(100 * allLevel2 / allLinks).toFixed(2),
  uncovered, uncoveredCheck: allLinks - allLevel2,
  repos: repos.sort((a, b) => a.id < b.id ? -1 : 1).map((r) => ({ ...r, rate: r.rate === null ? null : +(100 * r.rate).toFixed(2) })),
  candidateSets: { ambiguousLinks: candidateSets, sameNameAlternatives: candidateResolvable, traitDispatchWithStoredTargets: traitDispatch },
  buckets: ranked,
};
writeFileSync(outputPath, JSON.stringify(result, null, 1));
console.log(`links ${allLinks} level2 ${allLevel2} (${result.level2Rate}%) uncovered dump ${uncovered} vs ${allLinks - allLevel2}`);
for (const r of result.repos) console.log(`${r.id} ${r.outcome} ${r.links} ${r.rate}%`);
console.log(JSON.stringify(result.candidateSets));
for (const b of ranked) console.log(`${b.links}\t${b.linksWithOnlyThisBlocker}\t${b.percentOfAllLinks}%\t→${b.cumulativeLevel2IfFixedInOrder}% (${b.cumulativeLevel2PrimaryOnly}%)\t${b.reposOver1Percent}/${b.reposWithAny}\t${b.meanRepoSharePercent}%\t${b.label}`);
