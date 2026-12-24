// SPDX-License-Identifier: MIT
/** Library and macro-scope retries, and the reasons for links left undecided. */
import type { GraphLink, LibraryTarget } from "../../types.js";
import { checkoutFound } from "./resolve-checkout.js";
import { data, str } from "./resolve-common.js";
import { withheld } from "./resolve-decide.js";
import { ownerPlace } from "./resolve-layout.js";
import { itemPresence } from "./resolve-lazy.js";
import { libraryFor } from "./resolve-library.js";
import { prepareMacroScopeEffects } from "./resolve-macro-scope.js";
import { adjustBindings, auditScopeBlockers } from "./resolve-scope-audit.js";
import {
  auditReads,
  clearLookups,
  lookupReads,
  retryBits,
} from "./resolve-scope-reads.js";
import type { RustResolver } from "./resolve-state.js";
import type {
  Data,
  MacroRetry,
  ScopeRead,
  ScopeTrace,
} from "./resolve-types.js";

export function retryMacroScope(
  st: RustResolver,
  {
    link,
    ordinary,
    checkoutChanges,
    libraryChanges,
    libraryEligible,
    fallbackHidLibrary,
  }: MacroRetry,
): void {
  if (link.kind !== "macros" && itemPresence(st, link).length) return;
  for (const mode of ["proven", "assumed"] as const) {
    st.scopeMode = mode;
    try {
      const d = adjustBindings(st, link, data(link));
      // A local binding a statement macro left unproved can be proved once
      // this mode reads what the macro introduces.
      const bindingChanged =
        !!d.blocked !== !!ordinary.blocked ||
        !!d.conditionalBinding !== !!ordinary.conditionalBinding ||
        !!d.localBinding !== !!ordinary.localBinding;
      let canTryLibrary = libraryEligible;
      if (
        bindingChanged ||
        checkoutChanges & st.modeBit[mode] ||
        fallbackHidLibrary
      ) {
        const found = checkoutFound(st, link, d);
        if (found.complete && found.symbols.length === 1) {
          st.resolutions.push({
            linkId: link.id,
            targetId: found.symbols[0]!.id,
          });
          if (link.kind === "implements") st.retriedImpls.add(link.id);
          st.markScopeResult?.(link, mode === "assumed");
          st.missing?.delete(link.id);
          return;
        }
        canTryLibrary =
          !found.symbols.length &&
          !found.failedFiles?.length &&
          !((d.conditions ?? []) as string[]).some((c) => c.includes("?"));
      }
      // The ordinary library lookup already refused this site. When only
      // the checkout guards changed, that refusal still applies.
      if (
        !canTryLibrary ||
        (libraryEligible &&
          !bindingChanged &&
          !(libraryChanges & st.modeBit[mode]))
      )
        continue;
      const library = libraryFor(st, link, d);
      if (!library) continue;
      st.resolutions.push({ linkId: link.id, library });
      st.markScopeResult?.(link, mode === "assumed");
      if (library.symbol) st.missing?.delete(link.id);
      return;
    } finally {
      st.scopeMode = "baseline";
    }
  }
}

/** Files share what was looked up until it is more answers than this. */
const LOOKUPS_KEPT = 8_192;

/**
 * What a file's links still need once the loop has decided them. Nothing is
 * kept that grows with the project: not the links to go back to, and of what
 * was looked up no more than some files' worth.
 */
export function goBack(st: RustResolver): void {
  retryLibrarySites(st);
  reportMissing(st);
  st.missing?.clear();
  if (st.memo.size > LOOKUPS_KEPT) clearLookups(st);
}

/** The library lookups the decision loop left, then the macro-scope retries. */
export function retryLibrarySites(st: RustResolver): void {
  const scopeRetries: MacroRetry[] = [];

  const auditedSites: { link: GraphLink; reads: ScopeRead[] }[] = [];

  for (const {
    link,
    data,
    libraryEligible,
    retry,
    adjusted,
    trace,
    selected,
    associatedFallback = false,
    resolveOnly = false,
  } of st.librarySites) {
    if (st.libraryAudit) st.libraryRefusals = [];
    const captured: {
      result?: LibraryTarget | undefined;
      trace?: ScopeTrace;
    } = libraryEligible
      ? lookupReads(st, () => libraryFor(st, link, data))
      : {};
    const library = captured.result;
    // The crate is proven but its source is not downloaded: that is why
    // the link names no item.
    if (library && st.libraryUndownloaded && !resolveOnly)
      st.uncertain?.(link, [], "dependency-not-downloaded");
    const checkoutChanges = retryBits(st, trace);
    const libraryChanges = retryBits(st, captured.trace);
    // An empty ordinary call result already allowed the library lookup.
    // Skipping the associated fallback matters by itself only when its
    // checkout candidates prevented that lookup.
    const fallbackHidLibrary = associatedFallback && !libraryEligible;
    if (library) {
      if (st.derived || !st.uncertain)
        st.resolutions.push({ linkId: link.id, library });
      if (
        library.symbol &&
        !(resolveOnly && st.missing?.get(link.id)?.reason !== undefined)
      )
        st.missing?.delete(link.id);
    } else if (
      !st.scopeAudit &&
      // A library lookup can meet macro scopes that the checkout lookup
      // never read, through globs in other modules.
      (retry || libraryChanges) &&
      !st.libraryAudit &&
      (checkoutChanges || libraryChanges || adjusted || fallbackHidLibrary)
    )
      scopeRetries.push({
        link,
        ordinary: data,
        checkoutChanges,
        libraryChanges,
        libraryEligible,
        fallbackHidLibrary,
      });
    if (selected)
      auditedSites.push({
        link,
        reads: [...auditReads(st, trace), ...auditReads(st, captured.trace)],
      });
    if (st.libraryAudit) {
      const after = st.libraryRefusals;
      st.libraryRefusals = [];
      st.protectModuleImports = false;
      const before = libraryFor(st, link, data);
      const prior = st.libraryRefusals;
      st.protectModuleImports = true;
      if (!before || !library) {
        st.libraryProbe = true;
        const candidate = library ?? before ?? libraryFor(st, link, data);
        st.libraryProbe = false;
        if (candidate?.symbol)
          st.libraryAudit.withheld(
            link,
            before?.symbol ? undefined : withheld(st, candidate, prior, data),
            library?.symbol ? undefined : withheld(st, candidate, after, data),
          );
      }
    }
  }

  st.librarySites.length = 0;

  if (st.scopeAudit && auditedSites.length) {
    prepareMacroScopeEffects(st);
    for (const { link, reads } of auditedSites)
      st.scopeAudit.blocked(link, auditScopeBlockers(st, reads));
  }

  if (scopeRetries.length) {
    for (const [key, found] of st.memo)
      if (found.scopeChanges === 3) st.memo.delete(key);
    for (const [key, reads] of st.unprovedImports)
      if (reads === 3) st.unprovedImports.delete(key);
    for (const retry of scopeRetries) retryMacroScope(st, retry);
  }
}

/** Why each link the loop found nothing for stays open. */
export function reportMissing(st: RustResolver): void {
  if (st.missing && st.uncertain) {
    for (const { link, facts, eligible, reason } of st.missing.values()) {
      if (reason) {
        st.uncertain(link, [], reason);
        continue;
      }
      st.libraryDiagnostic = undefined;
      st.diagnosingLibrary = true;
      let library;
      try {
        library = eligible ? libraryFor(st, link, facts) : undefined;
      } finally {
        st.diagnosingLibrary = false;
      }
      if (!library?.symbol)
        st.uncertain(
          link,
          [],
          library
            ? st.libraryUndownloaded
              ? "dependency-not-downloaded"
              : "whole-crate-import"
            : missingReason(st, link, facts, st.libraryDiagnostic),
        );
    }
  }
}

export function missingReason(
  st: RustResolver,
  l: GraphLink,
  d: Data,
  refusal?: string,
): string {
  if (l.kind === "contains") return "contained-symbol-unavailable";
  if (!ownerPlace(st, l.file, str(d.scope)).length)
    return "crate-placement-unavailable";
  if (l.kind === "modules") return "module-target-unavailable";
  if (d.glob) return "glob-import-has-no-single-symbol";
  if (d.method) return "receiver-type-unverified";
  if (d.blocked) return "lexical-binding-unverified";
  if (/^Self(?:::|$)/.test(l.targetName)) return "self-target-unverified";
  switch (refusal) {
    case "site or placement unverified":
      return "library-site-or-placement-unverified";
    case "unverified path":
      return "library-path-unverified";
    case "import export namespace unavailable":
      return "import-export-namespace-unverified";
    case "competing macro import":
    case "competing derive import":
    case "competing prelude import":
    case "different macro namespace":
    case "macro implementation source unverified":
    case "macro facade source unverified":
      return refusal.replaceAll(" ", "-");
    case "no proven library binding":
    case undefined:
      if (d.libraryMacroFlavor === "attribute")
        return "attribute-target-unavailable";
      if (l.kind === "patterns") return "pattern-target-unverified";
      return "name-binding-unverified";
    default:
      return refusal;
  }
}
