// SPDX-License-Identifier: MIT
/** Macro opacity of scopes, and the end of setup. */
import type { GraphSymbol } from "../../types.js";
import type { StandardMacroScope } from "./parse-context.js";
import type { MacroInput } from "./macro-rules.js";
import { identifierComponents, type MacroScopeEffect } from "./macro-scope.js";
import { standardMacroName } from "./resolve-standard-names.js";
import { decided, helperShadowed } from "./resolve-attributes.js";
import { data, str } from "./resolve-common.js";
import { captureExports } from "./resolve-exports.js";
import { libraryOpaque, ownerPlace, qualified } from "./resolve-layout.js";
import { itemPresence } from "./resolve-lazy.js";
import { reachable } from "./resolve-lookup-path.js";
import { projectNeutral, siteLoc } from "./resolve-macro-safety.js";
import { conditionsFor } from "./resolve-places.js";
import { clearIncompleteLookups } from "./resolve-scope-reads.js";
import { opaqueAttribute, standardUnsafe } from "./resolve-standard-macros.js";
import { ensureScopeBound } from "./resolve-macro-scope.js";
import type { RustResolver } from "./resolve-state.js";
import type { OpaqueOrigin, Place, ScopeRead } from "./resolve-types.js";

export function prepareScopeEffects(st: RustResolver) {
  const ecosystemSafe = new Set<string>();

  // These scope facts stay fixed for this pass, and the opacity pass below
  // keeps them fixed per lookup. The normal trace checks still apply before
  // an answer can be reused.
  st.earlyLookupEpoch = !st.scopeAudit && !st.libraryAudit;

  for (const f of st.ctx.files)
    for (const entry of (data(f.result).standardMacroScopes ??
      []) as StandardMacroScope[]) {
      if (!entry.scope && !entry.block && entry.input?.hasItemIdentifier)
        st.macroItemNameSites.add(`${f.path}|${entry.start}`);
      if (
        ownerPlace(st, f.path, entry.scope).every((loc) => {
          if (standardMacroName(st, entry.name)) {
            // Only a standard name rebound by a workspace macro is decided here.
            const site = st.macroSites.get(`${f.path}|${entry.start}`);
            return (
              !!site &&
              standardUnsafe(st, entry, f.path, loc) &&
              projectNeutral(
                st,
                entry.name,
                site,
                siteLoc(st, site, loc),
                entry.scope,
              )
            );
          }
          const site = st.macroSites.get(`${f.path}|${entry.start}`);
          return (
            !!site &&
            projectNeutral(
              st,
              entry.name,
              site,
              siteLoc(st, site, loc),
              entry.scope,
            )
          );
        })
      )
        ecosystemSafe.add(`${f.path}|${entry.start}`);
    }

  if (st.earlyLookupEpoch) clearIncompleteLookups(st);

  st.memo.clear();

  st.unprovedImports.clear();

  const emptyMacroInput: MacroInput = { names: [] };

  for (const f of st.ctx.files)
    for (const loc of ownerPlace(st, f.path, "")) {
      for (const entry of (data(f.result).standardMacroScopes ??
        []) as StandardMacroScope[])
        if (
          !standardMacroName(st, entry.name)
            ? !ecosystemSafe.has(`${f.path}|${entry.start}`)
            : withFixedOpacity(st, () =>
                standardUnsafe(st, entry, f.path, loc),
              ) && !ecosystemSafe.has(`${f.path}|${entry.start}`)
        ) {
          const q = `${loc.crate.root}|${qualified(st, loc, entry.scope)}`;
          st.opaqueScopes.add(q);
          st.libraryOpaqueScopes.add(q);
          if (entry.start !== undefined)
            recordOpaqueOrigin(st, q, {
              loc,
              ...entry,
              start: entry.start,
              input: entry.input ?? emptyMacroInput,
            });
          else st.hardOpaqueScopes.add(q);
          // A module-level macro cannot bind a function's locals; the
          // binding fallback applies only below a block statement (R1-K).
          if (entry.block)
            st.unsafeStandardScopes.add(`${f.path}|${entry.scope}`);
        }
      for (const scope of (data(f.result).opaqueItemScopes ?? []) as string[]) {
        const q = `${loc.crate.root}|${qualified(st, loc, scope)}`;
        st.opaqueScopes.add(q);
        st.libraryOpaqueScopes.add(q);
        st.hardOpaqueScopes.add(q);
      }
      for (const e of (data(f.result).opaqueAttributes ?? []) as {
        scope: string;
        raw: string;
        module: string;
        conditions?: string[];
        name: string;
        start?: number;
        input?: number;
        helper?: true;
        nested?: boolean;
      }[])
        if (
          e.start !== undefined &&
          e.start === st.toolRegistrations.get(f.path)
        )
          continue;
        else if (e.helper) st.deferredHelpers.push({ ...e, file: f.path });
        else if (
          withFixedOpacity(st, () =>
            opaqueAttribute(st, e.raw, loc, e.scope, e.conditions ?? []),
          )
        ) {
          const q = qualified(st, loc, e.scope);
          const k = `${loc.crate.root}|${q}`;
          st.opaqueScopes.add(k);
          const starts = st.opaqueAttributeStarts.get(k) ?? new Set<number>();
          starts.add(e.start ?? -1);
          st.opaqueAttributeStarts.set(k, starts);
          if (e.start !== undefined)
            recordOpaqueOrigin(st, k, {
              loc,
              name: e.name,
              scope: e.scope,
              start: e.start,
              ...(e.conditions?.length ? { conditions: e.conditions } : {}),
              ...(e.input === undefined
                ? {}
                : {
                    input: (
                      (data(f.result).attributeInputs ?? []) as MacroInput[]
                    )[e.input],
                  }),
              attribute: true,
            });
          else st.hardOpaqueScopes.add(k);
          if (e.module) {
            const child = `${loc.crate.root}|${[q, e.module].filter(Boolean).join("::")}`;
            st.opaqueScopes.add(child);
            st.libraryOpaqueScopes.add(child);
            st.hardOpaqueScopes.add(child);
            if (e.start !== undefined)
              recordOpaqueOrigin(
                st,
                `${loc.crate.root}|${[q, e.module].filter(Boolean).join("::")}`,
                {
                  loc,
                  name: e.name,
                  scope: e.scope,
                  start: e.start,
                  attribute: true,
                },
              );
          }
        }
    }

  if (st.earlyLookupEpoch) {
    st.earlyLookupEpoch = false;
    clearIncompleteLookups(st);
  }
  st.capturedImportProviders = st.standardImportProviders;

  st.standardImportProviders = undefined;

  st.memo.clear();

  st.unprovedImports.clear();
}

export function recordOpaqueOrigin(
  st: RustResolver,
  key: string,
  origin: OpaqueOrigin,
): void {
  const origins = st.opaqueOrigins.get(key) ?? [];
  origins.push(origin);
  st.opaqueOrigins.set(key, origins);
}

export function scopeOpaque(
  st: RustResolver,
  key: string,
  name: string,
  library: boolean,
  allowAssumption: boolean,
): boolean {
  const opaque = library ? libraryOpaque(st, key) : st.opaqueScopes.has(key);
  if (!opaque) return false;
  const hard = st.hardOpaqueScopes.has(key);
  if (st.scopeReads && st.scopeAudit) {
    let names = st.internedScopeReads.get(key);
    if (!names)
      st.internedScopeReads.set(key, (names = new Map<string, ScopeRead>()));
    const identity = `${Number(library)}${Number(allowAssumption)}:${st.libraryAttributeStart ?? ""}:${name}`;
    let read = names.get(identity);
    if (!read) {
      read = {
        key,
        name,
        library,
        allowAssumption,
        attributeStart: st.libraryAttributeStart,
      };
      names.set(identity, read);
    }
    st.scopeReads.push(read);
  }
  if (
    !st.scopeAudit &&
    !hard &&
    !st.preparingScopes &&
    st.scopeMode === "baseline" &&
    st.lookupFactsFinal &&
    st.scopeChanges !== 3 &&
    st.opaqueOrigins.has(key)
  ) {
    if (!st.scopeEffectsReady) st.scopeChanges |= 3;
    else if (
      !scopeReadBlocked(
        st,
        key,
        name,
        library,
        allowAssumption,
        st.libraryAttributeStart,
        "assumed",
      )
    ) {
      st.scopeChanges |= st.modeBit.assumed;
      if (
        !scopeReadBlocked(
          st,
          key,
          name,
          library,
          allowAssumption,
          st.libraryAttributeStart,
          "proven",
        )
      )
        st.scopeChanges |= st.modeBit.proven;
    }
  }
  return (
    hard ||
    st.scopeMode === "baseline" ||
    scopeReadBlocked(
      st,
      key,
      name,
      library,
      allowAssumption,
      st.libraryAttributeStart,
      st.scopeMode,
    )
  );
}

export function scopeReadBlocked(
  st: RustResolver,
  key: string,
  name: string,
  library: boolean,
  allowAssumption: boolean,
  attributeStart: number | undefined,
  mode: "proven" | "assumed",
): boolean {
  ensureScopeBound(st, key);
  if (!library || attributeStart === undefined) {
    const bound = st.scopeBounds.get(key);
    return (
      !bound ||
      (bound.assumed && (mode !== "assumed" || !allowAssumption)) ||
      macroEffectNames(st, bound, name.normalize())
    );
  }
  const origins = st.opaqueOrigins.get(key);
  if (!origins?.length) return true;
  const normalized = name.normalize();
  return origins.some((origin) => {
    if (library && origin.attribute && origin.start === attributeStart)
      return false;
    const effect = st.scopeEffects.get(origin);
    return (
      !effect ||
      (effect.assumed && (mode !== "assumed" || !allowAssumption)) ||
      macroEffectNames(st, effect, normalized)
    );
  });
}

export function derivesMacroName(
  st: RustResolver,
  effect: MacroScopeEffect,
  name: string,
): boolean {
  if (!effect.derivedNames?.size) return false;
  let folded = st.foldedMacroNames.get(name);
  if (folded === undefined) {
    folded = identifierComponents(name);
    st.foldedMacroNames.set(name, folded);
  }
  for (const item of effect.derivedNames)
    if (folded.includes(item)) return true;
  return false;
}

export function macroEffectNames(
  st: RustResolver,
  effect: MacroScopeEffect,
  name: string,
): boolean {
  return effect.names.has(name) || derivesMacroName(st, effect, name);
}

// The loop below adds opacity facts between its lookups, never during one.
// Traced answers are dropped before each lookup, so one is reused only
// while the facts it read are unchanged.
export function withFixedOpacity<T>(st: RustResolver, lookup: () => T): T {
  if (st.earlyLookupEpoch) clearIncompleteLookups(st);
  return lookup();
}

export function finishSetup(st: RustResolver) {
  st.dependencyGraphKnown = st.packages.every(
    (c) => c.dependencyGraphKnown !== false,
  );

  st.helperReady = true;

  st.itemPresenceCache.clear();

  st.attributeShadowCache.clear();

  st.memo.clear();

  st.unprovedImports.clear();

  st.lookupFactsFinal = true;

  st.helperImportProviders = st.capturedImportProviders;

  for (const origin of st.deferredHelpers)
    if (helperShadowed(st, origin))
      for (const loc of ownerPlace(st, origin.file, origin.scope)) {
        const key = `${loc.crate.root}|${qualified(st, loc, origin.scope)}`;
        st.libraryOpaqueScopes.add(key);
        st.hardOpaqueScopes.add(key);
        if (!st.opaqueScopes.has(key)) {
          st.opaqueScopes.add(key);
          clearIncompleteLookups(st);
        }
      }

  st.helperImportProviders = undefined;

  st.itemPresenceCache.clear();

  st.helperCache.clear();

  st.memo.clear();

  st.unprovedImports.clear();

  clearIncompleteLookups(st);

  // C-36: the captured exports are built here, afresh and in both passes,
  // after every fact they read is fixed; a map built earlier in setup is
  // dropped.
  st.capturedMacroExports = captureExports(st, false);

  st.capturedHelperExports = captureExports(st, true);

  markSymbolPresence(st);
}

/**
 * Reports each decided symbol's presence attributes and gates
 * (`markPresence`), with the captured import providers in place. A kept
 * setup (analyze-and-resolve.ts) reports them again for its run.
 */
export function markSymbolPresence(st: RustResolver) {
  st.helperImportProviders = st.capturedImportProviders;
  if (st.markPresence)
    for (const symbol of st.symbols) {
      const attributes = itemPresence(st, symbol);
      const gates = conditionsFor(st, symbol);
      if (decided(st, symbol.file))
        st.markPresence(symbol, attributes, gates, moduleGates(st, symbol));
    }
  st.helperImportProviders = undefined;
}

export function relevantFailures(st: RustResolver, root: string): string[] {
  let fs = st.failureCache.get(root);
  if (!fs) {
    fs = [
      ...new Set(
        [...reachable(st, root, true)].flatMap(
          (r) => st.failedByCrate.get(r) ?? [],
        ),
      ),
    ].sort();
    st.failureCache.set(root, fs);
  }
  return fs;
}

export const moduleGates = (
  st: RustResolver,
  symbol: GraphSymbol,
): string[] => {
  const owners = ownerPlace(st, symbol.file, str(data(symbol).scope));
  if (!owners.length) return ["?module-not-declared"];
  if (!st.modulePathFiles) {
    st.modulePathFiles = new Map();
    for (const place of st.places) {
      const key = `${place.crate.root}|${place.scope}`;
      let set = st.modulePathFiles.get(key);
      if (!set) st.modulePathFiles.set(key, (set = new Set()));
      set.add(place.file);
    }
  }
  const out = new Set(owners.flatMap((own) => own.conditions ?? []));
  for (const own of owners)
    for (let level: Place | null = own; level; level = level.parent)
      if (
        (st.modulePathFiles.get(`${level.crate.root}|${level.scope}`)?.size ??
          0) > 1
      )
        out.add("?module-twin");
  return [...out];
};
