// SPDX-License-Identifier: MIT
/** Scope-read traces, lookup merging and visibility. */
import { targetsListed } from "../../target-lists.js";
import type { GraphSymbol } from "../../types.js";
import { type LibraryPath, sameLibraryPath } from "./library.js";
import { memoClear } from "./lookup-memo.js";
import { compact, emptyLookupList, unique } from "./resolve-common.js";
import { broken } from "./resolve-layout.js";
import type { RustResolver } from "./resolve-state.js";
import type { Found, Place, ScopeRead, ScopeTrace } from "./resolve-types.js";

export function lookupText(
  st: RustResolver,
  value: string | undefined,
): string | number | undefined {
  if (value === undefined) return undefined;
  const previous = st.lookupTexts.get(value);
  if (previous !== undefined) return previous;
  if (st.lookupTexts.size === 131_072) return value;
  const id = st.lookupTexts.size + 1;
  st.lookupTexts.set(value, id);
  return id;
}

// A cached ordinary lookup is reusable as long as every macro guard it
// visited gives the same answer. Names and origins are needed only for
// the offline blocker census.
export function scopeTraceOf(
  st: RustResolver,
  found: Found,
): ScopeTrace | undefined {
  return st.scopeAudit ? st.auditedLookupReads.get(found) : found.scopeChanges;
}

export function recordReads(st: RustResolver, trace: ScopeTrace | undefined) {
  if (typeof trace === "number") {
    if (st.scopeMode === "baseline") st.scopeChanges |= trace;
  } else if (st.scopeReads && trace)
    for (const read of trace) st.scopeReads.push(read);
}

export function capturedScopeTrace(
  st: RustResolver,
  start: number,
): ScopeTrace | undefined {
  if (!st.scopeAudit) return st.scopeChanges || undefined;
  if (st.scopeReads && st.scopeReads.length > start) {
    const uniqueReads = [...new Set(st.scopeReads.slice(start))];
    st.scopeReads.length = start;
    for (const read of uniqueReads) st.scopeReads.push(read);
    return uniqueReads;
  }
  return undefined;
}

export function lookupReads<T>(
  st: RustResolver,
  lookup: () => T,
): { result: T; trace?: ScopeTrace } {
  const outerChanges = st.scopeChanges;
  st.scopeChanges = 0;
  const outer = st.scopeReads;
  if (st.scopeAudit) st.scopeReads ??= st.rootScopeReads;
  const start = st.scopeReads?.length ?? 0;
  try {
    const result = lookup();
    const trace = capturedScopeTrace(st, start);
    return trace ? { result, trace } : { result };
  } finally {
    st.scopeChanges |= outerChanges;
    st.scopeReads = outer;
    if (!outer) st.rootScopeReads.length = 0;
  }
}

export function lookupWithReads(st: RustResolver, lookup: () => Found): Found {
  const { result, trace } = lookupReads(st, lookup);
  if (!trace) return result;
  return attachScopeTrace(st, result, trace);
}

export function attachScopeTrace(
  st: RustResolver,
  found: Found,
  trace: ScopeTrace,
): Found {
  if (typeof trace === "number") return { ...found, scopeChanges: trace };
  const captured = { ...found };
  st.auditedLookupReads.set(captured, trace);
  return captured;
}

export function canReuseBaseline(st: RustResolver, result: Found): boolean {
  if (st.scopeMode === "baseline") return true;
  const trace = scopeTraceOf(st, result);
  return (
    !trace || (typeof trace === "number" && !(trace & st.modeBit[st.scopeMode]))
  );
}

export const retryBits = (
  st: RustResolver,
  trace: ScopeTrace | undefined,
): number => (typeof trace === "number" ? trace : 0);

export const auditReads = (
  st: RustResolver,
  trace: ScopeTrace | undefined,
): ScopeRead[] => (Array.isArray(trace) ? trace : []);

export function clearIncompleteLookups(st: RustResolver) {
  memoClear(st.incompleteLookups);
  st.observedIncompleteGuards = new Set();
  st.observedImportProofs = new Set();
  st.lookupRevision++;
}

/**
 * Every lookup answer the decisions keep; the next ones look up again. The
 * numbers of `lookupTexts` stay: a number given twice would join two keys.
 *
 * Each table is made anew, here and wherever the lookups empty one. V8 gives a
 * Map or Set that is emptied, or shrinks, a new table and leaves the old one
 * pointing at it: once one is old enough to wait for a full collection, so does
 * every later one with all it held.
 */
export function clearLookups(st: RustResolver) {
  st.memo = new Map();
  st.retryMemo = new Map();
  st.unprovedImports = new Map();
  clearIncompleteLookups(st);
  st.pathCallCache = new Map();
  st.pathCallHeights = new Map();
  st.typingCache = new Map();
}

export const empty = (st: RustResolver, complete = true): Found => ({
  symbols: emptyLookupList,
  complete,
});

/** Why a lookup that gives no reason of its own is not complete. */
export const UNKNOWN = "namespace/import/alias structure is unknown";

/**
 * Why a link stays open. That a conditional name may be absent says, alone,
 * that every declaration is listed: then what may be missing is said too.
 */
export const openReason = (
  { symbols, unlisted }: Found,
  uncertainty: string,
): string =>
  unlisted && targetsListed({ targets: symbols, uncertainty }) === "all"
    ? `${uncertainty}; ${unlisted}`
    : uncertainty;

export const opaqueLibraryBinding = (
  st: RustResolver,
  scope: string,
): Found => ({
  ...empty(st, false),
  reason: "opaque-item-may-shadow-name",
  ...(st.libraryAudit ? { libraryScopes: [scope] } : {}),
});

export const merge = (st: RustResolver, xs: Found[]): Found => {
  const symbols: GraphSymbol[] = [];
  let causes: string[] | undefined;
  let importNames: Set<string> | undefined;
  let attributes: Set<string> | undefined;
  let reasons: Set<string> | undefined;
  let unlisted: string | undefined;
  let library: LibraryPath | undefined;
  let samePath = true;
  let complete = true;
  let alternatives = false;
  for (const found of xs) {
    for (const symbol of found.symbols) symbols.push(symbol);
    if (found.failedFiles?.length)
      for (const file of found.failedFiles) (causes ??= []).push(file);
    else
      alternatives ||= !!(
        found.symbols.length ||
        found.library ||
        !found.complete
      );
    if (found.possibleImportNames?.length)
      for (const name of found.possibleImportNames)
        (importNames ??= new Set()).add(name);
    if (found.opaqueAttributes?.length)
      for (const attribute of found.opaqueAttributes)
        (attributes ??= new Set()).add(attribute);
    if (found.reason) (reasons ??= new Set()).add(found.reason);
    unlisted ??=
      found.unlisted ?? (found.complete || found.reason ? undefined : UNKNOWN);
    if (st.libraryLookup && found.library) {
      library ??= found.library;
      samePath &&= sameLibraryPath(library, found.library);
    }
    complete &&= found.complete;
  }
  const common = {
    possibleImportNames: importNames ? [...importNames] : emptyLookupList,
    symbols: symbols.length
      ? symbols.length === 1
        ? symbols
        : unique(symbols)
      : emptyLookupList,
    opaqueAttributes: attributes ? [...attributes].sort() : emptyLookupList,
  };
  if (causes)
    return {
      ...(alternatives
        ? { complete: false, reason: "failed-file-unseen-declarations" }
        : broken(st, causes)),
      ...common,
    };
  return {
    ...common,
    complete: samePath && complete,
    ...(library && samePath ? { library } : {}),
    ...(st.libraryAudit && st.libraryLookup
      ? {
          libraryScopes: [...new Set(xs.flatMap((x) => x.libraryScopes ?? []))],
        }
      : {}),
    reason: reasons ? [...reasons].join("; ") : "",
    ...(unlisted ? { unlisted } : {}),
  };
};

export const isDescendant = (st: RustResolver, scope: string, parent: string) =>
  !parent || scope === parent || scope.startsWith(parent + "::");

// C-24: an item visible from a module is visible from every module inside
// it, so only the outermost accessors on a glob chain constrain it. Keeping
// just those (deduplicated, in a fixed order) bounds the chain, so a glob
// cycle still repeats its lookup key and is cut.
export const insideOf = (st: RustResolver, inner: Place, outer: Place) =>
  inner.crate.root === outer.crate.root &&
  isDescendant(st, inner.scope, outer.scope);

export function globAccessors(
  st: RustResolver,
  globModule: Place,
  accessor: Place,
): Place[] {
  const kept: Place[] = [];
  for (const via of [...(accessor.viaGlobs ?? []), accessor]) {
    if (insideOf(st, via, globModule) || kept.some((k) => insideOf(st, via, k)))
      continue;
    for (let i = kept.length - 1; i >= 0; i--)
      if (insideOf(st, kept[i]!, via)) kept.splice(i, 1);
    kept.push(via);
  }
  const order = (p: Place) => `${p.crate.root}|${p.scope}`;
  return kept.sort((a, b) =>
    order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0,
  );
}

export const visibleThroughGlobs = (
  st: RustResolver,
  visibility: string,
  owner: Place,
  importer: Place,
): boolean =>
  visible(st, visibility, owner, importer) &&
  (importer.viaGlobs ?? []).every((via) => visible(st, visibility, owner, via));

export function visible(
  st: RustResolver,
  visibility: string,
  owner: Place,
  importer: Place,
): boolean {
  visibility = compact(visibility);
  if (visibility === "pub") return true;
  if (owner.crate.root !== importer.crate.root) return false;
  if (visibility === "pub(crate)") return true;
  let boundary = owner.scope;
  if (visibility === "pub(super)") boundary = owner.parent?.scope ?? "";
  else if (visibility.startsWith("pub(in")) {
    const path = visibility.slice(6, -1).split("::");
    if (path[0] === "crate") {
      path.shift();
      boundary = path.join("::");
    } else {
      let dest = owner;
      while (path[0] === "super") {
        dest = dest.parent ?? dest;
        path.shift();
      }
      if (path[0] === "self") path.shift();
      boundary = [dest.scope, ...path].filter(Boolean).join("::");
    }
  }
  return isDescendant(st, importer.scope, boundary);
}
