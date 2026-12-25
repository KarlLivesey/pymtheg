// SPDX-License-Identifier: MIT
/** Crate layout: module placements, failures in reach and the item table. */
import type { GraphLink, GraphSymbol } from "../../types.js";
import {
  contextOf,
  decided,
  gates,
  implies,
  origins,
} from "./resolve-attributes.js";
import { accepts, data, str, unique } from "./resolve-common.js";
import { possible, shadowFromParents } from "./resolve-lazy.js";
import { reachable } from "./resolve-lookup-path.js";
import { conditionsFor } from "./resolve-places.js";
import type { RustResolver } from "./resolve-state.js";
import type { Found, Namespace, Place } from "./resolve-types.js";
import { walk } from "./resolve-walk.js";
import { posix as p } from "node:path";
import { addToGroup } from "../../../shared/groups.js";

/**
 * Where a module can be on a path from `crate`: the crate itself for one it
 * declares, else what it depends on too. A file can be a module of many
 * crates (`tests/common` of every test program), and searching it in all of
 * them at each step of a path multiplies them.
 */
export function modulePlacesIn(
  st: RustResolver,
  module: GraphSymbol,
  crate: string,
  dependencies = false,
): readonly Place[] {
  const byCrate = st.crateModulePlaces.get(module.id);
  if (!byCrate) return [];
  if (!dependencies) return byCrate.get(crate) ?? [];
  const reached = reachable(st, crate);
  const [few, many] =
    reached.size < byCrate.size ? [reached, byCrate] : [byCrate, reached];
  return [...few.keys()].flatMap((root) =>
    many.has(root) ? byCrate.get(root)! : [],
  );
}

/**
 * Reports each decided link's gates (`markConditions`), from the contexts
 * setup reads. A kept setup (analyze-and-resolve.ts) reports them again for its
 * run's links.
 */
export function markLinkConditions(
  st: RustResolver,
  links: Iterable<GraphLink> = st.ctx.links,
) {
  if (st.markConditions)
    for (const link of links)
      if (contextOf(st, link)?.implicit.length) {
        const gates = conditionsFor(st, link);
        if (decided(st, link.file)) st.markConditions(link, gates);
      }
}

export function layoutCrates(st: RustResolver) {
  for (const crate of st.packages) {
    const place: Place = {
      crate,
      file: crate.root,
      scope: "",
      local: "",
      directory: p.dirname(crate.root),
      parent: null,
      noImplicitPrelude: !!data(st.units.get(crate.root) ?? {})
        .noImplicitPrelude,
      symbol: st.units.get(crate.root)!,
      conditions: (data(st.units.get(crate.root) ?? {}).conditions ??
        []) as string[],
      shadowableAttributes: st.units.get(crate.root)
        ? origins(st, st.units.get(crate.root)!)
        : [],
      attributeGates: st.units.get(crate.root)
        ? gates(st, st.units.get(crate.root)!)
        : [],
    };
    st.roots.set(crate.root, place);
    walk(st, place, new Set());
  }

  for (const loc of st.places) {
    const k = `${loc.file}|${loc.local}`;
    const list = st.placesByScope.get(k) ?? [];
    list.push(loc);
    st.placesByScope.set(k, list);
  }

  // All owner placements come from this finished walk. If their directories
  // are verified, no individual owner lookup can add a layout condition.
  st.anyUnverifiedDirectory = st.places.some(
    (place) => place.directoryUnverified,
  );

  st.attributeContextReady = true;

  for (const list of st.modulePlaces.values())
    for (const dest of list) {
      const known = st.placementGuards.get(dest.file);
      if (known === null) continue;
      if (!dest.pathPredicate?.length) st.placementGuards.set(dest.file, null);
      else
        st.placementGuards.set(dest.file, [
          ...(known ?? []),
          dest.pathPredicate,
        ]);
    }

  for (const list of [...st.modulePlaces.values(), [...st.roots.values()]])
    for (const dest of list)
      if (dest.pathPredicate?.length || st.failedFiles.has(dest.file))
        st.accessSensitiveCrates.add(dest.crate.root);

  // Do not carry an assumed standard test gate through a file module when its
  // attribute head may instead be a macro binding in the enclosing context.
  for (const place of st.places) {
    const gs = place.attributeGates ?? [];
    if (!gs.length) continue;
    const removable = new Set(
      gs.filter((g) => !g.explicit).map((g) => g.condition),
    );
    place.conditions = [
      ...new Set([
        ...(place.conditions ?? []).filter((c) => !removable.has(c)),
        ...gs
          .filter((g) => g.explicit || !shadowFromParents(st, g))
          .map((g) => g.condition),
      ]),
    ];
  }

  markLinkConditions(st);

  for (const loc of st.places)
    if (st.failedFiles.has(loc.file) && !loc.directoryUnverified) {
      const key = `${loc.crate.root}|${loc.scope}`;
      st.failedByScope.set(
        key,
        [...new Set([...(st.failedByScope.get(key) ?? []), loc.file])].sort(),
      );
      st.failedByCrate.set(
        loc.crate.root,
        [
          ...new Set([
            ...(st.failedByCrate.get(loc.crate.root) ?? []),
            loc.file,
          ]),
        ].sort(),
      );
    }
  st.internalFailures = new Set(
    st.ctx.files
      .filter((f) =>
        f.result.diagnostics.some((d) =>
          d.message.startsWith("Rust parser internal error"),
        ),
      )
      .map((f) => f.path),
  );

  const members = new Set(
    st.symbols
      .filter((s) => ["impl", "trait"].includes(s.kind))
      .map((s) => `${s.file}|${s.identity}`),
  );

  for (const s of st.symbols)
    if (
      members.has(`${s.file}|${str(data(s).scope)}`) &&
      ["const", "type"].includes(s.kind)
    ) {
      addToGroup(st.associatedNames, s.name, s);
    }

  for (const s of st.symbols) {
    if (members.has(`${s.file}|${str(data(s).scope)}`)) continue;
    for (const loc of ownerPlace(st, s.file, str(data(s).scope))) {
      if (data(s).macroRules) {
        const exports = (data(s).macroExportConditions ?? []) as string[][];
        if (exports.length) {
          const k = key(st, loc.crate.root, s.name);
          const residual = exports.map((cs) =>
            cs.filter((c) => !implies(st, conditionsFor(st, s), c)),
          );
          const exportCondition = residual.some((cs) => !cs.length)
            ? []
            : [
                residual.length === 1 && residual[0]!.length === 1
                  ? residual[0]![0]!
                  : `any(${residual.map((cs) => `all(${cs.join(",")})`).join(",")})`,
              ];
          const pathConditions = [
            ...(loc.conditions ?? []).filter(
              (c) => !implies(st, conditionsFor(st, s), c),
            ),
            ...exportCondition,
          ];
          const exported = {
            ...s,
            data: {
              ...data(s),
              visibility: "pub",
              macroPathCondition:
                pathConditions.length === 1
                  ? pathConditions[0]!
                  : pathConditions.length
                    ? `all(${pathConditions.join(",")})`
                    : "",
            },
          };
          st.table.set(k, unique([...(st.table.get(k) ?? []), exported]));
        }
        continue;
      }
      if (data(s).unit && loc.scope) continue;
      const q = data(s).unit
        ? loc.scope
        : [
            qualified(st, loc, str(data(s).scope)),
            str(data(s).exportedMacroName) || s.name,
          ]
            .filter(Boolean)
            .join("::");
      const k = key(st, loc.crate.root, q);
      const list = st.table.get(k) ?? [];
      list.push(s);
      st.table.set(k, unique(list));
      const aliases = [
        ...((data(s).exportedMacroNames ?? []) as string[]),
        ...(data(s).semanticKind === "macro" ? [s.name] : []),
      ];
      for (const alias of aliases) {
        const aliasKey = key(
          st,
          loc.crate.root,
          [qualified(st, loc, str(data(s).scope)), alias]
            .filter(Boolean)
            .join("::"),
        );
        st.table.set(aliasKey, unique([...(st.table.get(aliasKey) ?? []), s]));
      }
    }
  }
}

export const ownerPlace = (
  st: RustResolver,
  file: string,
  scope: string,
): Place[] => {
  const k = `${file}|${scope}`;
  const cached = st.ownerCache.get(k);
  if (cached) return cached;
  const result: Place[] = [];
  const found = new Set<string>();
  let local = scope;
  while (true) {
    const level = st.placesByScope.get(`${file}|${local}`) ?? [];
    for (const loc of level) if (!found.has(loc.crate.root)) result.push(loc);
    for (const loc of level) found.add(loc.crate.root);
    if (!local) break;
    local = local.includes("::") ? local.slice(0, local.lastIndexOf("::")) : "";
  }
  st.ownerCache.set(k, result);
  return result;
};

/** The places in `root`'s crate, or all of them when it has none. */
export const layoutPlaces = (
  st: RustResolver,
  places: Place[],
  root?: string,
): Place[] => {
  const own = root ? places.filter((loc) => loc.crate.root === root) : [];
  return own.length ? own : places;
};

/**
 * C-57: the places of a file where a site under `conditions` can exist.
 * A file declared by two module files chosen by opposite `cfg_attr(path)`
 * predicates (embassy-nrf's `usb/vbus_detect.rs`, declared by both
 * `usb/mod.rs` and `usb/usbhs.rs`) has a place under each predicate; a
 * `#[cfg(feature = …)]` site exists in only one of them, so the other is
 * never looked up for it. With no possible place, all are kept.
 */
export const sitePlaces = (
  st: RustResolver,
  file: string,
  scope: string,
  conditions: readonly string[],
): Place[] => {
  const all = ownerPlace(st, file, scope);
  if (all.length < 2) return all;
  const live = all.filter((p) =>
    possible(st, [...(p.conditions ?? []), ...conditions]),
  );
  return live.length ? live : all;
};

export const placementOf = (st: RustResolver, file: string): string[] => {
  const guards = st.placementGuards.get(file);
  if (!guards?.length) return [];
  return guards.length === 1
    ? guards[0]!
    : [`any(${guards.map((g) => `all(${g.join(",")})`).join(",")})`];
};

export const libraryOpaque = (st: RustResolver, q: string) =>
  st.macroIdentityProbe
    ? st.hardOpaqueScopes.has(q)
    : st.libraryOpaqueScopes.has(q) ||
      [...(st.opaqueAttributeStarts.get(q) ?? [])].some(
        (start) => start !== st.libraryAttributeStart,
      );

export const broken = (st: RustResolver, files: string[]): Found => {
  const causes = [...new Set(files)]
    .filter((f) => !st.internalFailures.has(f))
    .sort();
  return {
    symbols: [],
    complete: false,
    reason: causes.length ? "invalid-code" : "parser-internal-error",
    ...(causes.length ? { failedFiles: causes } : {}),
  };
};

export const qualified = (st: RustResolver, loc: Place, local: string) =>
  [loc.scope, local.slice(loc.local.length).replace(/^::/, "")]
    .filter(Boolean)
    .join("::");

export const key = (st: RustResolver, root: string, scope: string) =>
  `${root}|${scope}`;

export const associatedUnknown = (
  st: RustResolver,
  name: string,
  ns: Namespace,
): Found => ({
  symbols: (st.associatedNames.get(name) ?? []).filter((s) => accepts(s, ns)),
  complete: false,
  reason: "associated-member-lookup-unverified",
});
