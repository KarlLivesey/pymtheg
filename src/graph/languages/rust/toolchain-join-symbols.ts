// SPDX-License-Identifier: MIT
/** SCIP symbol categories, library declaring paths and link name sites (C-19, D24). */
import { posix } from "node:path";
import type { ParsedSymbol, ScipDocument } from "./scip.js";
import type { SelectedTarget } from "./toolchain-join.js";

/** A SCIP symbol's category. Locals cover bindings and generic parameters. */
export function category(p: ParsedSymbol): string {
  if (p.local) return "local";
  if (p.path.length === 1 && p.path[0] === "crate") return "crate-root";
  return (
    (
      {
        namespace: "module",
        type: "type",
        term: "value",
        method: "fn",
        macro: "macro",
        meta: "attr-macro",
        typeparam: "type",
        param: "local",
      } as Record<string, string>
    )[p.kinds[p.kinds.length - 1] ?? ""] ?? "other"
  );
}
/**
 * C-43 review: the graph symbol kinds a SCIP descriptor category can name.
 * The declaration's name is not enough: `pub mod e_width { accessor!(e_width); }`
 * declares a module and, inside it, a function of the same name at one
 * position, and `e_width::e_width()` names the function.
 */
export const GRAPH_KINDS: Record<string, ReadonlySet<string>> = {
  module: new Set(["module"]),
  type: new Set(["struct", "enum", "variant", "trait", "type", "union"]),
  fn: new Set(["function", "method"]),
  value: new Set(["const", "static", "variant", "struct", "function", "field"]),
  macro: new Set(["macro", "function"]),
  "attr-macro": new Set(["macro", "function"]),
};

export const STD = new Set(["std", "core", "alloc", "proc_macro", "test"]);

/** Rebase exactly the one verified binary root. Other paths make no offers. */
export function selectedDocument(
  documents: readonly ScipDocument[],
  target: SelectedTarget,
): ScipDocument | undefined {
  const matches = documents.filter(
    (doc) => posix.normalize(doc.path) === target.document,
  );
  const doc = matches[0];
  if (
    matches.length !== 1 ||
    doc?.path !== target.document ||
    STD.has(target.package.replace(/-/g, "_"))
  )
    return;
  const definitions = doc.occurrences.filter(
    (o) => o.roles & 1 && !o.symbol.startsWith("local "),
  );
  const owner = `rust-analyzer cargo ${target.package} ${target.version} `;
  if (
    !definitions.length ||
    !definitions.every((o) => o.symbol.startsWith(owner))
  )
    return;
  return { ...doc, path: target.source };
}
const bare = (name: string) => name.replace(/<.*$/s, "").trim();

/**
 * D24: the normalised declaring path of a SCIP symbol in its crate. Module
 * segments are joined with `::`. An inherent impl's item is
 * `module::Type::item`, a trait impl's `<module::Type as Trait>::item`, with
 * generic arguments dropped. A trait impl's bare self name is ambiguous:
 * SCIP encodes a concrete type and a blanket parameter identically. Such
 * owners are withheld, whatever their spelling. Inherent impls cannot be
 * on a type parameter (Rust E0118), so their owner is concrete. A trait impl
 * with a simple type constructor (`Type<...>`) is also concrete;
 * Rust has no higher-kinded type parameters. Preserve structural owners
 * literally, including array lengths and raw pointer mutability.
 */
export function libraryPath(p: ParsedSymbol): string | undefined {
  const modules: string[] = [];
  let i = 0;
  while (i < p.path.length && p.kinds[i] === "namespace")
    modules.push(p.path[i++]!);
  if (i >= p.path.length) return undefined;
  const prefix = (name: string) => [...modules, name].join("::");
  if (p.path[i] === "impl" && p.kinds[i] === "type") {
    const writtenSelf = p.kinds[i + 1] === "typeparam" ? p.path[i + 1]! : "";
    const self = bare(writtenSelf);
    if (!self) return undefined;
    const trait =
      p.kinds[i + 2] === "typeparam" ? bare(p.path[i + 2]!) : undefined;
    // A structural self type cannot be a blanket parameter. Keep the
    // compiler's declaring modules and require a method directly under
    // the inherent impl. A trait impl has another descriptor.
    if (
      (p.crate === "core" || p.crate === "alloc") &&
      p.version === `https://github.com/rust-lang/rust/library/${p.crate}` &&
      p.descriptorsComplete === true &&
      ((modules.length === 1 &&
        modules[0] === "slice" &&
        writtenSelf === "[T]") ||
        /^\[[A-Za-z_]\w*; [A-Za-z_]\w*\]$/.test(writtenSelf) ||
        /^\*(?:const|mut) [A-Za-z_]\w*$/.test(writtenSelf)) &&
      p.path.length === i + 3 &&
      p.kinds.length === p.path.length &&
      p.kinds[i + 2] === "method"
    )
      return `${prefix(writtenSelf)}::${p.path[i + 2]!}`;
    // A same-named type occurrence elsewhere cannot disambiguate a generic
    // parameter shadowing it in this impl. The index has no external impl
    // declarations, so a bare trait-impl owner has no proof here.
    const nominal = /^[A-Za-z_][A-Za-z0-9_]*(?:<.*>)?$/s;
    if (!nominal.test(writtenSelf)) return undefined;
    if (trait && !writtenSelf.includes("<")) return undefined;
    const rest = p.path.slice(i + (trait ? 3 : 2));
    if (!rest.length) return undefined;
    const owner = trait ? `<${prefix(self)} as ${trait}>` : prefix(self);
    return [owner, ...rest].join("::");
  }
  return [...modules, ...p.path.slice(i)].join("::");
}

/** What each link kind may name (C-19). Other kinds take no answer. */
export const KINDS: Record<string, ReadonlySet<string>> = {
  calls: new Set(["fn", "type"]),
  macros: new Set(["macro", "attr-macro"]),
  types: new Set(["type"]),
  values: new Set(["value", "type", "fn"]),
  patterns: new Set(["type", "value"]),
  implements: new Set(["type"]),
  imports: new Set(["type", "value", "fn", "macro", "attr-macro"]),
};

export const lastSegment = (name: string): string => {
  let n = name.replace(/!$/, "");
  n = n.replace(/<[^<>]*>/g, "").replace(/<[^<>]*>/g, "");
  const parts = n.split(/::|\./);
  return (parts[parts.length - 1] ?? "").replace(/^r#/, "").trim();
};

/** The UTF-16 range of the written name's last segment at the end of a link. */
export function nameSite(
  text: string,
  range: { start: number; end: number },
  targetName: string,
): { s: number; e: number } | null {
  let s = text.slice(range.start, range.end);
  for (;;) {
    const before = s;
    s = s
      .replace(/\s+$/, "")
      .replace(/!$/, "")
      .replace(/\s+as\s+(r#)?\w+$/, "");
    if (s.endsWith(">")) {
      let d = 0;
      let k = s.length - 1;
      for (; k >= 0; k--) {
        if (s[k] === ">") d++;
        else if (s[k] === "<") d--;
        if (d === 0) break;
      }
      if (k > 0) s = s.slice(0, k).replace(/::$/, "");
    }
    if (s === before) break;
  }
  const want = lastSegment(targetName);
  const m = /(r#)?([A-Za-z_][A-Za-z0-9_]*)$/.exec(s);
  if (!m || m[2] !== want) return null;
  const end = range.start + s.length;
  return { s: end - m[0].length, e: end };
}
