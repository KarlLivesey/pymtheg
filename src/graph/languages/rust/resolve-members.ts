// SPDX-License-Identifier: MIT
/** Trait and impl members, and those an unknown trait may add. */
import type { GraphSymbol } from "../../types.js";
import { splitArguments } from "./resolve-arguments.js";
import {
  compact,
  data,
  lastSegment,
  str,
  unique,
  withoutLifetimes,
} from "./resolve-common.js";
import { find } from "./resolve-find.js";
import { ownerPlace } from "./resolve-layout.js";
import { expandType, reachable } from "./resolve-lookup-path.js";
import type { RustResolver } from "./resolve-state.js";

export const scopedMembers = (st: RustResolver, s: GraphSymbol) =>
  st.membersByOwner.get(s.id) ?? [];

export function indexMembers(st: RustResolver) {
  for (const owner of st.symbols.filter((s) =>
    ["impl", "trait"].includes(s.kind),
  ))
    for (const m of scopedMembers(st, owner)) {
      st.memberOwners.set(m.id, owner);
      if (owner.kind === "trait" || data(owner).trait)
        st.extensionNames.add(m.name);
      if (owner.kind === "trait" && !data(m).defaultBody) continue;
      if (owner.kind === "trait")
        st.defaultMembers.set(
          m.name,
          unique([...(st.defaultMembers.get(m.name) ?? []), m]),
        );
      st.allMembers.set(
        m.name,
        unique([...(st.allMembers.get(m.name) ?? []), m]),
      );
    }

  // An unplaced inherent impl of a type declared beside it, in the same
  // file and scope, names that type wherever the file is compiled: an
  // import of the same name would clash with it (E0255), so the impl adds
  // methods to that type only, never to another checkout type.
  const declared = new Set(
    st.symbols
      .filter((s) => ["struct", "enum", "union"].includes(s.kind))
      .map((s) => `${s.file}|${str(data(s).scope)}|${s.name}`),
  );
  for (const impl of st.symbols.filter((s) => s.kind === "impl"))
    if (!ownerPlace(st, impl.file, str(data(impl).scope)).length) {
      const head = withoutLifetimes(str(data(impl).implType))
        .replace(/<[\s\S]*$/, "")
        .trim();
      if (
        !data(impl).trait &&
        declared.has(`${impl.file}|${str(data(impl).scope)}|${head}`)
      )
        continue;
      retainUnknown(st, "*", scopedMembers(st, impl), !data(impl).trait);
      if (data(impl).trait) st.unknownTraitRoots.add("*");
    }

  for (const impl of st.symbols.filter((s) => s.kind === "impl"))
    for (const loc of ownerPlace(st, impl.file, str(data(impl).scope))) {
      const implType = str(data(impl).implType),
        generics = (data(impl).generics ?? []) as string[];
      const trait = data(impl).trait
        ? find(st, str(data(impl).trait), loc, str(data(impl).scope), "type")
        : { symbols: [], complete: true };
      if (data(impl).trait && (!trait.complete || !trait.symbols.length))
        st.unknownTraitRoots.add(loc.crate.root);
      const overrides = scopedMembers(st, impl),
        defaults = trait.symbols
          .filter((t) => t.kind === "trait")
          .flatMap((s) => scopedMembers(st, s))
          .filter(
            (m) =>
              data(m).defaultBody &&
              !overrides.some(
                (o) =>
                  o.name === m.name &&
                  !((data(o).conditions ?? []) as string[]).length,
              ),
          );
      const methods = unique([...overrides, ...defaults]);
      const ex = expandType(
        st,
        implType,
        loc,
        str(data(impl).scope),
        new Set(),
        new Set(generics),
      );
      const targetName = ex.text.replace(/^&\s*(?:'\w+\s*)?(?:mut\s+)?/, "");
      const targets = find(st, targetName, ex.loc, ex.scope, "type");
      const uncertain =
        ex.unknown ||
        !targets.complete ||
        !targets.symbols.length ||
        (!!data(impl).trait && (!trait.complete || !trait.symbols.length));
      if (uncertain || ex.externalShape)
        retainUnknown(st, loc.crate.root, methods, !data(impl).trait);
      // C-10: impls of traits declared outside the checkout, by self type.
      if (
        data(impl).trait &&
        (!trait.complete || !trait.symbols.some((t) => t.kind === "trait"))
      ) {
        const traitName = lastSegment(str(data(impl).trait));
        const owners = targets.symbols.filter((t) =>
          ["struct", "enum"].includes(t.kind),
        );
        if (ex.unknown || !targets.complete || !owners.length)
          st.unknownForeignTraits.add(traitName);
        for (const t of owners)
          st.foreignTraits.set(
            t.id,
            new Set([...(st.foreignTraits.get(t.id) ?? []), traitName]),
          );
      }
      for (const t of targets.symbols.filter((t) =>
        ["struct", "enum", "type"].includes(t.kind),
      ))
        for (const m of methods) {
          const k = `${t.id}|${m.name}`;
          const list = st.methodIndex.get(k) ?? [];
          const ps = generics.filter((g) => !g.startsWith("'")),
            raw = withoutLifetimes(ex.text),
            args = raw.includes("<")
              ? splitArguments(st, raw.slice(raw.indexOf("<")))
              : null;
          const conditions = [
            ...new Set([
              ...(loc.conditions ?? []),
              ...((data(impl).conditions ?? []) as string[]),
              ...((data(m).conditions ?? []) as string[]),
            ]),
          ];
          list.push({
            symbol: m,
            conditions,
            inherent: !data(impl).trait,
            implType: ex.text,
            generics,
            uncertain: uncertain || !!loc.uncertain,
            universal:
              !!args &&
              args.length === ps.length &&
              new Set(args.map(compact)).size === ps.length &&
              args.every((a, i) => compact(a) === ps[i]),
            bounded: data(impl).bounded === true,
            implKey: `${impl.file}|${impl.key}`,
            ownerRoot: loc.crate.root,
            declarationPlace: loc,
            argumentPlace: ex.loc,
            argumentScope: ex.scope,
            argumentSyntax:
              ex.text === implType ? str(data(impl).argumentSyntax) : "",
          });
          st.methodIndex.set(k, list);
        }
    }
}

export function would(
  st: RustResolver,
  root: string,
  name: string,
  instance = false,
  defaultsOnly = false,
): GraphSymbol[] {
  // Unverified means name-based project hints, not a simulated dispatch set.
  // Include all valid bodies: autoderef and unknown impl ownership cannot
  // justify dropping a would-be project target.
  return (
    (defaultsOnly ? st.defaultMembers : st.allMembers).get(name) ?? []
  ).filter((m) => !instance || data(m).receiverKind !== "none");
}

export function unknownTraits(st: RustResolver, root: string): boolean {
  return (
    st.unknownTraitRoots.has("*") ||
    (!st.dependencyGraphKnown && st.unknownTraitRoots.size > 0) ||
    [...reachable(st, root)].some((r) => st.unknownTraitRoots.has(r))
  );
}

export function retainUnknown(
  st: RustResolver,
  root: string,
  ms: GraphSymbol[],
  inherent: boolean,
): void {
  st.unknownImpls.set(
    root,
    unique([...(st.unknownImpls.get(root) ?? []), ...ms]),
  );
  if (inherent)
    for (const m of ms)
      st.unknownInherent.set(
        m.id,
        new Set([...(st.unknownInherent.get(m.id) ?? []), root]),
      );
}

export function unknownMethods(
  st: RustResolver,
  root: string,
  name: string,
): GraphSymbol[] {
  const key = st.dependencyGraphKnown ? root : "*";
  let index = st.unknownCache.get(key);
  if (!index) {
    index = new Map();
    for (const r of st.dependencyGraphKnown
      ? new Set(["*", ...reachable(st, root)])
      : st.unknownImpls.keys())
      for (const m of st.unknownImpls.get(r) ?? [])
        index.set(m.name, unique([...(index.get(m.name) ?? []), m]));
    st.unknownCache.set(key, index);
  }
  return index.get(name) ?? [];
}
