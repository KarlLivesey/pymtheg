// SPDX-License-Identifier: MIT
/** Pure helpers and tables of the Rust resolver that need no resolver state. */
import type { GraphSymbol, Json } from "../../types.js";
import type { Data, Found, Namespace } from "./resolve-types.js";

export const data = (x: { data?: Json }) => (x.data ?? {}) as Data;

export const str = (x: unknown) => (typeof x === "string" ? x : "");

export const compact = (s: string) =>
  s.replace(/\s+/g, "").replace(/\br#/g, "");

export const identifiers = (s: string): string[] =>
  s.match(/[_\p{ID_Start}][_\p{ID_Continue}]*/gu) ?? [];

// Erasure is ONLY for namespace lookup. Method applicability uses the full type.
export const base = (s: string) =>
  compact(s)
    .replace(/::<[\s\S]*>$/, "")
    .replace(/<[\s\S]*>$/, "");

export const withoutLifetimes = (s: string) =>
  s
    .replace(/\br#/g, "")
    .trim()
    .replace(
      /'[_\p{ID_Start}][_\p{ID_Continue}]*(?![_\p{ID_Continue}'])\s*,?/gu,
      "",
    )
    .replace(/,\s*>/g, ">")
    .replace(/<\s*>/g, "");

/** `std::fmt::Display<X>` → `Display`. */
export const lastSegment = (s: string) =>
  compact(s)
    .replace(/<[\s\S]*$/, "")
    .split("::")
    .at(-1)!;

/**
 * C-10: method names of the standard prelude traits (all editions), split by
 * whether a candidate can precede an autoref'd `&self` inherent method (by
 * value) or only a `&mut self` one (by `&self`). A trait in this table counts
 * for a type only when the type implements it in the checkout or derives it;
 * the blanket entries apply to every type. Lists are deliberately broad:
 * a `&mut self` method listed as by-value only blocks more links.
 */
export const iteratorMethods =
  "next next_chunk size_hint count last advance_by nth step_by chain zip intersperse intersperse_with map for_each filter filter_map enumerate peekable skip_while take_while map_while skip take scan flat_map flatten map_windows fuse inspect by_ref collect try_collect collect_into partition partition_in_place is_partitioned try_fold try_for_each fold reduce try_reduce all any find find_map try_find position rposition max min max_by_key max_by min_by_key min_by rev unzip copied cloned cycle array_chunks sum product cmp cmp_by partial_cmp partial_cmp_by eq eq_by ne lt le gt ge is_sorted is_sorted_by is_sorted_by_key next_back advance_back_by nth_back try_rfold rfold rfind into_iter";

export const preludeTraitMethods: Record<
  string,
  { value: string; ref: string }
> = {
  Clone: { value: "", ref: "clone clone_from" },
  Copy: { value: "", ref: "" },
  PartialEq: { value: "", ref: "eq ne" },
  Eq: {
    value: "",
    ref: "eq ne assert_receiver_is_total_eq assert_fields_are_eq",
  },
  PartialOrd: {
    value: "",
    ref: "partial_cmp lt le gt ge __chaining_lt __chaining_le __chaining_gt __chaining_ge",
  },
  Ord: {
    value: "max min clamp",
    ref: "cmp partial_cmp lt le gt ge __chaining_lt __chaining_le __chaining_gt __chaining_ge",
  },
  Default: { value: "", ref: "" },
  Drop: { value: "", ref: "drop" },
  AsRef: { value: "", ref: "as_ref" },
  AsMut: { value: "", ref: "as_mut" },
  Iterator: {
    value: iteratorMethods + " __iterator_get_unchecked",
    ref: "size_hint len is_empty",
  },
  DoubleEndedIterator: { value: iteratorMethods, ref: "" },
  ExactSizeIterator: { value: iteratorMethods, ref: "len is_empty" },
  IntoIterator: { value: "into_iter", ref: "" },
  Extend: { value: "", ref: "extend extend_one extend_reserve" },
  Future: { value: "into_future poll", ref: "poll" },
  IntoFuture: { value: "into_future", ref: "" },
  Fn: { value: "call call_mut call_once", ref: "call" },
  FnMut: { value: "call_mut call_once", ref: "call_mut" },
  FnOnce: { value: "call_once", ref: "" },
};

/** Non-prelude standard traits whose complete method sets are known. */
export const standardTraitMethods: Record<
  string,
  { value: string; ref: string }
> = {
  Hash: { value: "", ref: "hash" },
  Debug: { value: "", ref: "fmt" },
  Display: { value: "", ref: "fmt to_string" },
  Error: { value: "", ref: "source description cause provide" },
  Deref: { value: "", ref: "deref" },
  DerefMut: { value: "", ref: "deref_mut" },
  Borrow: { value: "", ref: "borrow" },
  BorrowMut: { value: "", ref: "borrow_mut" },
  Any: { value: "", ref: "type_id" },
  FromStr: { value: "", ref: "" },
  From: { value: "", ref: "" },
  TryFrom: { value: "", ref: "" },
  Into: { value: "into", ref: "" },
  TryInto: { value: "try_into", ref: "" },
  ToString: { value: "", ref: "to_string" },
  ToOwned: { value: "", ref: "to_owned clone_into" },
  Send: { value: "", ref: "" },
  Sync: { value: "", ref: "" },
  Unpin: { value: "", ref: "" },
  Sized: { value: "", ref: "" },
  Index: { value: "", ref: "index" },
  IndexMut: { value: "", ref: "index_mut" },
  Add: { value: "add", ref: "" },
  Sub: { value: "sub", ref: "" },
  Mul: { value: "mul", ref: "" },
  Div: { value: "div", ref: "" },
  Rem: { value: "rem", ref: "" },
  Neg: { value: "neg", ref: "" },
  Not: { value: "not", ref: "" },
  BitAnd: { value: "bitand", ref: "" },
  BitOr: { value: "bitor", ref: "" },
  BitXor: { value: "bitxor", ref: "" },
  Shl: { value: "shl", ref: "" },
  Shr: { value: "shr", ref: "" },
  // `&mut self` methods never precede an autoref'd inherent method.
  AddAssign: { value: "", ref: "" },
  SubAssign: { value: "", ref: "" },
  MulAssign: { value: "", ref: "" },
  DivAssign: { value: "", ref: "" },
  RemAssign: { value: "", ref: "" },
  BitAndAssign: { value: "", ref: "" },
  BitOrAssign: { value: "", ref: "" },
  BitXorAssign: { value: "", ref: "" },
  ShlAssign: { value: "", ref: "" },
  ShrAssign: { value: "", ref: "" },
  FromIterator: { value: "", ref: "" },
  Sum: { value: "", ref: "" },
  Product: { value: "", ref: "" },
  Binary: { value: "", ref: "fmt" },
  Octal: { value: "", ref: "fmt" },
  LowerHex: { value: "", ref: "fmt" },
  UpperHex: { value: "", ref: "fmt" },
  LowerExp: { value: "", ref: "fmt" },
  UpperExp: { value: "", ref: "fmt" },
  Pointer: { value: "", ref: "fmt" },
  Termination: { value: "report", ref: "" },
  UnwindSafe: { value: "", ref: "" },
  RefUnwindSafe: { value: "", ref: "" },
};

export const blanketValueMethods = new Set(["into", "try_into"]);

export const blanketRefMethods = new Set([
  "to_owned",
  "clone_into",
  "to_string",
  "borrow",
  "borrow_mut",
  "type_id",
]);

/** Attributes that cannot add a trait impl to the item they annotate. */
export const inertItemAttributes = new Set([
  "derive",
  "cfg",
  "cfg_attr",
  "doc",
  "allow",
  "warn",
  "deny",
  "forbid",
  "expect",
  "must_use",
  "repr",
  "non_exhaustive",
  "deprecated",
  "automatically_derived",
  "rustfmt",
  "clippy",
  "serde",
  "default",
]);

/** The result without its failed files (each caller records why). */
export const withoutFailedFiles = (found: Found): Found => {
  const rest = { ...found };
  delete rest.failedFiles;
  return rest;
};

export const unique = (ss: readonly GraphSymbol[]) =>
  ss.length < 2 ? ss.slice() : [...new Map(ss.map((s) => [s.id, s])).values()];

export const emptyLookupList: readonly never[] = Object.freeze([]);

export const accepts = (s: GraphSymbol, ns: Namespace) => {
  if (ns === "any") return true;
  if (data(s).semanticKind === "macro") return ns === "macro" || ns === "value";
  if (data(s).namespaceUnverified && (ns === "macro" || ns === "value"))
    return true;
  if (ns === "macro") return s.kind === "macro";
  if (ns === "importType" && s.kind === "variant") return true;
  if (ns === "type" || ns === "importType")
    return ["module", "struct", "enum", "trait", "type"].includes(s.kind);
  return (
    ["function", "const", "static"].includes(s.kind) ||
    (s.kind === "variant" && data(s).constructorForm !== "named") ||
    (s.kind === "struct" && data(s).constructorForm !== "named")
  );
};

// A proc-macro declaration has one captured function identity, an exported
// macro name, and a function-value facet available only inside its own crate.
export const acceptsAt = (
  s: GraphSymbol,
  ns: Namespace,
  name: string,
  root: string,
  from: string,
) => {
  if (!accepts(s, ns)) return false;
  if (data(s).semanticKind !== "macro") return true;
  const macro = name === str(data(s).exportedMacroName),
    value = root === from && name === s.name;
  return ns === "macro"
    ? macro
    : ns === "value"
      ? value
      : ns === "any"
        ? macro || value
        : false;
};
