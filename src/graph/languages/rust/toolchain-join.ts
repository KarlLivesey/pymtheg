// SPDX-License-Identifier: MIT
/**
 * C-43: join rust-analyzer's SCIP index to the snapshot's parsed Rust links
 * with the strict join of C-19. A link takes the
 * toolchain's answer only from the occurrence at its own name site (the
 * written name's last segment at the end of the link's range, after a
 * trailing `!`, `as alias` or generic arguments), and only when that is the
 * one symbol there and it passes every gate:
 *   kind        the symbol's kind fits the link kind
 *   import      a `use` answered with a module is not credited (SCIP gives
 *               one symbol per occurrence and cannot show that a same-named
 *               function or macro is not imported too)
 *   extern      `extern crate` lines and crate-root answers are not credited
 *   collision   a symbol defined more than once in the index names no single
 *               declaration
 *   proc-macro  a non-macro item of a proc-macro crate, referenced from
 *               another package, is not credited
 *   trait       a method named under its trait (`x.go()` with `T: Go`,
 *               `&dyn Go`, or a default body) is answered with that
 *               declaration, as a call through an interface is in Go and
 *               TypeScript, and marked: an impl may run instead
 *   local       a value or type reference needs its exact captured binding
 *               and existing owner (C-77)
 * The gates that need the source-only answer and the cfg conditions run in
 * the analysis (index.ts). SCIP positions are UTF-8 bytes within lines;
 * Pymtheg ranges are UTF-16 offsets, converted per file.
 *
 * Checkout answers are returned as targets. An answer naming another crate
 * is returned as a library key (D24): the unit (a dependency's package, or
 * a standard-library crate) and the normalised declaring path
 * (`libraryPath`, or `implOwner` where only the library's source can tell a
 * type from a type parameter). Fields and crate roots are not keyed.
 */
import type { ParseResult } from "../../types.js";
import {
  builtinAttributes,
  moduleAttributeNames,
} from "./toolchain-builtin-attributes.js";
import {
  implOwner,
  type LibraryImpls,
  libraryStruct,
} from "./library-impls.js";
import { groupEnd, withoutTexts } from "./macro-builds.js";
import { parseSymbol, type ScipDocument } from "./scip.js";
import { cargoVersion, fromElsewhere } from "./toolchain-cargo.js";
import {
  category,
  GRAPH_KINDS,
  KINDS,
  libraryPath,
  lastSegment,
  nameSite,
  STD,
} from "./toolchain-join-symbols.js";
import {
  type FileText,
  type Occurrence,
  openFileText,
  textByte,
  textLineAt,
  textOffset,
  textSlice,
  textUnit,
} from "./toolchain-join-text.js";
import { openDerives, type DerivedFor } from "./toolchain-derives.js";
import { openUnwritten } from "./toolchain-unwritten.js";
import type { KeptNames } from "./toolchain-expansions.js";
import { namesImpl, selfTypes } from "./toolchain-self-type.js";
import {
  createTraceRecorder,
  indexOccurrences,
  recordTrace,
  symbolAt,
  symbolsByFile,
} from "./toolchain-join-trace.js";

export {
  lastSegment,
  libraryPath,
  nameSite,
  selectedDocument,
} from "./toolchain-join-symbols.js";

export interface JoinFile {
  path: string;
  text: string;
  result: Pick<ParseResult, "symbols" | "links" | "data">;
  /** The graph id of each of result.symbols, in order. */
  symbolIds: readonly string[];
}

export interface JoinFacts {
  procMacroPackages: readonly string[];
  /** `name version` keys more than one package has (see CargoFacts). */
  ambiguousCrates?: readonly string[];
  /**
   * Files of runs without our project file, which marks no version, and the
   * packages some run has from elsewhere: there such a key may name either
   * that package or the checkout's own.
   */
  unmarked?: { files: ReadonlySet<string>; outside: ReadonlySet<string> };
  selected?: SelectedTarget;
  /** For a package below the checkout's root, whose run marks versions: the
   * graph id of an item in a crate that it names by path, or why none. */
  beside?: (symbol: string) => { id: string } | { why: string };
  /** The library source that says which impl a bare owner's name means. */
  libraryImpls?: LibraryImpls;
  /** The names attribute macros kept, by file (toolchain-expansions). */
  expansions?: Readonly<Record<string, readonly KeptNames[]>>;
}

export interface SelectedTarget {
  /** The binary source relative to the Cargo invocation and the checkout. */
  document: string;
  source: string;
  package: string;
  version: string;
  name: string;
}

/**
 * C-43 design B: one binding on an answered link's trace, as rust-analyzer
 * resolved it in its one configuration: a checkout item (its graph id), an
 * item of the checkout's crates with no declaration the graph has (macro
 * output), a named field (the graph id of the type declaring it, and its
 * name), a local binding (and whether its definition is in the index), or
 * an item of another crate.
 */
export type TraceEntry =
  | { k: "item"; id: string; written?: string }
  | { k: "generated" }
  | { k: "field"; owner: string; name: string }
  | { k: "local"; defined: boolean }
  | { k: "library"; crate: string };
export interface LinkTrace {
  /** A method call or field through an inferred type (`x.m`, `a.b().c`). */
  receiver: boolean;
  /** The answer is a trait's own method: which impl runs is not said. */
  dispatch?: true;
  /** The answer is the type: this method of it is in no code that was read
   * (toolchain-unwritten.ts). */
  unwritten?: string;
  /** Receiver-typed: the graph id of the enclosing function, when known. */
  enclosing?: string;
  /** For `Self`: the index of the link of the type in its impl's header. */
  header?: number;
  /** A second pass can fill one missing site in an otherwise indexed file. */
  configuration?: string;
  /**
   * The attributes, as written, that leave this name as it is: macros whose
   * expansion kept it, and the language's own (toolchain-builtin-attributes).
   */
  keptBy?: string[];
  functionKey?: string;
  /** A path's trace. */
  entries?: TraceEntry[];
  /** Receiver-typed: how many of the enclosing function's trace come first. */
  upTo?: number;
}

export interface JoinOutcome {
  /** Per file, per parsed link index: the checkout symbol the toolchain names. */
  answers: Map<string, Map<number, string>>;
  /** Checkout offers proved by a captured local or generic binding. */
  localAnswers: Map<string, Set<number>>;
  /** Per file, per parsed link index: the library key the toolchain names (D24). */
  libraryAnswers: Map<string, Map<number, LibraryKey>>;
  /**
   * Per file, per answered link index: the bindings its site passes through
   * (design B). A path's trace is every occurrence inside the written path;
   * a receiver-typed link's is every occurrence in the enclosing function
   * from its start to the site (signature, parameters, `let` initialisers
   * and everything they name): an over-approximation of the receiver trace.
   */
  traces: Map<string, Map<number, LinkTrace>>;
  /**
   * Per enclosing function (graph id): every binding named in it, in order
   * of first occurrence, with that position (a receiver link's trace is the
   * prefix before its site).
   */
  functionTraces: Map<string, { entries: TraceEntry[]; at: number[] }>;
  /** Where these documents declare a symbol, if one place does and the graph
   * has it. */
  declared: (symbol: string) => { path: string; id: string } | undefined;
  /** With `explain`: every parsed link's join outcome, by file, in link order. */
  reasons?: Map<string, string[]>;
  /** Why links took no answer, and answers not applied (library, generated). */
  counts: Record<string, number>;
  documents: number;
  duplicateDocuments: ReadonlySet<string>;
  /** Per file, the code the configuration switches off, in text offsets. */
  switchedOff: Map<string, [start: number, end: number][]>;
}

/** A library answer's key (D24), before the analysis gates and the version. */
export interface LibraryKey {
  ecosystem: "cargo" | "rust-std";
  unit: string;
  symbol: string;
  /** The version SCIP names (the resolved one for a dependency; a URL for std). */
  scipVersion: string;
  /** The project's type whose derive writes the method that is called. */
  derivedFor?: DerivedFor;
}

/** Each name's byte offset, with the written attributes that kept it. */
function keptNames(
  file: JoinFile,
  text: FileText,
  expansions: readonly KeptNames[] = [],
): Map<number, string[]> {
  const kept = new Map<number, string[]>();
  if (!expansions.length) return kept;
  const written = (
    file.result.data as
      | { opaqueAttributes?: { start: number; name: string }[] }
      | undefined
  )?.opaqueAttributes;
  const names = new Map(
    written?.map(({ start, name }) => [textByte(text, start), name]),
  );
  for (const { attribute, kept: starts } of expansions) {
    const name = names.get(attribute);
    if (name === undefined) continue;
    for (const start of starts) {
      const by = kept.get(start);
      if (by) by.push(name);
      else kept.set(start, [name]);
    }
  }
  return kept;
}

/** The link of the type an impl is written for, and where its name stands. */
type Header = {
  link: JoinFile["result"]["links"][number];
  index: number;
  s: number;
  e: number;
};

/**
 * Whether what is declared there is a parameter of this `async fn`. Its body
 * is a block of its own to rust-analyzer: a parameter used in it is a second
 * local, which it never defines, beside the one it defines at the parameter.
 */
const isAsyncParameter = (
  file: JoinFile,
  owner: JoinFile["result"]["symbols"][number] | undefined,
  at: number,
) =>
  !!owner &&
  (owner.data as { async?: boolean } | undefined)?.async === true &&
  owner.range.start < at &&
  !file.text.slice(owner.range.start, at).includes("{");

/** What a glob is of: the path before its `*`, and where it stands. */
function globbed(text: string, link: JoinFile["result"]["links"][number]) {
  const path = /^(.*\S)\s*::\s*\*$/s;
  const { start, end } = link.range;
  const written = path.exec(text.slice(start, end));
  const named = path.exec(link.targetName);
  return written && named
    ? {
        targetName: named[1]!,
        range: { start, end: start + written[1]!.length },
      }
    : undefined;
}

/** A macro call up to its bracket; a name in its text, and what follows. */
const MACRO_CALL = /[\w$]\s*!\s*(?:\w+\s*)?(?=[([{])/g;
const NAME_IN_CALL =
  /(?<![\w$"']|::\s*|(?<!\.)\.\s*)([\p{ID_Start}_]\w*)\s*(::)?/gu;

/**
 * How a file uses the names it writes alone or first in a path: only before
 * `::` (`path`), which is what a module is for, or in another way too. An
 * import can bring a function or a macro of a module's name with it. In a macro
 * call's text no link says what a name is.
 */
function usesOfNames(f: JoinFile): Map<string, "path" | "other"> {
  const out = new Map<string, "path" | "other">();
  const note = (name: string, path: boolean) => {
    if (!path) out.set(name, "other");
    else if (!out.has(name)) out.set(name, "path");
  };
  for (const { kind, targetName } of f.result.links) {
    if (kind === "imports" || kind === "contains") continue;
    const [, name, more] =
      /^\s*(?:r#)?([\p{ID_Start}_]\w*)\s*(::)?/u.exec(targetName) ?? [];
    if (name) note(name, !!more);
  }
  let after = 0;
  for (const { index, 0: opening } of f.text.matchAll(MACRO_CALL)) {
    if (index < after) continue;
    const from = index + opening.length;
    after = groupEnd(f.text, from);
    const call = withoutTexts(f.text.slice(from, after));
    for (const [, name, more] of call.matchAll(NAME_IN_CALL))
      note(name!, !!more);
  }
  return out;
}

/** What a file's sorted occurrences say of exactly these bytes. */
function occurrencesAt(list: readonly Occurrence[], s: number, e: number) {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid]!.s < s) lo = mid + 1;
    else hi = mid;
  }
  const at: Occurrence[] = [];
  for (let i = lo; i < list.length && list[i]!.s === s; i++)
    if (list[i]!.e === e) at.push(list[i]!);
  return at;
}

export function joinScip(
  documents: readonly ScipDocument[],
  files: readonly JoinFile[],
  facts: JoinFacts,
  /** Also return each link's outcome (for measurement). */
  explain = false,
  /** Sites absent from an indexed document, for the opt-in second pass. */
  missingSites?: Map<string, number[]>,
): JoinOutcome {
  const counts: Record<string, number> = {};
  const count = (key: string) => (counts[key] = (counts[key] ?? 0) + 1);
  const texts = new Map(files.map((f) => [f.path, openFileText(f.text)]));
  const procMacro = new Set(facts.procMacroPackages);
  // Sol review of 3d7fe37e, item 1: a `name version` more than one package
  // has (a checkout package and a registry one): SCIP names both alike.
  const shared = new Set(facts.ambiguousCrates ?? []);
  const scip = indexOccurrences(documents, texts);
  const { defs, defCount, occurrences, checkoutCrates, fileCrate } = scip;
  const ambiguous = (path: string, key: string) =>
    shared.has(key) ||
    (!!facts.unmarked?.files.has(path) &&
      facts.unmarked.outside.has(key) &&
      checkoutCrates.has(key));
  const { seen, duplicateDocuments } = scip;
  const symbols = symbolsByFile(files, texts);
  const derived = openDerives(files, texts, scip);
  const unwritten = openUnwritten(files, defs);
  const tracer = createTraceRecorder(scip, texts, symbols, ambiguous);
  const declared = (symbol: string) => {
    const def = defs.get(symbol);
    if (!def || defCount.get(symbol) !== 1) return undefined;
    const found = symbolAt(
      symbols,
      def.path,
      def.s,
      textSlice(texts.get(def.path)!, def.s, def.e).replace(/^r#/, ""),
      GRAPH_KINDS[category(parseSymbol(symbol))],
    );
    return found && { path: def.path, id: found.id };
  };
  // ---- every parsed link
  const answers = new Map<string, Map<number, string>>();
  const localAnswers = new Map<string, Set<number>>();
  const libraryAnswers = new Map<string, Map<number, LibraryKey>>();
  const reasons = explain ? new Map<string, string[]>() : undefined;
  const offer = (file: string, index: number, id: string) => {
    let group = answers.get(file);
    if (!group) answers.set(file, (group = new Map<number, string>()));
    group.set(index, id);
  };
  const offerLibrary = (file: string, index: number, key: LibraryKey) => {
    let group = libraryAnswers.get(file);
    if (!group)
      libraryAnswers.set(file, (group = new Map<number, LibraryKey>()));
    group.set(index, key);
  };
  const onModules = moduleAttributeNames(files);
  for (const f of files) {
    const t = texts.get(f.path)!;
    const list = occurrences.get(f.path);
    // Where two runs index a file, one's answer at an attribute is not enough.
    const builtin =
      list && facts.libraryImpls && !duplicateDocuments.has(f.path)
        ? builtinAttributes(f, t, list, facts.libraryImpls, onModules)
        : () => [];
    let ownerIndices: Map<string, number> | undefined;
    const kept = keptNames(f, t, facts.expansions?.[f.path]);
    const selfType = selfTypes(f);
    let uses: ReturnType<typeof usesOfNames> | undefined;
    const usesOf = (name: string) => (uses ??= usesOfNames(f)).get(name);
    const trace = (
      index: number,
      siteStart: number,
      end: number,
      dispatch = false,
      /** For `Self`: the type's name in the impl's header. */
      header?: Header,
    ) => {
      const from = header ?? {
        link: f.result.links[index]!,
        s: siteStart,
        e: end,
      };
      recordTrace(tracer, f, from.link, index, from.s, from.e);
      const recorded = tracer.traces.get(f.path)!.get(index)!;
      const inHeader = header && kept.get(textByte(t, header.s));
      const keptBy = [
        ...(kept.get(textByte(t, siteStart)) ?? []).filter(
          (name) => !header || inHeader?.includes(name),
        ),
        ...builtin(siteStart),
      ];
      if (keptBy.length) recorded.keptBy = keptBy;
      if (dispatch) recorded.dispatch = true;
      if (header) recorded.header = header.index;
    };
    f.result.links.forEach((link, index) => {
      const why = ((): string => {
        const allowed = KINDS[link.kind];
        if (!allowed) return "none:kind-not-joined";
        if (!list) return "none:file-not-indexed";
        const glob = link.kind === "imports" && globbed(f.text, link);
        const site = glob
          ? nameSite(f.text, glob.range, glob.targetName)
          : nameSite(f.text, link.range, link.targetName);
        if (!site) return "none:no-name-site";
        const s = textByte(t, site.s);
        const e = textByte(t, site.e);
        const at = occurrencesAt(list, s, e);
        // A pass that has the code on knows better than one that has not.
        if (
          missingSites &&
          !duplicateDocuments.has(f.path) &&
          at.every((o) => o.inactive)
        ) {
          let missing = missingSites.get(f.path);
          if (!missing) missingSites.set(f.path, (missing = []));
          missing.push(index);
        }
        if (!at.length) return "none:no-occurrence-at-site";
        if (new Set(at.map((o) => o.symbol)).size > 1)
          return "none:several-symbols-at-site";
        let best = at.find((o) => !o.def) ?? at[0]!;
        let p = parseSymbol(best.symbol);
        // `Self` in an impl: the answer at the type's name in its header.
        let header: Header | undefined;
        if (
          link.kind === "types" &&
          link.targetName === "Self" &&
          namesImpl(p)
        ) {
          const named = selfType(link, p);
          const written =
            named && nameSite(f.text, named.link.range, named.link.targetName);
          const type =
            written &&
            occurrencesAt(list, textByte(t, written.s), textByte(t, written.e));
          if (!type?.length || new Set(type.map((o) => o.symbol)).size > 1)
            return "none:self-type";
          header = { ...named!, s: written!.s, e: textByte(t, written!.e) };
          best = type[0]!;
          p = parseSymbol(best.symbol);
          if (p.local) return "none:self-type";
        }
        const cat = category(p);
        if (p.local) {
          if (link.kind !== "values" && link.kind !== "types")
            return "none:local";
          if (duplicateDocuments.has(f.path))
            return "none:local-duplicate-document";
          if (
            at.some((o) => o.def) ||
            best.symbol === "local " ||
            site.s !== link.range.start ||
            site.e !== link.range.end
          )
            return "none:local-reference-site";
          const data = link.data as
            | {
                localBinding?: { name: string; start: number; end: number };
                stdFallbackLocalUnknown?: boolean;
                typeParameter?: { name: string; start: number; end: number };
                typeParameterNamespace?: string;
                typeParameterOwner?: string;
                namespaceUnknown?: boolean;
              }
            | undefined;
          const namespace = link.kind === "values" ? "value" : "type";
          const binding =
            namespace === "value" ? data?.localBinding : undefined;
          const parameter =
            data?.typeParameterNamespace === namespace
              ? data.typeParameter
              : undefined;
          const anchor = binding ?? parameter;
          ownerIndices ??= new Map(
            f.result.symbols.map((symbol, i) => [symbol.key, i]),
          );
          const owned =
            f.result.symbols[ownerIndices.get(link.sourceKey ?? "") ?? -1];
          const moved =
            binding &&
            !defCount.has(best.key) &&
            !data?.stdFallbackLocalUnknown &&
            isAsyncParameter(f, owned, binding.start)
              ? occurrencesAt(
                  list,
                  textByte(t, binding.start),
                  textByte(t, binding.end),
                )
              : [];
          const key = moved.length === 1 ? moved[0]!.key : best.key;
          const def = defs.get(key);
          if (!def || def.path !== f.path || defCount.get(key) !== 1)
            return "none:local-definition";
          if (!anchor || data?.namespaceUnknown || (binding && parameter))
            return "none:local-anchor";
          const written = f.text.slice(site.s, site.e).replace(/^r#/, "");
          if (
            link.targetName !== written ||
            anchor.name !== written ||
            !Number.isSafeInteger(anchor.start) ||
            !Number.isSafeInteger(anchor.end) ||
            anchor.start < 0 ||
            anchor.end > f.text.length ||
            anchor.start >= anchor.end ||
            textByte(t, anchor.start) !== def.s ||
            textByte(t, anchor.end) !== def.e ||
            f.text.slice(anchor.start, anchor.end).replace(/^r#/, "") !==
              written
          )
            return "none:local-anchor-mismatch";
          const ownerKey = binding ? link.sourceKey : data?.typeParameterOwner;
          const ownerIndex = ownerKey ? ownerIndices.get(ownerKey) : undefined;
          if (ownerIndex === undefined) return "none:local-owner";
          const owner = f.result.symbols[ownerIndex]!;
          if (
            (binding && owner.kind !== "function" && owner.kind !== "method") ||
            owner.range.start > Math.min(anchor.start, site.s) ||
            owner.range.end < Math.max(anchor.end, site.e)
          )
            return "none:local-owner";
          const id = f.symbolIds[ownerIndex];
          if (!id) return "none:local-owner";
          offer(f.path, index, id);
          let locals = localAnswers.get(f.path);
          if (!locals) localAnswers.set(f.path, (locals = new Set()));
          locals.add(index);
          trace(index, site.s, e);
          return binding
            ? "answer:local-binding"
            : `answer:${namespace === "type" ? "type" : "const"}-parameter`;
        }
        if (
          /^\s*(pub(\([^)]*\))?\s+)?extern\s+crate\b/.test(
            textLineAt(t, link.range.start),
          ) ||
          cat === "crate-root"
        )
          return "filter:extern-crate";
        const def = defs.get(best.key);
        if ((defCount.get(best.key) ?? 0) > 1) return "filter:collision";
        if (link.kind === "imports" && cat === "module" && !glob) {
          const alias = (link.data as { alias?: string } | undefined)?.alias;
          if (usesOf(alias ?? lastSegment(link.targetName)) !== "path")
            return "filter:import-names-module";
        }
        // Before `::*` stands a module or an enum.
        if (!allowed.has(cat) || (glob && cat !== "module" && cat !== "type"))
          return "filter:kind-incompatible";
        if (
          cat !== "macro" &&
          cat !== "attr-macro" &&
          procMacro.has(p.crate) &&
          fileCrate.get(f.path) !== p.crate
        )
          return "filter:proc-macro-crate-item";
        const n = p.kinds.length;
        // A method named under its trait (`Trait#m().`, not
        // `impl#[T][Trait]m().`): dispatch, or a default body.
        const dispatch =
          p.kinds[n - 1] === "method" &&
          p.kinds[n - 2] === "type" &&
          p.path[n - 2] !== "impl";
        if (ambiguous(f.path, `${p.crate} ${p.version}`))
          return "none:ambiguous-package";
        if (!def) {
          // A crate of the checkout, by its path: one that was published has
          // a mark in its version, whatever its name is.
          if (
            facts.beside &&
            !STD.has(p.crate) &&
            !fromElsewhere(p.version) &&
            !checkoutCrates.has(`${p.crate} ${p.version}`)
          ) {
            const item = facts.beside(best.symbol);
            if ("why" in item) return `unapplied:beside:${item.why}`;
            offer(f.path, index, item.id);
            trace(index, site.s, e, dispatch, header);
            return dispatch ? "answer:trait-method" : "answer:beside";
          }
          if (checkoutCrates.has(`${p.crate} ${p.version}`)) {
            const method = derived(best.symbol, p);
            if (!method) {
              const type = unwritten(best.symbol, p);
              const own = type && declared(type)?.id;
              if (!own) return "unapplied:generated";
              offer(f.path, index, own);
              trace(index, site.s, e);
              tracer.traces.get(f.path)!.get(index)!.unwritten = p.last;
              return "answer:unwritten-method";
            }
            const { symbol, type: derivedFor } = method;
            offerLibrary(f.path, index, {
              ...{ ecosystem: "rust-std", unit: "core", symbol },
              ...{ scipVersion: "", derivedFor },
            });
            trace(index, site.s, e);
            return "library:derived";
          }
          // The selected Cargo graph proved a dependency-free binary. An
          // unknown package or another version of the selected package is
          // no evidence of an external library.
          if (
            facts.selected &&
            (!STD.has(p.crate) ||
              !best.symbol.startsWith(`rust-analyzer cargo ${p.crate} `))
          )
            return "none:unproven-package";
          // D24: a library answer, keyed by its unit and declaring path.
          // A member written after "." whose descriptor is a term of a type
          // is a field (no symbol names it); a variant is written after "::".
          if (
            p.kinds[n - 1] === "term" &&
            p.kinds[n - 2] === "type" &&
            p.path[n - 2] !== "impl" &&
            /\.\s*(r#)?[A-Za-z_][A-Za-z0-9_]*\s*$/.test(link.targetName)
          )
            return "none:library-field";
          const symbol =
            (cat === "module" ? p.path.join("::") : libraryPath(p)) ??
            (facts.libraryImpls &&
              implOwner(facts.libraryImpls, best.symbol, p));
          if (!symbol) return "unapplied:library-owner-unproven";
          if (
            header &&
            !(facts.libraryImpls && libraryStruct(facts.libraryImpls, p))
          )
            return "none:self-type";
          offerLibrary(f.path, index, {
            ecosystem: STD.has(p.crate) ? "rust-std" : "cargo",
            unit: p.crate,
            symbol,
            scipVersion: cargoVersion(p.version),
          });
          // Design B governs library answers too.
          trace(index, site.s, e, dispatch, header);
          return "library";
        }
        const name = textSlice(texts.get(def.path)!, def.s, def.e).replace(
          /^r#/,
          "",
        );
        const found = symbolAt(
          symbols,
          def.path,
          def.s,
          name,
          GRAPH_KINDS[cat],
        );
        if (!found) return "none:no-graph-symbol";
        if (header && !["struct", "enum", "union"].includes(found.kind))
          return "none:self-type";
        offer(f.path, index, found.id);
        trace(index, site.s, e, dispatch, header);
        if (dispatch) return "answer:trait-method";
        // C-43 review: an associated type or const named through a trait
        // (`S::Error`, `Self::SIDES` in generic code) is answered with the
        // trait's declaration, which is what the code names; counted apart.
        if (
          p.kinds[n - 2] === "type" &&
          p.path[n - 2] !== "impl" &&
          (found.kind === "type" || found.kind === "const")
        )
          return "answer:trait-associated";
        return "answer";
      })();
      count(why);
      if (reasons) {
        let list = reasons.get(f.path);
        if (!list) reasons.set(f.path, (list = []));
        list[index] = why;
      }
    });
  }
  return {
    declared,
    answers,
    localAnswers,
    libraryAnswers,
    traces: tracer.traces,
    functionTraces: tracer.functionTraces,
    counts,
    documents: seen.size,
    duplicateDocuments,
    switchedOff: new Map(
      documents.flatMap(({ path, inactive }) => {
        const t = texts.get(path);
        if (!t || !inactive) return [];
        const at = (line: number, column: number) =>
          textUnit(t, textOffset(t, line, column));
        return [
          [
            path,
            inactive.map(([l0, c0, l1, c1]): [number, number] => [
              at(l0, c0),
              at(l1, c1),
            ]),
          ],
        ];
      }),
    ),
    ...(reasons ? { reasons } : {}),
  };
}
