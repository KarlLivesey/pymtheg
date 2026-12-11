// SPDX-License-Identifier: MIT
/**
 * A kept resolver setup (resolve-twice.ts) brought to a run whose files add,
 * remove or rename free value items (functions, consts and statics outside
 * an impl or trait), instead of a new setup. Such an item reaches setup
 * only through the symbol list, the local keys, its owner places' cache and
 * the item table, unless a name lookup that setup makes can meet it: a
 * lookup of a standard macro name, an explicit import or `macro_use` that
 * spells the name, or a glob reaching its module (setup's consumer audit).
 * Any of those, or an item whose data setup reads beyond its scope,
 * visibility and conditions, declines the patch and the run makes its own
 * setup. The kept-setup guard compares a patched setup with a fresh one.
 */
import type { GraphLink, GraphSymbol } from "../../types.js";
import { data, str } from "./resolve-common.js";
import { FILE_LOCAL_LINKS } from "./positions.js";
import { itemKey, ownerPlace } from "./resolve-layout.js";
import { localKey, setupSymbols } from "./resolve-places.js";
import type { RustResolver } from "./resolve-state.js";
import type { Place } from "./resolve-types.js";
import { resaveFields, type SetupSnapshot } from "./resolve-twice.js";
import { SETUP_UNREAD_DATA, setupSurface } from "./setup-surface.js";
import { shippedStandardMacros } from "./std-macro-table.js";

/** The value items a run adds and removes against the kept setup's. */
export interface ValueDelta {
  added: GraphSymbol[];
  removed: GraphSymbol[];
}

const VALUE_KINDS: ReadonlySet<string> = new Set([
  "function",
  "const",
  "static",
]);

/**
 * The data a plain value item may have beyond what setup never reads
 * (setup-surface.ts): setup reads `moduleScope` of modules and `attributes`
 * of traits only.
 */
const PLAIN_DATA: ReadonlySet<string> = new Set([
  "scope",
  "moduleScope",
  "visibility",
  "conditions",
  "attributes",
]);

const KEYWORDS: ReadonlySet<string> = new Set(["crate", "self", "super"]);

/**
 * A free value item whose data setup reads is its scope, visibility and
 * conditions alone (no attribute, macro or unit data).
 */
function plainValue(s: GraphSymbol, memberScopes: ReadonlySet<string>) {
  if (!VALUE_KINDS.has(s.kind)) return false;
  const d = data(s);
  return (
    Object.keys(d).every(
      (field) => PLAIN_DATA.has(field) || SETUP_UNREAD_DATA.has(field),
    ) && !memberScopes.has(str(d.scope))
  );
}

/**
 * Whether setup reads a kept symbol and this run's alike: every field as
 * setupSurface gives it, but the file symbol's range (it spans every label,
 * so it grows with an item added after the others).
 */
function sameForSetup(kept: GraphSymbol, now: GraphSymbol): boolean {
  const a = setupSurface(kept) as unknown as Record<string, unknown>,
    b = setupSurface(now) as unknown as Record<string, unknown>;
  const fields = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const field of fields)
    if (
      !(field === "range" && now.key === "file") &&
      JSON.stringify(a[field]) !== JSON.stringify(b[field])
    )
      return false;
  return true;
}

type Facts = { symbols: GraphSymbol[]; links: GraphLink[] };

/**
 * A file whose status and data are the kept ones (the caller compares
 * them): this run's facts, each the kept object where setup reads it alike,
 * with the plain value items it adds and removes; undefined when any other
 * symbol differs, or any surface link but those items' `contains` links,
 * each at its own position (a link's id is its position), so an item added
 * after the file's other items and a renamed one qualify.
 */
export function fileValueDelta(
  kept: Facts,
  now: Facts,
): (Facts & { delta: ValueDelta }) | undefined {
  const found = symbolDelta(kept.symbols, now.symbols);
  if (!found) return undefined;
  const { delta } = found;
  const surfaceCount = (links: readonly GraphLink[]) =>
    links.filter((l) => !FILE_LOCAL_LINKS.has(l.kind)).length;
  const keptCount = surfaceCount(kept.links),
    nowCount = surfaceCount(now.links);
  const itemLink = (link: GraphLink | undefined, items: GraphSymbol[]) =>
    !link ||
    (link.kind === "contains" &&
      items.some((s) => s.key === str(data(link).key)));
  const links: GraphLink[] = [];
  for (let j = 0; j < Math.max(keptCount, nowCount); j++) {
    const before = j < keptCount ? kept.links[j] : undefined,
      link = j < nowCount ? now.links[j] : undefined;
    if (before && link && JSON.stringify(before) === JSON.stringify(link))
      links.push(before);
    else if (itemLink(before, delta.removed) && itemLink(link, delta.added)) {
      if (link) links.push(link);
    } else return undefined;
  }
  for (const link of now.links.slice(nowCount)) links.push(link);
  return { symbols: found.symbols, links, delta };
}

/** The symbol half of fileValueDelta. */
function symbolDelta(
  kept: readonly GraphSymbol[],
  now: readonly GraphSymbol[],
): { symbols: GraphSymbol[]; delta: ValueDelta } | undefined {
  const keptById = new Map(kept.map((s) => [s.id, s]));
  const nowIds = new Set(now.map((s) => s.id));
  const memberScopes = new Set(
    [...kept, ...now]
      .filter((s) => s.kind === "impl" || s.kind === "trait")
      .map((s) => s.identity),
  );
  const delta: ValueDelta = { added: [], removed: [] };
  const symbols: GraphSymbol[] = [];
  for (const s of now) {
    const before = keptById.get(s.id);
    if (before) {
      if (!sameForSetup(before, s)) return undefined;
      symbols.push(before);
    } else if (plainValue(s, memberScopes)) {
      delta.added.push(s);
      symbols.push(s);
    } else return undefined;
  }
  for (const s of kept)
    if (!nowIds.has(s.id))
      if (plainValue(s, memberScopes)) delta.removed.push(s);
      else return undefined;
  return delta.added.length || delta.removed.length
    ? { symbols, delta }
    : undefined;
}

/** Where a glob of keyword segments (`super::*`) leads from a place. */
function keywordTarget(
  st: RustResolver,
  loc: Place,
  segments: readonly string[],
): Place | undefined {
  let at: Place | null | undefined = loc;
  for (const segment of segments) {
    if (!at) return undefined;
    at =
      segment === "crate"
        ? st.roots.get(at.crate.root)
        : segment === "super"
          ? at.parent
          : at;
  }
  return at ?? undefined;
}

/**
 * Whether a glob import may reach one of `modules` (`root|scope`): one of
 * keyword segments by where it leads, any other by its last segment, which
 * may name the module (`names`), or a crate root (`rootReached`).
 */
function globMayReach(
  st: RustResolver,
  link: GraphLink,
  modules: ReadonlySet<string>,
  names: ReadonlySet<string>,
  rootReached: boolean,
): boolean {
  const path = link.targetName.replace(/(?:^|::)\*$/, "");
  const segments = path ? path.split("::") : [];
  if (!segments.length || segments.some((s) => !s)) return true;
  if (segments.every((s) => KEYWORDS.has(s)))
    return ownerPlace(st, link.file, str(data(link).scope)).some((loc) => {
      const target = keywordTarget(st, loc, segments);
      return !target || modules.has(`${target.crate.root}|${target.scope}`);
    });
  const last = segments.at(-1)!;
  return rootReached || KEYWORDS.has(last) || names.has(last);
}

/**
 * Whether a name lookup setup makes may meet the delta's names: a standard
 * macro name, an explicit import or `macro_use` spelling one, or a glob
 * that may reach an item's module.
 */
function lookupsMayMeet(st: RustResolver, delta: ValueDelta): boolean {
  const items = [...delta.added, ...delta.removed];
  const names = new Set(items.map((s) => s.name));
  const standard = st.ctx.dependencyReader?.sources.standardMacros ?? [];
  if (
    [...names].some((name) => shippedStandardMacros.has(name)) ||
    standard.some((name) => names.has(name))
  )
    return true;
  for (const binding of st.attributeBindings.values())
    for (const request of binding.macroUseImports ?? [])
      if (request.names?.some((name) => names.has(name))) return true;
  const imports = st.ctx.links.filter((l) => l.kind === "imports");
  const explicit = imports.filter((l) => !data(l).glob);
  for (const link of explicit)
    if (
      names.has(str(data(link).alias)) ||
      link.targetName.split("::").some((segment) => names.has(segment))
    )
      return true;
  // The items' modules, the names they go by (their own, and an explicit
  // import's alias of one), and whether one is a crate root.
  const modules = new Set<string>(),
    moduleNames = new Set<string>();
  let rootReached = false;
  for (const s of items)
    for (const loc of ownerPlace(st, s.file, str(data(s).scope))) {
      modules.add(`${loc.crate.root}|${loc.scope}`);
      if (!loc.scope) rootReached = true;
      else moduleNames.add(loc.scope.split("::").at(-1)!);
    }
  for (const link of explicit)
    if (moduleNames.has(link.targetName.split("::").at(-1)!))
      moduleNames.add(str(data(link).alias));
  return imports.some(
    (link) =>
      !!data(link).glob &&
      globMayReach(st, link, modules, moduleNames, rootReached),
  );
}

/**
 * Patches a kept setup, restored into `st` for this run, to the run's
 * symbols: the symbol list and local keys as indexSymbols makes them, each
 * removed item's table entries dropped and each added one's put where the
 * symbol order puts it (layoutCrates), with the removed items' presence
 * answers. Declines, changing nothing, when a setup lookup may meet one of
 * the names, or when a removed item leaves its file and scope without any
 * item (its owner places would leave the cache). The owner places the
 * check asks for leave the cache after it, but the added items'.
 */
export function patchSetup(
  st: RustResolver,
  snapshot: SetupSnapshot,
  delta: ValueDelta,
): boolean {
  const owners = new Set(st.ownerCache.keys());
  for (const s of delta.added) owners.add(`${s.file}|${str(data(s).scope)}`);
  const meets = lookupsMayMeet(st, delta);
  for (const key of [...st.ownerCache.keys()])
    if (!owners.has(key)) st.ownerCache.delete(key);
  if (meets) return false;
  const symbols = setupSymbols(st);
  const scopes = new Set(symbols.map((s) => `${s.file}|${str(data(s).scope)}`));
  if (delta.removed.some((s) => !scopes.has(`${s.file}|${str(data(s).scope)}`)))
    return false;
  st.symbols.length = 0;
  for (const s of symbols) st.symbols.push(s);
  st.byLocalKey.clear();
  for (const s of symbols) st.byLocalKey.set(localKey(s), s);
  for (const s of delta.removed)
    for (const loc of ownerPlace(st, s.file, str(data(s).scope))) {
      const k = itemKey(st, loc, s);
      const rest = (st.table.get(k) ?? []).filter((t) => t.id !== s.id);
      if (rest.length) st.table.set(k, rest);
      else st.table.delete(k);
    }
  const order = new Map(symbols.map((s, i) => [s.id, i]));
  for (const s of delta.added) {
    const at = order.get(s.id)!;
    for (const loc of ownerPlace(st, s.file, str(data(s).scope))) {
      const k = itemKey(st, loc, s);
      const list = [...(st.table.get(k) ?? [])];
      const after = list.findIndex((t) => (order.get(t.id) ?? -1) > at);
      list.splice(after < 0 ? list.length : after, 0, s);
      st.table.set(k, list);
    }
  }
  // A removed item's presence answers (resolve-lazy.ts itemPresence), with
  // what the lazy caches keep for them, here and in the kept copies.
  const removed = new Set(delta.removed.map((s) => s.id));
  const cache = st.itemPresenceCache;
  for (const key of [...cache.keys()])
    if (removed.has(key.slice(0, key.indexOf("|")))) {
      cache.delete(key);
      for (const field of ["lazyTraces", "lazyHeights"] as const) {
        st[field].get(cache)?.delete(key);
        (snapshot.weak.get(field)?.get(cache) as Map<string, unknown>)?.delete(
          key,
        );
      }
    }
  resaveFields(snapshot, st, [
    "symbols",
    "byLocalKey",
    "table",
    "ownerCache",
    "itemPresenceCache",
  ]);
  return true;
}
