// SPDX-License-Identifier: MIT
// The language feature of one Pymtheg link, in the terms of the per-language
// rankings: Go uses evidence/rank-go/classify.mjs itself; the Rust labels are
// copied from evidence/rank-rust/rank.mjs (`bucket`, top-level script) and the
// TypeScript causes from rank-ts/rank.mjs (`cause`, pull request #217), so the
// buckets line up with those tables. Only the label logic is copied.
import { storedReasons } from "../../scripts/sweep/coverage-refresh-data.mjs";
import { classify as classifyGo } from "../rank-go/classify.mjs";

/** Go: the inputs rank-go/scan.mjs derives, read from one store row (source-only, no go/types facts). */
export function goFeature(row, ctx) {
  const body = JSON.parse(row.body);
  const data = body.data ?? {};
  const candidates = row.resolution === "ambiguous" ? ctx.candidates(row.id) : [];
  const interfaceCandidates = candidates.filter(({ iface }) => iface).length;
  const candidateShape = row.resolution !== "ambiguous" ? "-"
    : candidates.length && new Set(candidates.map(({ identity }) => identity)).size === 1 &&
      new Set(candidates.map((c) => c.file)).size === candidates.length ? "same-declaration-in-several-files"
    : interfaceCandidates ? "includes-interface-method" : candidates.length ? "checkout" : "library-or-empty";
  const qualifierName = data.expr?.k === "sel" && data.expr.x?.k === "name" ? data.expr.x.n : data.t?.q;
  const found = qualifierOrigin(qualifierName, ctx.imports(row.file), ctx.modulePaths);
  let call = data.expr;
  while (call?.k === "sel") call = call.x;
  return classifyGo({ kind: row.kind, outcome: row.resolution, reasons: storedReasons(data),
    flags: ["builtin", "overflow"].filter((key) => data[key] !== undefined), shape: shape(data.expr),
    candidates: candidateShape, interfaceCandidates, tc: data.tc, target: body.targetName, receiver: receiverOf(data.expr),
    qualifier: found?.origin, importUnresolved: false, vendored: /(^|\/)vendor\//.test(row.file), embedsLibrary: false,
    resultIndex: call?.k === "call" ? call.i ?? 0 : 0 })[1];
}

function shape(e, depth = 0) {
  if (!e || typeof e !== "object") return "?";
  if (depth > 3) return "…";
  return `${e.k}${e.x ? `(${shape(e.x, depth + 1)})` : ""}`;
}

function receiverOf(e) {
  if (e?.k !== "sel" || !e.x) return undefined;
  const x = e.x;
  if (x.k === "val" || x.k === "var") return x.t?.q === undefined ? "local-type" : x.t.q === "" ? "predeclared" : "qualified-type";
  return x.k;
}

function qualifierOrigin(name, imports, modulePaths) {
  if (!name) return undefined;
  const item = imports.find(({ path, alias }) => (alias ?? path.split("/").filter((part) => !/^v\d+$/.test(part)).at(-1)
    .replace(/^go-|\.go$|-go$/g, "").replace(/[.-]/g, "")) === name || alias === name);
  if (!item) return undefined;
  if (!item.path.split("/")[0].includes(".")) return { origin: "std", path: item.path };
  return { origin: modulePaths.some((m) => item.path === m || item.path.startsWith(`${m}/`)) ? "checkout" : "dependency", path: item.path };
}

// ---- Rust: rank-rust/rank.mjs `bucket` ----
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
  aggregate: "method on a tuple or array expression",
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

export function rustFeature(row, ctx) {
  const body = JSON.parse(row.body);
  const d = body.data ?? {};
  const r = { kind: row.kind, resolution: row.resolution, targetName: body.targetName ?? "", data: d,
    candidates: row.resolution === "ambiguous" ? ctx.candidates(row.id) : undefined };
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
  if (!first) return "(no stored reason)";
  return `other: ${first}`;
}

// ---- TypeScript: rank-ts/rank.mjs `cause` (the site refinement needs rank-ts's scan, so it is left out) ----
export function tsFeature(row) {
  const data = JSON.parse(row.body).data ?? {};
  const reason = storedReasons(data)[0] ?? "(no reason)";
  if (row.resolution === "ambiguous") return "candidate set already complete (union, overloads or merged declarations)";
  if (row.resolution === "library") return "library member named only by its package (mapped-type member or untyped package)";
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
    case "external": return "declaration outside the program (lib or package not loaded)";
    case "local": return "checkout declaration with no graph symbol (local function value, parameter or local type)";
    case "any-receiver": return "member of a value typed any";
    case "unknown-receiver": return "member of a value typed unknown";
    case "no-symbol": return "compiler returns no symbol";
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
