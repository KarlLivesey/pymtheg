// SPDX-License-Identifier: MIT
/** The first decision pass over the links, and macro assessments for it. */
import { boundLibraryMethod } from "./resolve-bound-library.js";
import type { GraphLink, LibraryTarget } from "../../types.js";
import { linkCheckProgress } from "../../work.js";
import {
  type BlockingMacro,
  libraryBlocker,
  type WithheldLibrary,
} from "./library-audit.js";
import { decided } from "./resolve-attributes.js";
import { checkoutFound } from "./resolve-checkout.js";
import { dependencyMethodFor } from "./resolve-dependency-methods.js";
import { data, keyed, str, unique } from "./resolve-common.js";
import { coreMethodFor } from "./resolve-core-receiver.js";
import { ownerPlace, qualified } from "./resolve-layout.js";
import { itemPresence, possible } from "./resolve-lazy.js";
import { conditionsFor } from "./resolve-places.js";
import { macroBodyCalls } from "./resolve-macro-bodies.js";
import { implReceivers } from "./resolve-members.js";
import {
  objectLibraryMethod,
  traitImplMethods,
} from "./resolve-trait-objects.js";
import {
  definiteMacro,
  projectNeutral,
  siteLoc,
  standardSafe,
} from "./resolve-macro-safety.js";
import { startScopeEffects } from "./resolve-macro-scope.js";
import { adjustBindings } from "./resolve-scope-audit.js";
import { stdPathLibrary } from "./resolve-std-paths.js";
import { relevantFailures } from "./resolve-scope-effects.js";
import { auditReads, lookupReads } from "./resolve-scope-reads.js";
import type { RustResolver } from "./resolve-state.js";
import type { Data, OpaqueOrigin, Refusal } from "./resolve-types.js";
import { rustDecisionOrder } from "./resolve.js";

export function decideLinks(st: RustResolver) {
  decideLoop(st);
  finishDecisions(st);
}

/**
 * The first decision loop over the links (without the derived links).
 * `fileDecided` is called once the links of a file, which come together, are.
 */
export function decideLoop(
  st: RustResolver,
  fileDecided?: (file: string) => void,
) {
  st.missing = st.uncertain
    ? new Map<
        string,
        {
          link: GraphLink;
          facts: Data;
          eligible: boolean;
          reason?: string;
        }
      >()
    : undefined;

  if (!st.scopeAudit && !st.libraryAudit && st.opaqueOrigins.size)
    startScopeEffects(st);
  st.decisionCuts = st.cycleCuts;

  const permutation = rustDecisionOrder.permute?.(st.ctx.links.length);
  const report = linkCheckProgress(st.ctx.links.length, st.ctx.linkProgress);
  let checked = 0;
  let file: string | undefined;

  for (const l of permutation
    ? permutation.map((i) => st.ctx.links[i]!)
    : st.ctx.links) {
    if (!permutation && l.file !== file) {
      if (file !== undefined) fileDecided?.(file);
      file = l.file;
    }
    // Reporting before the next link counts all exits, including early continues.
    report?.(checked++);
    if (!decided(st, l.file)) continue;
    const original = data(l);
    const selected = st.scopeAudit?.includes(l);
    const adjustedBinding = selected
      ? lookupReads(st, () => adjustBindings(st, l, original))
      : { result: adjustBindings(st, l, original) };
    const d = adjustedBinding.result;
    // A local binding's own module lookup (C-10) takes the scope retry too.
    const scoped = !d.method && (!original.blocked || !!original.localBinding);
    const captured =
      selected || scoped
        ? lookupReads(st, () => checkoutFound(st, l, d))
        : { result: checkoutFound(st, l, d) };
    let found = captured.result;
    if (
      d.method &&
      !found.complete &&
      /^(?:receiver-type-unverified|trait-dispatch)\b/.test(
        found.reason ?? "",
      ) &&
      !found.failedFiles?.length &&
      !found.reason!.includes("failed-file-unseen-declarations")
    ) {
      const library = coreMethodFor(st, l, d);
      if (typeof library === "string") {
        found = {
          ...found,
          reason: found.reason!.replace(
            /^(?:receiver-type-unverified|trait-dispatch)/,
            library,
          ),
        };
      } else if (library) {
        st.resolutions.push({ linkId: l.id, library });
        continue;
      }
    }
    // A type parameter's std or dependency bound (resolve-bound-library.ts)
    // comes before any checkout trait merely in scope, so checkout hints of
    // the name do not stand in its way.
    if (
      d.method &&
      d.receiverBounds &&
      !found.complete &&
      !found.failedFiles?.length &&
      !found.reason?.includes("failed-file-unseen-declarations")
    ) {
      const library = boundLibraryMethod(st, l, d);
      if (library) {
        st.resolutions.push({ linkId: l.id, library });
        continue;
      }
    }
    // A dependency trait object's method (resolve-trait-objects.ts), or a
    // dependency type's inherent method (resolve-dependency-methods.ts).
    if (
      d.method &&
      !found.complete &&
      !found.symbols.length &&
      !found.failedFiles?.length &&
      !found.reason?.includes("failed-file-unseen-declarations")
    ) {
      const library =
        objectLibraryMethod(st, l, d) ?? dependencyMethodFor(st, l, d);
      if (library) {
        st.resolutions.push({ linkId: l.id, library });
        continue;
      }
    }
    if (
      !d.method &&
      l.kind === "calls" &&
      !found.complete &&
      found.reason?.startsWith("trait-dispatch") &&
      !found.failedFiles?.length
    ) {
      const library = stdPathLibrary(st, l, d);
      if (library) {
        st.resolutions.push({ linkId: l.id, library });
        continue;
      }
    }
    const libraryEligible =
      !found.symbols.length &&
      !found.failedFiles?.length &&
      !((d.conditions ?? []) as string[]).some((c) => c.includes("?")) &&
      (l.kind !== "imports" || !itemPresence(st, l).length);
    const retry =
      scoped &&
      !found.failedFiles?.length &&
      !(found.complete && found.symbols.length) &&
      (!!original.blocked ||
        // The retry reads the written path without the associated fallback.
        !!found.associatedFallback ||
        found.reason?.includes("opaque-item-may-shadow-name") === true ||
        (d !== original && !!(d.blocked || d.conditionalBinding)) ||
        (l.kind === "macros" &&
          ownerPlace(st, l.file, str(d.scope)).some((loc) => {
            let scope = str(d.scope);
            for (;;) {
              if (
                st.opaqueScopes.has(
                  `${loc.crate.root}|${qualified(st, loc, scope)}`,
                )
              )
                return true;
              if (!scope || scope === loc.local) return false;
              scope = scope.includes("::")
                ? scope.slice(0, scope.lastIndexOf("::"))
                : "";
            }
          })));
    // Every eligible site is kept for the resolution; an analysis alone
    // needs only the ones to retry.
    if (
      (libraryEligible && (!st.uncertain || !!st.derived)) ||
      retry ||
      selected
    )
      st.librarySites.push({
        ...(st.uncertain && !retry && !selected ? { resolveOnly: true } : {}),
        link: l,
        data: d,
        libraryEligible,
        retry,
        adjusted: d !== original,
        ...(found.associatedFallback ? { associatedFallback: true } : {}),
        ...(retry && captured.trace ? { trace: captured.trace } : {}),
        ...(selected
          ? {
              selected: true,
              trace: [
                ...auditReads(st, adjustedBinding.trace),
                ...auditReads(st, captured.trace),
              ],
            }
          : {}),
      });
    // C-15: a failed file in reach explains a miss only when nothing visible
    // does. A visible reason (a macro, a competitor, a shape the parser
    // cannot type) stays whatever the failed files hold, because they can
    // only add declarations. A lookup that reached one names it already.
    // Macro lookups keep the wider rule.
    const unreadReceiver = !!found.unreadReceiver;
    if (
      !found.symbols.length &&
      !found.failedFiles?.length &&
      ownerPlace(st, l.file, str(d.scope)).some(
        (loc) => relevantFailures(st, loc.crate.root).length,
      )
    ) {
      const named =
        l.kind === "macros" ||
        // The enclosing macro may itself be one the failed files declare.
        !!found.reason?.split(/;\s*/).includes("macro-argument-unverified") ||
        (!found.reason &&
          !unreadReceiver &&
          (!d.blocked || !!d.method || !!d.conditionalBinding));
      // Each reason once, as main recorded them in this step.
      const reason = [
        ...new Set(
          [
            ...(found.reason?.split(/;\s*/) ?? []),
            ...(named ? ["failed-file-unseen-declarations"] : []),
          ].filter(Boolean),
        ),
      ].join("; ");
      found = named
        ? { ...found, complete: false, reason }
        : reason
          ? { ...found, reason }
          : found;
    }
    if (found.failedFiles?.length) {
      st.uncertain?.(l, [], "invalid-code", found.failedFiles);
      continue;
    }
    if (!found.complete) {
      st.uncertain?.(
        l,
        unique(found.symbols),
        found.reason || "namespace/import/alias structure is unknown",
        undefined,
        found.opaqueAttributes,
      );
      continue;
    }
    let targets = unique(found.symbols);
    // One import can bind several namespaces at once (a struct and its
    // constructor): every binding is a target, so it resolves to all of them.
    if (d.method && targets.length > 1) {
      st.uncertain?.(l, targets, "receiver-type-unverified");
      continue;
    }
    // cfg alternatives of one name: the ones whose conditions can hold with
    // the referencing site's (features as free names: never a guess); all of
    // them when none can be ruled out or every one is.
    if (targets.length > 1) {
      const site = conditionsFor(st, l);
      const together = targets.filter((s) =>
        possible(st, [...site, ...conditionsFor(st, s)]),
      );
      if (together.length) targets = together;
    }
    if (targets.length > 1) {
      // Every remaining alternative (or binding) is a target.
      st.resolutions.push({
        linkId: l.id,
        candidateIds: targets.map((s) => s.id),
      });
    } else if (targets.length === 1)
      st.resolutions.push({ linkId: l.id, targetId: targets[0]!.id });
    else if (st.missing) {
      const reason = found.reason || found.emptyReason;
      st.missing.set(l.id, {
        link: l,
        facts: d,
        eligible: libraryEligible,
        ...(reason ? { reason } : {}),
      });
    }
  }

  if (file !== undefined) fileDecided?.(file);
  report?.(checked);
  if (permutation) {
    // Back to link order: later phases visit these in the order they were found.
    const rank = new Map(st.ctx.links.map((l, i) => [l.id, i]));
    const byLink = (id: string) => rank.get(id) ?? -1;
    st.resolutions.sort((a, b) => byLink(a.linkId) - byLink(b.linkId));
    st.librarySites.sort((a, b) => byLink(a.link.id) - byLink(b.link.id));
    if (st.missing) {
      const entries = [...st.missing].sort(
        (a, b) => byLink(a[0]) - byLink(b[0]),
      );
      st.missing.clear();
      for (const [k, v] of entries) st.missing.set(k, v);
    }
  }
}

/** The derived links, after the first loop, and the loop's caches cleared. */
export function finishDecisions(st: RustResolver) {
  if (st.derived) {
    const emit = keyed(st.derived);
    macroBodyCalls(st, emit);
    traitImplMethods(st, emit);
    implReceivers(st, emit);
  }

  st.pathCallCache.clear();

  st.pathCallHeights.clear();

  st.typingCache.clear();
}

export function assessMacro(
  st: RustResolver,
  origin: OpaqueOrigin,
): BlockingMacro[] {
  const cached = st.macroAssessments.get(origin);
  if (cached) return cached;
  const { loc, name, scope, start, attribute } = origin;
  const macro: BlockingMacro = { file: loc.file, name, start };
  let result = [macro];
  if (attribute) {
    const sites = st.attributesByStart.get(`${loc.file}|${start}`) ?? [];
    if (sites.length)
      result = sites.map((site) => ({
        file: loc.file,
        name: site.targetName,
        start: site.range.start,
      }));
  } else {
    const site = st.macroSites.get(`${loc.file}|${start}`);
    if (site) {
      const at = siteLoc(st, site, loc);
      if (standardSafe(st, name, site, at, scope)) macro.known = "standard";
      else if (
        definiteMacro(st, name, site, at, scope) &&
        projectNeutral(st, name, site, at, scope, undefined, new Set(), true)
      )
        macro.known = "workspace macro_rules";
    }
  }
  st.macroAssessments.set(origin, result);
  return result;
}

export function withheld(
  st: RustResolver,
  candidate: LibraryTarget,
  refusals: Refusal[],
  d: Data,
): WithheldLibrary {
  const causes = refusals.length
    ? refusals
    : [{ detail: "no single placement proof", scopes: [] }];
  const first = causes[0]!;
  const reason = libraryBlocker(first.detail);
  const scopes = causes.flatMap((cause) => cause.scopes);
  const macros =
    reason === "opaque scope"
      ? [...new Set(scopes)]
          .flatMap((scope) => st.opaqueOrigins.get(scope) ?? [])
          .filter(
            (origin) =>
              !origin.attribute || origin.start !== d.libraryAttributeStart,
          )
          .flatMap((origin) => assessMacro(st, origin))
      : [];
  return {
    unit: candidate.unit,
    symbol: candidate.symbol!,
    reason,
    detail: first.detail,
    macros,
  };
}
