// SPDX-License-Identifier: MIT
/** The names a module or item exposes, and whether they are present. */
import { MAY_BE_ABSENT } from "../../target-lists.js";
import type { GraphLink, GraphSymbol } from "../../types.js";
import { implies } from "./resolve-attributes.js";
import { accepts, data, str } from "./resolve-common.js";
import { find } from "./resolve-find.js";
import {
  associatedUnknown,
  broken,
  key,
  ownerPlace,
  qualified,
} from "./resolve-layout.js";
import { itemPresence, possible } from "./resolve-lazy.js";
import { macroIdentityAccepts } from "./resolve-macro-identity.js";
import { conditionsFor } from "./resolve-places.js";
import { UNKNOWN, empty, merge } from "./resolve-scope-reads.js";
import type { RustResolver } from "./resolve-state.js";
import type { Found, Namespace, Place } from "./resolve-types.js";

export function children(
  st: RustResolver,
  s: GraphSymbol,
  rest: string[],
  ns: Namespace,
  seen: Set<string>,
  allowGlobs: boolean,
  // Where `s`, if it is a module, is on this path (`modulePlacesIn`).
  places: readonly Place[],
  accessFrom?: Place,
  variantsOnly = false,
): Found {
  if (s.kind !== "module" && !rest.length)
    return {
      symbols: accepts(s, ns) && macroIdentityAccepts(st, s, ns) ? [s] : [],
      complete: true,
    };
  if (s.kind === "module") {
    // C-57: a failed module file is cited, and searched, only where it
    // can apply: a file whose predicate the access excludes is never the
    // module there. A readable one is filtered by its placement guard
    // alone (filtering it by all its conditions took proofs away
    // elsewhere: helix-stdx's faccess.rs lost its std prelude names).
    const destinations = (
      data(s).unit ? [st.roots.get(s.file)!].filter(Boolean) : places
    ).filter((dest) => {
      // In the form the lookup key holds them (sorted, once each).
      const access =
        accessFrom?.crate.root === dest.crate.root
          ? [...new Set(accessFrom.conditions ?? [])].sort()
          : [];
      // Sol review of eb77db7b, item 4: a readable file is searched only
      // where its placement guard (the `cfg_attr(path)` route that makes it
      // the module) can hold with the access's own conditions: a `fast`
      // call never binds what only the `not(fast)` file declares.
      if (!st.failedFiles.has(dest.file))
        return (
          !dest.pathPredicate?.length ||
          possible(st, [...dest.pathPredicate, ...access])
        );
      return possible(st, [...(dest.conditions ?? []), ...access]);
    });
    const failed = destinations
      .filter((p) => st.failedFiles.has(p.file) && !p.directoryUnverified)
      .map((p) => p.file);
    if (failed.length) return broken(st, failed);
    if (!rest.length)
      return {
        symbols: accepts(s, ns) ? [s] : [],
        complete: !st.moduleIncomplete.has(s.id),
      };
    const found = destinations.length
      ? merge(
          st,
          destinations.map((dest) =>
            dest.directoryUnverified && st.failedFiles.has(dest.file)
              ? {
                  symbols: [],
                  complete: false,
                  reason: "module-layout-unverified",
                }
              : find(
                  st,
                  rest.join("::"),
                  {
                    ...dest,
                    ...(st.libraryLookup ? { libraryModuleMember: true } : {}),
                    conditions: [
                      ...(dest.conditions ?? []),
                      ...(accessFrom?.crate.root === dest.crate.root
                        ? (accessFrom.conditions ?? [])
                        : []),
                    ],
                  },
                  dest.local,
                  ns,
                  seen,
                  allowGlobs,
                  accessFrom,
                ),
          ),
        )
      : empty(st, false);
    return st.moduleIncomplete.has(s.id)
      ? {
          ...found,
          complete: false,
          reason: "conditional module path lacks captured alternatives",
        }
      : found;
  }
  if (s.kind === "type" && rest.length) {
    // Following a type alias does not give this reference a written crate
    // path or an import binding. Checkout lookup can still follow it.
    if (st.libraryLookup) return empty(st, false);
    const rhs = str(data(s).aliasType);
    if (
      !rhs ||
      (data(s).generics as string[] | undefined)?.length ||
      !/^(?:::)?[\p{ID_Start}_][\p{ID_Continue}_]*(?:::[\p{ID_Start}_][\p{ID_Continue}_]*)*$/u.test(
        rhs,
      )
    )
      return empty(st, false);
    return merge(
      st,
      ownerPlace(st, s.file, str(data(s).scope)).map((p) =>
        find(
          st,
          [rhs, ...rest].join("::"),
          p,
          str(data(s).scope),
          ns,
          seen,
          allowGlobs,
          accessFrom,
        ),
      ),
    );
  }
  if (variantsOnly && s.kind === "enum" && rest.length !== 1) return empty(st);
  if (s.kind === "enum" && rest.length === 1) {
    return merge(
      st,
      ownerPlace(st, s.file, str(data(s).scope)).map((loc) => {
        const listed =
          st.table.get(
            key(
              st,
              loc.crate.root,
              [qualified(st, loc, str(data(s).scope)), s.name, rest[0]]
                .filter(Boolean)
                .join("::"),
            ),
          ) ?? [];
        const branch = {
          ...loc,
          conditions: [
            ...(loc.conditions ?? []),
            ...(accessFrom?.crate.root === loc.crate.root
              ? (accessFrom.conditions ?? [])
              : []),
            ...conditionsFor(st, s, loc.crate.root),
          ],
        };
        const alternatives = listed.filter((x) =>
          possible(st, [
            ...(branch.conditions ?? []),
            ...conditionsFor(st, x, loc.crate.root),
          ]),
        );
        const ss = alternatives.filter((x) => accepts(x, ns));
        const found = conditional(
          st,
          { symbols: ss, complete: true },
          alternatives,
          branch,
        );
        return !variantsOnly && (!listed.length || !found.complete)
          ? merge(st, [found, associatedUnknown(st, rest[0]!, ns)])
          : found;
      }),
    );
  }
  return rest.length === 1
    ? associatedUnknown(st, rest[0]!, ns)
    : empty(st, false);
}

export function present(
  st: RustResolver,
  items: (GraphSymbol | GraphLink)[],
  loc: Place,
): boolean {
  const cs = items
    .filter((s) => !itemPresence(st, s).length)
    .map((s) =>
      conditionsFor(st, s, loc.crate.root).filter(
        (c) => !implies(st, loc.conditions ?? [], c),
      ),
    );
  return (
    cs.some((c) => !c.length) ||
    cs.some(
      (c) =>
        c.length === 1 &&
        !c[0]!.includes("?") &&
        cs.some(
          (d) =>
            d.length === 1 &&
            (d[0] === `not(${c[0]})` || c[0] === `not(${d[0]})`),
        ),
    )
  );
}

export function conditional(
  st: RustResolver,
  found: Found,
  items: (GraphSymbol | GraphLink)[],
  loc: Place,
): Found {
  if (items.some((s) => itemPresence(st, s).length)) {
    const { failedFiles: possibleFailure, ...rest } = found;
    return {
      ...rest,
      complete: false,
      opaqueAttributes: [
        ...new Set([
          ...(found.opaqueAttributes ?? []),
          ...items.flatMap((item) => itemPresence(st, item)),
        ]),
      ].sort(),
      reason:
        "item-under-opaque-attribute" +
        (possibleFailure?.length ? "; failed-file-unseen-declarations" : ""),
    };
  }
  if (!items.length || present(st, items, loc)) return found;
  const unlisted =
    found.unlisted ??
    (found.complete
      ? undefined
      : (found.reason || UNKNOWN)
          .split(/;\s*/)
          .filter((reason) => reason !== MAY_BE_ABSENT)
          .join("; "));
  return {
    ...found,
    complete: false,
    reason: MAY_BE_ABSENT,
    ...(unlisted ? { unlisted } : {}),
  };
}
