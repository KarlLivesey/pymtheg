// SPDX-License-Identifier: MIT
// The language feature that left one Go link below Level 2. Inputs are the
// stored link (kind, outcome, reasons, expression shape, candidate shape) and,
// when the toolchain-mode store has one for the same site, go/types' own fact
// (`tc`: call category `c`, checkout location `at`, library `l`, builtin `b`).

/** Where go/types says the target is. */
export function targetLocation(tc) {
  if (!tc) return "unknown";
  if (tc.b) return "builtin";
  if (tc.at) return "checkout";
  if (tc.l) return tc.l[2] === "std" ? "std" : "dependency";
  // Go: an import path whose first element has no dot is the standard library.
  if (tc.ext) return tc.ext.split("/")[0].split(".").length > 1 && tc.ext.includes("/") ? "dependency" : "std";
  return "unknown";
}

const library = (loc) => loc === "std" || loc === "dependency";

/** Returns [feature id, plain-language feature]. */
export function classify(link) {
  const { kind, outcome, reasons, flags, shape, candidates, interfaceCandidates, tc, receiver, qualifier, embedsLibrary, resultIndex, importUnresolved, vendored } = link;
  const loc = targetLocation(tc);
  const has = (reason) => reasons.includes(reason);
  if (has("invalid-code")) return ["failed-code", "Needs code in a file that failed to parse"];
  if (kind === "implements") return ["implicit-satisfaction", "Implicit interface satisfaction (type's method set matches by name and count; signatures not verified)"];
  if (kind === "imports" && vendored) return ["vendored-imports", "Code in vendor/: imports of other vendored packages not resolved (Go vendoring)"];
  if (kind === "imports") return ["import-path", `Import path not resolved${reasons.length ? ` (${reasons[0]})` : ""}`];
  if (kind === "embeds") return ["embedded-type", "Embedded type not found"];
  if (outcome === "ambiguous" && candidates === "same-declaration-in-several-files")
    return ["build-alternatives", "Name declared once per build-constraint alternative (GOOS/GOARCH/tag files)"];
  if (kind === "calls" && (tc?.c === "iface" || interfaceCandidates > 0)) {
    if (library(loc)) return ["iface-library", "Call through a value of a library interface type (e.g. io.Writer)"];
    if (outcome !== "ambiguous") return ["iface-untyped", "Call through an interface value whose static type is not inferred (call result, field chain, range or multi-value)"];
    return ["iface-checkout", "Call through an interface value (interface declared in the checkout)"];
  }
  if (tc?.c === "typeparam") return ["typeparam", "Method call on a type-parameter value (through its constraint)"];
  if (flags.includes("builtin") || loc === "builtin") return ["builtin", "Builtin function or predeclared name"];
  if (has("local") || tc?.c === "funcvalue")
    return has("local") ? ["callback-param", "Call of a function-typed parameter, result or receiver (callback)"]
      : ["func-variable", "Call of a function value held in a variable or field"];
  if (tc?.c === "conversion" || (kind === "calls" && shape === "unknown" && tc?.c === undefined && /^\*/.test(link.target ?? "")))
    return ["conversion", "Conversion to a parenthesised or pointer type, `(*T)(x)`"];
  if (tc?.c === "funclit" || tc?.c === "dynamic") return ["returned-func", "Call of a returned or literal function value, `f(x)()`"];
  if (shape === "sel(val)" && receiver === "local-type" && (embedsLibrary || ((has("library-member-unproven") || library(loc)))))
    return ["promoted-library-member", "Field or method promoted from a library type embedded in a checkout struct"];
  // One feature whatever go/types says of the library (std or dependency).
  if (has("library-member-unproven") || (library(loc) && /^sel/.test(shape)))
    return ["library-member", "Field or method of a value whose declared type is a library type (e.g. *cobra.Command, http.Header); declaring owner not provable from the checkout"];
  if (flags.includes("overflow") && (shape === "name" || shape === "?" || kind === "receiver"))
    return ["build-alternatives-overcap", "Name declared in more build-constraint alternatives than the candidate cap (generated per-OS/arch files)"];
  if (flags.includes("overflow")) return ["overflow", "Method name on a value of unknown type, over the candidate cap"];
  if (has("receiver-type-unknown")) return ["receiver-unknown", "Method name on a value of unknown type (name-only candidate set)"];
  if (/^sel\((sel\()*call/.test(shape) && resultIndex > 0)
    return ["multi-value-result-member", "Field or method of a later result of a multi-value call (`a, b := f()`)"];
  if (/^sel\((sel\()*call/.test(shape)) return ["call-result-member", "Field or method of a call result whose type is not inferred (chained call)"];
  if (/^sel\(.*(val|var|elem|cont)/.test(shape)) return ["typed-value-member", "Field or method of a typed local value that is not found (promotion, alias or generic type)"];
  if (shape === "call" || shape === "val") return ["func-variable", "Call of a function value held in a variable or field"];
  if (shape === "localtype") return ["local-type", "Conversion or literal of a function-local type"];
  if (shape === "name") return ["unqualified-name", "Unqualified name not found in package scope"];
  if (/^sel\(name\)/.test(shape) || (kind === "references" && shape === "?"))
    return importUnresolved && vendored ? ["vendored-imports", "Code in vendor/: imports of other vendored packages not resolved (Go vendoring)"]
      : importUnresolved ? ["import-module-unproven", "Name from a package whose providing module is not proven (two required modules share the path prefix, e.g. a nested-module split)"]
      : qualifier === "std" ? ["qualified-std", "Name from an imported standard-library package not linked"]
      : qualifier === "dependency" ? ["qualified-dependency", "Name from an imported dependency package not linked (import itself linked)"]
      : qualifier === "checkout" ? ["qualified-checkout", "Name from an imported checkout or vendored package not found"]
      : shape === "?" ? ["type-reference", "Unqualified type or value reference not found"]
      : ["package-variable-member", "Field or method of a package-level variable (`v.M()` where v is a variable, not a package)"];
  if (shape === "unknown") return ["other-expression", "Callee expression not modelled (index, slice, composite)"];
  if (kind === "references") return ["type-reference", "Type or value reference not found"];
  return ["other", "Other"];
}
