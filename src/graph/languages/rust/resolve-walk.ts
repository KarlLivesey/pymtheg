// SPDX-License-Identifier: MIT
/** Walking a crate's module tree into places. */
import { addToGroup } from "../../../shared/groups.js";
import { possible as cfgPossible } from "./cfg.js";
import { gates, origins } from "./resolve-attributes.js";
import { data, str, unique } from "./resolve-common.js";
import {
  capturedParentModulePath,
  hintedFiles,
  moduleDirectories,
  plainModulePath,
} from "./resolve-places.js";
import type { RustResolver } from "./resolve-state.js";
import type { Data, Place } from "./resolve-types.js";
import { posix as p } from "node:path";

export function walk(st: RustResolver, place: Place, ancestors: Set<string>) {
  const visitKey = `${place.crate.root}|${place.file}|${place.local}`;
  if (ancestors.has(visitKey)) {
    st.recursivePlaces.push(place);
    return;
  }
  st.places.push(place);
  const next = new Set([...ancestors, visitKey]);
  for (const s of st.moduleDeclarations.get(`${place.file}|${place.local}`) ??
    []) {
    if (place.uncertain) st.moduleIncomplete.add(s.id);
    const local = s.identity;
    const relative = local.slice(place.local.length).replace(/^::/, "");
    const scope = [place.scope, relative].filter(Boolean).join("::");
    const destinations: Place[] = [];
    if (data(s).inline) {
      const layout = moduleDirectories(
        st,
        data(s),
        [p.join(place.directory, s.name)],
        place.directory,
        true,
      );
      if (layout.uncertain) st.moduleIncomplete.add(s.id);
      for (const directory of layout.directories)
        destinations.push({
          ...place,
          scope,
          local,
          directory,
          directoryUnverified: !!place.directoryUnverified || layout.uncertain,
          noImplicitPrelude:
            !!place.noImplicitPrelude || !!data(s).noImplicitPrelude,
          parent: place,
          symbol: s,
          conditions: [
            ...(place.conditions ?? []),
            ...((data(s).conditions ?? []) as string[]),
          ],
          shadowableAttributes: [
            ...(place.shadowableAttributes ?? []),
            ...origins(st, s),
          ],
          attributeGates: [...(place.attributeGates ?? []), ...gates(st, s)],
          uncertain:
            place.uncertain ||
            st.moduleIncomplete.has(s.id) ||
            layout.uncertain,
        });
    } else {
      const path = str(data(s).path);
      const pathValues = (data(s).paths ?? []) as string[];
      const parentPath =
        !!data(s).pathExplicit &&
        !place.local &&
        !data(s).blockModuleLocation &&
        capturedParentModulePath(st, path, place.file);
      const pathUnverified =
        !!data(s).pathOpaque ||
        pathValues.some(
          (value) =>
            !plainModulePath(st, value) && !(parentPath && value === path),
        );
      const locationUnverified =
        !!place.directoryUnverified ||
        pathUnverified ||
        data(s).blockModuleLocation === "inline" ||
        (data(s).blockModuleLocation === "direct" && !data(s).pathExplicit);
      const pathTargets = new Set(
        ((data(s).paths ?? []) as string[]).map((path) =>
          p.normalize(
            p.join(place.local ? place.directory : p.dirname(place.file), path),
          ),
        ),
      );
      const ordinary = [
        p.join(place.directory, `${s.name}.rs`),
        p.join(place.directory, s.name, "mod.rs"),
      ];
      const possible = [
        ...new Set([
          // With an unconditional fallback path, the ordinary file is never
          // the module.
          ...(data(s).pathExplicit ||
          path ||
          ((data(s).pathAlternatives ?? []) as { conditions: string[] }[]).some(
            (a) => !a.conditions.length,
          )
            ? []
            : ordinary),
          ...pathTargets,
          ...(locationUnverified
            ? hintedFiles(
                st,
                pathValues.length
                  ? pathValues.map((value) =>
                      p.basename(value.replaceAll("\\", "/")),
                    )
                  : [s.name + ".rs"],
              )
            : []),
        ]),
      ];
      if (locationUnverified) st.moduleIncomplete.add(s.id);
      // C-24: with only `cfg_attr(…, path = …)` alternatives, a build that
      // enables none of them needs the plain module file. When the checkout
      // has none, that build does not compile (E0583), so the captured
      // alternatives are every module this declaration can be.
      if (pathTargets.size && [...pathTargets].some((f) => !st.files.has(f)))
        st.moduleIncomplete.add(s.id);
      const targets = possible.filter((f) => st.files.has(f));
      // C-57: a module file chosen by `cfg_attr(…, path = …)` is the
      // module only under that predicate; the default file only when none
      // applies. Everything declared in it is conditional the same way.
      const alternatives = (data(s).pathAlternatives ?? []) as {
        path: string;
        conditions: string[];
      }[];
      const all = (cs: readonly string[]) => `all(${cs.join(",")})`;
      // Sol review of eb77db7b, item 2: Rust uses the first active `path`
      // attribute, so each alternative is the module only where no earlier
      // one applies; an unconditional one after them is the fallback.
      const effective = alternatives.map((a, k) => [
        ...a.conditions,
        ...alternatives.slice(0, k).map((b) => `not(${all(b.conditions)})`),
      ]);
      const fallback = alternatives.some((a) => !a.conditions.length);
      const named = (a: { path: string }) =>
        p.normalize(
          p.join(place.local ? place.directory : p.dirname(place.file), a.path),
        );
      const ordinaryDirectory = (file: string) =>
        p.basename(file) === "mod.rs"
          ? p.dirname(file)
          : p.join(p.dirname(file), p.basename(file, ".rs"));
      /**
       * Each way a file is this module: the predicate under which it is,
       * and the module directory its children are read from. A file an
       * alternative names is the module under that alternative, read from
       * its own folder; the ordinary file where no alternative applies,
       * read from its module folder. A conditional path naming the
       * ordinary file keeps both (item 3).
       */
      const routesFor = (
        file: string,
      ): { predicate: string[]; directories: Set<string> }[] => {
        const routes: { predicate: string[]; directories: Set<string> }[] = [];
        if (alternatives.length) {
          const selecting = alternatives
            .map((a, k) => ({ a, k }))
            .filter(({ a }) => named(a) === file);
          if (selecting.length)
            routes.push({
              predicate:
                selecting.length === 1
                  ? [...effective[selecting[0]!.k]!]
                  : [
                      `any(${selecting.map(({ k }) => all(effective[k]!)).join(",")})`,
                    ],
              directories: new Set([p.dirname(file)]),
            });
          if (!fallback && !path && ordinary.includes(file))
            routes.push({
              predicate: [
                `not(any(${alternatives.map((a) => all(a.conditions)).join(",")}))`,
              ],
              directories: new Set([ordinaryDirectory(file)]),
            });
          // A route no build takes is no place of the file: with
          // `not(x)` naming the ordinary file, its own default route is
          // `not(any(x, not(x)))`. The alternatives also carry the
          // declaration's outer `#[cfg]`, so the route is judged with it
          // (embassy-nrf's `usb/mod.rs` under `#[cfg(any(…))]`).
          const declaredUnder = [
            ...(place.conditions ?? []),
            ...((data(s).conditions ?? []) as string[]),
          ];
          const taken = routes.filter((r) =>
            cfgPossible([...declaredUnder, ...r.predicate]),
          );
          if (taken.length && taken.length < routes.length)
            routes.splice(0, routes.length, ...taken);
          if (!routes.length)
            routes.push({
              predicate: [],
              directories: new Set([p.dirname(file)]),
            });
        } else {
          const directories = new Set<string>();
          if (pathTargets.has(file)) directories.add(p.dirname(file));
          if (!data(s).pathExplicit && !path && ordinary.includes(file))
            directories.add(ordinaryDirectory(file));
          routes.push({ predicate: [], directories });
        }
        if (locationUnverified)
          for (const route of routes) route.directories.add(p.dirname(file));
        return routes;
      };
      const fileConditions = targets.map((f) =>
        ((data(st.units.get(f) ?? {}).conditions ?? []) as string[]).filter(
          // A previous phase can mark a file that also has a guessed
          // placement. That marker is not an inner cfg on this declaration.
          (gate) => gate !== "?module-layout",
        ),
      );
      if (fileConditions.length) {
        const same = fileConditions.every(
          (cs) => JSON.stringify(cs) === JSON.stringify(fileConditions[0]),
        );
        st.moduleConditions.set(s.id, [
          ...((data(s).conditions ?? []) as string[]),
          ...(same ? fileConditions[0]! : ["?module-file-cfg"]),
        ]);
      }

      if (!targets.length) st.moduleIncomplete.add(s.id);
      st.moduleTargets.set(
        s.id,
        unique([
          ...(st.moduleTargets.get(s.id) ?? []),
          ...targets.map((f) => st.units.get(f)!).filter(Boolean),
        ]),
      );
      for (const file of targets)
        for (const route of routesFor(file)) {
          const directories = route.directories;
          const predicate = route.predicate;
          // An unconditional outer path is first and makes the inner path unused.
          const innerLayout = (
            data(s).pathExplicit && path
              ? {}
              : (data(st.units.get(file) ?? {}).innerModulePath ?? {})
          ) as Data;
          const layout = moduleDirectories(
            st,
            innerLayout,
            [...directories],
            p.dirname(file),
            false,
          );
          if (layout.uncertain) st.moduleIncomplete.add(s.id);
          for (const directory of layout.directories)
            destinations.push({
              crate: place.crate,
              file,
              local: "",
              scope,
              noImplicitPrelude:
                !!place.noImplicitPrelude ||
                !!data(s).noImplicitPrelude ||
                !!data(st.units.get(file) ?? {}).noImplicitPrelude,
              parent: place,
              symbol: s,
              conditions: [
                ...(place.conditions ?? []),
                ...((data(s).conditions ?? []) as string[]),
                ...((data(st.units.get(file) ?? {}).conditions ??
                  []) as string[]),
                ...predicate,
              ],
              // A file under a chosen file is placed only where its
              // ancestors' routes hold too: `fast/mod.rs` and
              // `slow/mod.rs` both declaring `pub mod fs` give two `fs`
              // files of one module path, each under its parent's
              // predicate. Inline modules inherit it with the place.
              ...(place.pathPredicate?.length || predicate.length
                ? {
                    pathPredicate: [
                      ...(place.pathPredicate ?? []),
                      ...predicate,
                    ],
                  }
                : {}),
              shadowableAttributes: [
                ...(place.shadowableAttributes ?? []),
                ...origins(st, s),
                ...(st.units.get(file) ? origins(st, st.units.get(file)!) : []),
              ],
              attributeGates: [
                ...(place.attributeGates ?? []),
                ...gates(st, s),
                ...(st.units.get(file) ? gates(st, st.units.get(file)!) : []),
              ],
              uncertain:
                place.uncertain ||
                st.moduleIncomplete.has(s.id) ||
                layout.uncertain,
              directory,
              directoryUnverified: locationUnverified || layout.uncertain,
            });
        }
    }
    st.modulePlaces.set(s.id, [
      ...(st.modulePlaces.get(s.id) ?? []),
      ...destinations,
    ]);
    const byCrate =
      st.crateModulePlaces.get(s.id) ?? new Map<string, Place[]>();
    st.crateModulePlaces.set(s.id, byCrate);
    for (const dest of destinations) addToGroup(byCrate, dest.crate.root, dest);
    for (const dest of destinations) walk(st, dest, next);
  }
}
