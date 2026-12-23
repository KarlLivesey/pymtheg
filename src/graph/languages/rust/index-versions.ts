// SPDX-License-Identifier: MIT
/**
 * Names the checkout has more than one version of, and whether a build of a
 * place takes another one than rust-analyzer indexed. The type of a value
 * decides which method a call reaches, and that type can come from an alias,
 * an import, a function's result or a field written elsewhere: an answer
 * whose way passes a name with another version is no answer for that build.
 */
import {
  inScopeChain,
  lastSegment,
  type SelectionFacts,
  type SymbolFact,
  type Version,
} from "./index-selection-facts.js";
import { globSelects, type Entry } from "./index-selection.js";

/** What one place asks of the builds it is in (index-builds.ts). */
export interface PlaceBuilds {
  /** Conditions that some build answers otherwise than the indexed one. */
  decides: (conditions: readonly string[], file: string) => boolean;
  /** Conditions off in the index that some build has on, or may have. */
  elsewhere: (conditions: readonly string[], file: string) => boolean;
  /** Whether a path can start with this name and stay in the project. */
  local: (crate: string) => boolean;
}

export interface Site {
  file: string;
  scope: string;
}

/** The names of a written type, each with how the path it is in starts. */
const names = (text: string) => {
  let start: string | undefined;
  return [...text.matchAll(/(::\s*)?([A-Za-z_]\w*)/g)].map(
    ([, after, name], i, all) => {
      // `<T as Trait>::Name` and `::name` start with no name of their own.
      const before = all[i - 1];
      const joined =
        !!before && before.index + before[0].length === all[i]!.index;
      if (!after) start = name;
      else if (!joined) start = undefined;
      return { name: name!, ...(after ? { path: { start } } : {}) };
    },
  );
};
const RESULT = new Set(["function", "method", "const", "static"]);
/** How many types inside types are followed. */
const DEPTH = 4;

/** Whether some build has this version, where the indexed one has another. */
const picked = (
  selection: SelectionFacts,
  place: PlaceBuilds,
  name: string,
  version: Version,
): boolean =>
  place.elsewhere(version.conditions, version.file) &&
  // The same `use` once for each build is one version.
  !(
    version.path !== undefined &&
    (selection.importsByFile.get(version.file) ?? []).some(
      (use) =>
        use.name === name &&
        use.scope === version.scope &&
        use.path === version.path &&
        !place.elsewhere(use.conditions, version.file),
    )
  );

/** Another version of an item, or of what a `use` binds, under this name. */
function another(
  selection: SelectionFacts,
  place: PlaceBuilds,
  site: Site,
  name: string,
  fact: SymbolFact | undefined,
  /** Only the value it gives matters, not which item it is. */
  value: boolean,
): boolean {
  const passed =
    fact &&
    place.decides(
      [...fact.conditions, ...(selection.moduleChain.get(fact.id) ?? [])],
      fact.file,
    );
  return (selection.versions.get(name) ?? []).some((version) => {
    if (version.id !== undefined && version.id === fact?.id) return false;
    if (version.owner !== fact?.owner) return false;
    if (
      !passed &&
      !(
        (version.file === site.file &&
          inScopeChain(version.scope, site.scope)) ||
        version.reexport ||
        (version.file === fact?.file && version.scope === fact.scope)
      )
    )
      return false;
    // Two functions or constants of one written type give the same value.
    if (
      value &&
      fact &&
      RESULT.has(fact.kind) &&
      version.type !== undefined &&
      version.type === fact.type
    )
      return false;
    return picked(selection, place, name, version);
  });
}

/**
 * The items a type's name can mean in a file, and whether a version in
 * another file can be meant: an item of the file, else what the file
 * imports by that name, else a standard name or something a glob brings.
 */
function meant(
  selection: SelectionFacts,
  place: PlaceBuilds,
  name: string,
  { file, scope }: Site,
  /** The name follows `::` in a path that starts so. */
  path: { start: string | undefined } | undefined,
) {
  const visible = (at: string) => inScopeChain(at, scope);
  const all = (selection.symbolsByName.get(name) ?? []).map(
    (id) => selection.symbolFact.get(id)!,
  );
  const own = all.filter((fact) => fact.file === file && visible(fact.scope));
  const imports = (selection.importsByFile.get(file) ?? []).filter((use) =>
    visible(use.scope),
  );
  if (path) {
    // Read through its path only as far as whether that can stay in the
    // project: then every item of the name can be meant.
    const { start } = path;
    const outside =
      start !== undefined &&
      !place.local(start) &&
      !selection.symbolsByName.has(start) &&
      !imports.some((use) => use.glob || use.name === start);
    return { items: outside ? [] : all, known: outside };
  }
  const named = imports.filter((use) => !use.glob && use.name === name);
  if (
    own.length ||
    (named.length &&
      named.every(
        (use) => use.targets.length || !place.local(use.path.split("::")[0]!),
      ))
  )
    return {
      items: [
        ...own,
        ...named
          .flatMap((use) => use.targets)
          .flatMap((id) => selection.symbolFact.get(id) ?? []),
      ],
      known: true,
    };
  return named.length || imports.some((use) => use.glob)
    ? { items: all, known: false }
    : { items: [], known: true };
}

/** Whether a written type names something with another version. */
function typeDiffers(
  selection: SelectionFacts,
  place: PlaceBuilds,
  text: string,
  at: Site,
  seen: Set<string>,
  depth = DEPTH,
): boolean {
  return names(text).some(({ name, path }) => {
    seen.add(name);
    const { items, known } = meant(selection, place, name, at, path);
    const beside = (version: Version) =>
      version.reexport ||
      (version.file === at.file && inScopeChain(version.scope, at.scope)) ||
      items.some(
        (fact) => fact.file === version.file && fact.scope === version.scope,
      );
    return (
      (selection.versions.get(name) ?? []).some(
        (version) =>
          !RESULT.has(version.kind) &&
          version.kind !== "macro" &&
          (!known || beside(version)) &&
          picked(selection, place, name, version),
      ) ||
      items.some(
        (fact) =>
          depth > 0 &&
          !RESULT.has(fact.kind) &&
          [
            ...(fact.kind === "type" && fact.type ? [fact.type] : []),
            ...fact.carries,
          ].some(
            (inner) =>
              inner !== text &&
              typeDiffers(selection, place, inner, fact, seen, depth - 1),
          ),
      )
    );
  });
}

/** Whether an entry of a trace gives another value in some build. */
function entryDiffers(
  selection: SelectionFacts,
  place: PlaceBuilds,
  site: Site,
  entry: Entry,
  seen: Set<string>,
): boolean {
  const type = (text: string, at: Site) =>
    typeDiffers(selection, place, text, at, seen);
  if (entry.k === "root")
    return another(selection, place, site, entry.written, undefined, true);
  if (entry.k === "field") {
    const owner = selection.symbolFact.get(entry.owner);
    if (!owner) return false;
    seen.add(owner.name);
    return (
      // Written twice: one for each build.
      owner.gatedFields.filter((name) => name === entry.name).length > 1 ||
      type(owner.fieldTypes.get(entry.name) ?? "", owner)
    );
  }
  if (entry.k !== "item") return false;
  const fact = selection.symbolFact.get(entry.id);
  if (!fact) return false;
  seen.add(fact.name);
  return (
    [...new Set([entry.written ?? fact.name, fact.name])].some((name) =>
      another(selection, place, site, name, fact, true),
    ) ||
    globSelects(selection, entry, site.file, site.scope, place.decides) ||
    type(fact.type ?? "", fact) ||
    fact.carries.some((text) => type(text, fact))
  );
}

/** Whether a path passes a name with another version in some build. */
export const pathDiffers = (
  selection: SelectionFacts,
  place: PlaceBuilds,
  site: Site,
  entries: readonly Entry[],
  written: string,
): boolean =>
  // A module on the way is no item where it is a file.
  written
    .split("::")
    .slice(0, -1)
    .some((name) =>
      another(selection, place, site, name.trim(), undefined, false),
    ) ||
  entries.some((entry) => {
    if (entry.k !== "item") return false;
    const fact = selection.symbolFact.get(entry.id);
    return (
      !!fact &&
      ([...new Set([entry.written ?? fact.name, fact.name])].some((name) =>
        another(selection, place, site, name, fact, false),
      ) ||
        (fact.kind === "type" &&
          typeDiffers(
            selection,
            place,
            fact.type ?? "",
            fact,
            new Set<string>(),
          )))
    );
  });

/** Where a function's trace first differs, and the types it names. */
export interface FunctionVersions {
  first: number;
  types: ReadonlySet<string>;
}

export function functionVersions(
  selection: SelectionFacts,
  place: PlaceBuilds,
  site: Site,
  enclosing: string,
  entries: readonly Entry[],
): FunctionVersions {
  const types = new Set<string>();
  let first = Infinity;
  const own = selection.symbolFact.get(enclosing);
  // `self` is a value of the impl's type.
  if (own?.owner) types.add(own.owner);
  if (
    (selection.gatedStatements.get(enclosing) ?? []).some((conditions) =>
      place.elsewhere(conditions, site.file),
    )
  )
    first = 0;
  entries.forEach((entry, at) => {
    if (entryDiffers(selection, place, site, entry, types))
      first = Math.min(first, at);
  });
  for (const name of types)
    if (
      (selection.versions.get(`impl Deref for ${name}`) ?? []).some((version) =>
        place.elsewhere(version.conditions, version.file),
      )
    )
      first = 0;
  return { first, types };
}

/** Whether a type of the trace has another method of the called name. */
export const methodDiffers = (
  selection: SelectionFacts,
  place: PlaceBuilds,
  { types }: FunctionVersions,
  called: string,
): boolean =>
  (selection.versions.get(lastSegment(called.split(".").at(-1) ?? "")) ?? [])
    .filter(({ owner }) => owner !== undefined && types.has(owner))
    .some((version) => place.elsewhere(version.conditions, version.file));
