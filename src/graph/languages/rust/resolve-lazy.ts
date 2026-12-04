// SPDX-License-Identifier: MIT
/** Lazily cached lookups and attribute presence. */
import type { GraphLink, GraphSymbol } from "../../types.js";
import { possible as cfgPossible } from "./cfg.js";
import { attributeBindingShadows, attributeRules } from "./parse.js";
import { helperShadowed, lookupMode, origins } from "./resolve-attributes.js";
import { data, str } from "./resolve-common.js";
import { readableMacroUseBinds } from "./resolve-exports.js";
import { ownerPlace } from "./resolve-layout.js";
import { lookupReads, recordReads } from "./resolve-scope-reads.js";
import type { RustResolver } from "./resolve-state.js";
import type { AttributeOrigin, Place, ScopeTrace } from "./resolve-types.js";

export function lazyHit<T>(
  st: RustResolver,
  cache: Map<string, T>,
  name: string,
  key: string,
) {
  const hit = cache.get(key);
  if (hit !== undefined) {
    recordReads(st, st.lazyTraces.get(cache)?.get(key));
    st.deepestLookup = Math.max(
      st.deepestLookup,
      st.lazyHeights.get(cache)?.get(key) ?? 0,
    );
  }
  return hit;
}

/**
 * Runs a lazy computation from nothing: the caller's import expansions and
 * macro imports are set aside for its duration and restored after, so its
 * cuts are met within itself. A computation of a key already under way is
 * a re-entry: like a helper re-entry it counts as a cut, answers for the
 * caller's stack (with the caller's state) and is not stored, and neither
 * is the computation it re-entered.
 */
export function lazyFresh<T>(
  st: RustResolver,
  id: string,
  compute: () => T,
): { result: T; trace?: ScopeTrace; clean: boolean; height: number } {
  if (st.lazyBusy.has(id)) {
    st.cycleCuts++;
    st.reentries++;
    if (st.activeLookup) st.activeLookup.trace.valid = false;
    return { ...lookupReads(st, compute), clean: false, height: 0 };
  }
  const expansions = [...st.importExpansions];
  const macroImports = st.activeMacroImports.splice(0);
  // The caller's lookup is set aside as well: the computation's lookups
  // are not its children, so they neither absorb into its trace nor
  // invalidate it. Only an answer that depends on the caller (a re-entry)
  // invalidates it, below.
  const lookup = st.activeLookup;
  st.activeLookup = undefined;
  const outerDeepest = st.deepestLookup;
  st.deepestLookup = 0;
  st.importExpansions.clear();
  st.lazyBusy.add(id);
  const cuts = st.reentries;
  let clean = false;
  try {
    const { result, trace } = lookupReads(st, compute);
    clean = st.reentries === cuts;
    return {
      result,
      ...(trace !== undefined ? { trace } : {}),
      clean,
      height: st.deepestLookup,
    };
  } finally {
    st.lazyBusy.delete(id);
    st.deepestLookup = Math.max(outerDeepest, st.deepestLookup);
    st.activeLookup = lookup;
    if (!clean && lookup) lookup.trace.valid = false;
    st.importExpansions.clear();
    for (const [k, v] of expansions) st.importExpansions.set(k, v);
    st.activeMacroImports.splice(
      0,
      st.activeMacroImports.length,
      ...macroImports,
    );
  }
}

export function lazyCompute<T>(
  st: RustResolver,
  cache: Map<string, T>,
  name: string,
  key: string,
  compute: () => T,
): T {
  const traceKey = `${name}\u0000${key}`;
  // An answer computed while the helper exports are being built read
  // their placeholder answer, so it is never stored.
  const building = st.buildingHelperExports;
  const { result, trace, clean, height } = lazyFresh(st, traceKey, compute);
  if (clean && !building && !st.buildingHelperExports) {
    cache.set(key, result);
    let traces = st.lazyTraces.get(cache);
    if (!traces)
      st.lazyTraces.set(cache, (traces = new Map<string, ScopeTrace>()));
    if (trace !== undefined) traces.set(key, trace);
    else traces.delete(key);
    let heights = st.lazyHeights.get(cache);
    if (!heights)
      st.lazyHeights.set(cache, (heights = new Map<string, number>()));
    if (height) heights.set(key, height);
    else heights.delete(key);
  }
  return result;
}

export function shadowFromParents(
  st: RustResolver,
  origin: AttributeOrigin,
): boolean {
  if (origin.helper) return helperShadowed(st, origin);
  const key = JSON.stringify([origin, lookupMode(st)]),
    cached = lazyHit(st, st.attributeShadowCache, "attribute", key);
  if (cached !== undefined) return cached;
  return lazyCompute(st, st.attributeShadowCache, "attribute", key, () => {
    const head = origin.name.split("::")[0]!,
      rule = attributeRules.get(head);
    let result = false;
    if (rule && rule.category !== "builtin")
      for (const own of ownerPlace(st, origin.file, origin.scope)) {
        if (rule.category === "tool" && own.crate.deps.has(head)) result = true;
        let parent: Place | null = own;
        while (parent) {
          {
            let scope = parent === own ? origin.scope : parent.local;
            while (true) {
              const b = st.attributeBindings.get(parent.file + "|" + scope);
              if (
                b &&
                attributeBindingShadows(
                  head,
                  (parent.file !== origin.file && b.names.includes(head)) ||
                    readableMacroUseBinds(
                      st,
                      head,
                      parent.file,
                      scope,
                      b.macroUseImports ?? [],
                    ),
                  parent.file !== origin.file &&
                    (b.unknown ||
                      (rule.category === "prelude" && !!b.macroUse)),
                )
              )
                result = true;
              if (!scope) break;
              scope = scope.includes("::")
                ? scope.slice(0, scope.lastIndexOf("::"))
                : "";
            }
          }
          parent = parent.parent;
        }
      }
    return result;
  });
}

export function writtenOpacity(
  st: RustResolver,
  item?: GraphSymbol | GraphLink,
): string[] {
  const names = (data(item ?? {}).opaqueItemAttributes ?? []) as string[];
  return item &&
    st.toolRegistrations.has(item.file) &&
    names.includes("register_tool")
    ? names.filter((name) => name !== "register_tool")
    : names;
}

export function itemPresence(
  st: RustResolver,
  item: GraphSymbol | GraphLink,
): string[] {
  const presenceKey = `${item.id}|${lookupMode(st)}`;
  const cached = lazyHit(st, st.itemPresenceCache, "presence", presenceKey);
  if (cached) return cached;
  return lazyCompute(st, st.itemPresenceCache, "presence", presenceKey, () =>
    [
      ...new Set([
        ...writtenOpacity(st, item),
        ...("kind" in item && item.kind === "module" && !data(item).unit
          ? (st.moduleTargets.get(item.id) ?? []).flatMap((unit) =>
              itemPresence(st, unit),
            )
          : []),
        ...[
          ...origins(st, item),
          ...ownerPlace(st, item.file, str(data(item).scope)).flatMap(
            (p) => p.shadowableAttributes ?? [],
          ),
        ]
          .filter((origin) => shadowFromParents(st, origin))
          .map((x) => x.name),
        ...ownerPlace(st, item.file, str(data(item).scope)).flatMap(
          (p) => p.opaqueAttributes ?? [],
        ),
      ]),
    ].sort(),
  );
}

export const possible = (
  st: RustResolver,
  conditions: readonly string[],
): boolean => {
  const key = JSON.stringify(conditions);
  let result = st.possibilityCache.get(key);
  if (result === undefined) {
    result = cfgPossible(conditions);
    st.possibilityCache.set(key, result);
  }
  return result;
};
