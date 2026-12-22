// SPDX-License-Identifier: MIT
// Design B: the selection label a toolchain answer records. It reads the
// checkout facts gathered by index-selection-facts.ts and gates nothing.
import type { AnalyzedFile, Json } from "../../types.js";
import {
  inScopeChain,
  lastSegment,
  unmet,
  type SelectedImport,
  type SelectionFacts,
} from "./index-selection-facts.js";

const STANDARD = new Set(["std", "core", "alloc"]);
export type Entry =
  | { k: "item"; id: string; written?: string }
  | { k: "generated" }
  | { k: "field"; owner: string; name: string }
  | { k: "local"; defined: boolean }
  | { k: "library"; crate: string };

/** The function traces the toolchain route recorded, by enclosing function. */
export type FunctionTraces =
  | Record<string, { entries: Json[]; at: number[] }>
  | undefined;

/** A checkout item is selected for this site (design B, rule a). */
const selectedItem = (
  selection: SelectionFacts,
  id: string,
  site: readonly string[],
) => {
  const fact = selection.symbolFact.get(id);
  if (!fact) return true;
  if (fact.opaque && selection.opaqueSelects) return true;
  return unmet(
    [...fact.conditions, ...(selection.moduleChain.get(id) ?? [])],
    site,
  );
};

/** Whether a written type names a selected item or `use` binding. */
const typeNamesSelected = (
  selection: SelectionFacts,
  text: string,
  site: readonly string[],
) =>
  (text.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []).some(
    (name) =>
      (selection.symbolsByName.get(name) ?? []).some((id) =>
        selectedItem(selection, id, site),
      ) ||
      (selection.selectedImportNames.get(name) ?? []).some((cs) =>
        unmet(cs, site),
      ),
  );

/**
 * An item on the trace reached through a selected `use`: one that
 * source-only resolved to that item and that binds the name written at
 * the site (`crate::Engine` through `#[cfg(…)] pub use a::RawA as
 * Engine;`). An unrelated selected import of the same name is not one.
 */
// The module identity that declares an item (`ga::gf8` -> `ga`, `ga::impl
// E8::mk8` -> `ga`), and the module symbols by identity.
// A file's module path by its place under `src/` (`src/a/b.rs`,
// `src/a/b/mod.rs` -> `a::b`; `lib.rs` and `main.rs` are the root).
// Symbol identities are relative to their file.
const fileModule = (file: string) => {
  const at = file.lastIndexOf("src/");
  const parts = (at >= 0 ? file.slice(at + 4) : file)
    .replace(/\.rs$/, "")
    .split("/");
  if (["mod", "lib", "main"].includes(parts.at(-1)!)) parts.pop();
  return parts.join("::");
};
const moduleOfIdentity = (identity: string) => {
  const at = identity.indexOf("impl ");
  const head = at >= 0 ? identity.slice(0, at).replace(/::$/, "") : identity;
  return at >= 0 ? head : head.split("::").slice(0, -1).join("::");
};
/**
 * Whether a selected `use` can be on the site's way: a re-export (reached
 * by path from anywhere), or an import in the site's own file and scope
 * chain. A private import elsewhere (`#[cfg(test)] mod tests { use
 * crate::Engine; }`) binds the name only where it is (Opus review of
 * 3d7fe37e).
 */
const reaches = (x: SelectedImport, file: string, scope: string) =>
  x.reexport || (x.file === file && inScopeChain(x.scope, scope));
export const importSelects = (
  selection: SelectionFacts,
  entries: readonly Entry[],
  file: string,
  scope: string,
  /** Whether a `use` with these conditions, in that file, is selected. */
  selects: (conditions: readonly string[], file: string) => boolean,
) =>
  entries.some((entry) => {
    if (entry.k !== "item" || entry.written === undefined) return false;
    if (
      (selection.selectedImportsByTarget.get(entry.id) ?? []).some(
        (x) =>
          x.name === entry.written &&
          selects(x.conditions, x.file) &&
          reaches(x, file, scope),
      )
    )
      return true;
    // A selected glob re-export of the module that declares the item.
    const fact = selection.symbolFact.get(entry.id);
    if (!fact || entry.written !== fact.name) return false;
    const inline = moduleOfIdentity(fact.identity);
    const module = [fileModule(fact.file), inline].filter(Boolean).join("::");
    return (selection.selectedGlobsByModule.get(module) ?? []).some(
      (x) => selects(x.conditions, x.file) && reaches(x, file, scope),
    );
  });

/**
 * The site lies inside an item under an attribute macro, and no recorded
 * expansion shows that each such macro kept the written name.
 */
export const insideOpaque = (
  selection: SelectionFacts,
  file: string,
  range: { start: number; end: number },
  trace: Json | undefined,
) => {
  const kept = (trace as { keptBy?: string[] } | undefined)?.keptBy ?? [];
  return (selection.opaqueItems.get(file) ?? []).some(
    (item) =>
      item.start <= range.start &&
      range.end <= item.end &&
      !(
        item.attributes.length &&
        item.attributes.every((name) => kept.includes(name))
      ),
  );
};

/** Design B: why a trace leaves the answer undecided, or null. */
const traceVerdict = (
  selection: SelectionFacts,
  entries: readonly Entry[],
  site: readonly string[],
  receiver: boolean,
): string | null => {
  const selected = receiver ? "selected-receiver" : "selected-binding";
  let dependency = false;
  for (const entry of entries) {
    if (entry.k === "item") {
      if (selectedItem(selection, entry.id, site)) return selected;
    } else if (entry.k === "generated") return selected;
    else if (entry.k === "field") {
      // A named field: selected with the type that declares it, when the
      // field itself is under a cfg the site does not imply, or when its
      // declared type names a selected item or a name a selected `use`
      // binds (a field whose type is a cfg-chosen alias).
      const owner = selection.symbolFact.get(entry.owner);
      if (
        selectedItem(selection, entry.owner, site) ||
        (owner?.gatedFields ?? []).includes(entry.name) ||
        typeNamesSelected(
          selection,
          owner?.fieldTypes.get(entry.name) ?? "",
          site,
        )
      )
        return selected;
    } else if (entry.k === "local") {
      if (!entry.defined) return "trace-incomplete";
    } else if (!STANDARD.has(entry.crate)) dependency = true;
  }
  return dependency ? "dependency-on-trace" : null;
};

/** The imported name is bound more than once where it comes from. */
export const importNamespaces = (
  selection: SelectionFacts,
  target: string,
  name: string,
): boolean => {
  const place = selection.placeOf.get(target);
  const scopes = new Set(selection.reexportedFrom.get(target) ?? []);
  if (place !== undefined) {
    const [file, identity] = place.split("\u0000") as [string, string];
    scopes.add(`${file}\u0000${identity.split("::").slice(0, -1).join("::")}`);
  }
  for (const scope of scopes)
    if ((selection.bindings.get(`${scope}\u0000${name}`) ?? 0) > 1) return true;
  return false;
};

/**
 * Whether conditions the site does not have decide a path answer, whatever
 * other crates are on its way.
 */
export const otherwiseSelected = (
  selection: SelectionFacts,
  file: string,
  l: AnalyzedFile["result"]["links"][number],
  rest: Record<string, Json>,
  site: readonly string[],
  entries: readonly Entry[],
  target: string | undefined,
  candidates: readonly string[],
): boolean =>
  pathSelection(
    selection,
    file,
    l,
    rest,
    site,
    entries.filter((entry) => entry.k !== "library"),
    target,
    candidates,
  ) !== null;

/** A path: each segment's binding, the `use` hops a segment may pass through, and any selected source-only candidate. */
function pathSelection(
  selection: SelectionFacts,
  file: string,
  l: AnalyzedFile["result"]["links"][number],
  rest: Record<string, Json>,
  site: readonly string[],
  entries: readonly Entry[],
  target: string | undefined,
  candidates: readonly string[],
): string | null {
  const verdict = traceVerdict(
    selection,
    [...entries, ...(target ? [{ k: "item" as const, id: target }] : [])],
    site,
    false,
  );
  if (verdict) return verdict;
  const segments = (
    typeof rest.pathSyntax === "string" ? rest.pathSyntax : l.targetName
  )
    .replace(/<[^<>]*>/g, "")
    .split("::")
    .map((x) => x.trim())
    .filter(Boolean);
  const scope = typeof rest.scope === "string" ? rest.scope : "";
  const keyword = new Set(["crate", "self", "super", "Self", "$crate"]);
  const first = segments[0];
  if (first !== undefined && !keyword.has(first)) {
    for (const use of selection.importsByFile.get(file) ?? [])
      if (
        inScopeChain(use.scope, scope) &&
        (use.glob || use.name === first) &&
        unmet(use.conditions, site)
      )
        return "selected-binding";
  }
  if (importSelects(selection, entries, file, scope, (cs) => unmet(cs, site)))
    return "selected-binding";
  if (candidates.some((c) => c !== target && selectedItem(selection, c, site)))
    return "selected-binding";
  return null;
}

/** A receiver: the enclosing function's trace up to the site, and what method lookup could meet. */
function receiverSelection(
  selection: SelectionFacts,
  functionTraces: FunctionTraces,
  file: string,
  l: AnalyzedFile["result"]["links"][number],
  rest: Record<string, Json>,
  site: readonly string[],
  trace: { enclosing?: string; functionKey?: string; upTo?: number },
): string | null {
  const fn = trace.enclosing
    ? functionTraces?.[trace.functionKey ?? trace.enclosing]
    : undefined;
  if (!fn || trace.upTo === undefined) return "trace-incomplete";
  const entries = fn.entries.slice(0, trace.upTo) as Entry[];
  const verdict = traceVerdict(selection, entries, site, true);
  if (verdict) return verdict;
  if (selection.gatedFunctions.has(trace.enclosing!))
    return "selected-receiver";
  const name = lastSegment(l.targetName.split(".").at(-1) ?? "");
  if ((selection.members.get(name) ?? []).some((cs) => unmet(cs, site)))
    return "selected-receiver";
  const scope = typeof rest.scope === "string" ? rest.scope : "";
  for (const use of selection.importsByFile.get(file) ?? [])
    if (
      inScopeChain(use.scope, scope) &&
      unmet(use.conditions, site) &&
      // One that may bring a trait.
      !use.notTrait
    )
      return "selected-receiver";
  // An item on the trace reached through a selected `use`, wherever it
  // is (`crate::Engine::new().run()`; manager's review of 90c66e77,
  // item 5; Sol review of 3d7fe37e, item 7).
  if (importSelects(selection, entries, file, scope, (cs) => unmet(cs, site)))
    return "selected-receiver";
  for (const entry of entries) {
    if (entry.k !== "item") continue;
    const fact = selection.symbolFact.get(entry.id);
    if (!fact) continue;
    if (
      (selection.derefImpls.get(fact.name) ?? []).some((cs) => unmet(cs, site))
    )
      return "selected-receiver";
  }
  return null;
}

/**
 * The selection label (design B, kept as a label): why the route saw a
 * build-condition selection on this site's trace, or null when the checks
 * below found none. Not a claim of configuration-independence: an answer
 * is definite for the configuration it records (D17, clarified).
 */
export const designB = (
  selection: SelectionFacts,
  functionTraces: FunctionTraces,
  file: string,
  l: AnalyzedFile["result"]["links"][number],
  rest: Record<string, Json>,
  tcTrace: Json | undefined,
  target: string | undefined,
  candidates: readonly string[],
): string | null => {
  const site = ((rest.conditions ?? []) as Json[]).map(String);
  const trace = (tcTrace ?? {}) as {
    receiver?: boolean;
    enclosing?: string;
    entries?: Entry[];
    upTo?: number;
  };
  return trace.receiver
    ? receiverSelection(selection, functionTraces, file, l, rest, site, trace)
    : pathSelection(
        selection,
        file,
        l,
        rest,
        site,
        trace.entries ?? [],
        target,
        candidates,
      );
};
