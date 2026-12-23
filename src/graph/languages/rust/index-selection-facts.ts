// SPDX-License-Identifier: MIT
// Design B: the checkout facts the selection label reads, gathered once per
// toolchain decision from the analyzed files (see index-selection.ts).
import type {
  AnalyzedFile,
  GraphLink,
  GraphSymbol,
  Json,
  LinkResolution,
} from "../../types.js";
import { implies } from "./cfg.js";
import { macroCallOf } from "./toolchain-macro-items.js";

export type SymbolFact = {
  id: string;
  /** The type a member is written in an impl of. */
  owner?: string;
  scope: string;
  /** The type written of what it gives: a result, a value, an alias. */
  type?: string;
  /** Types that come with it unnamed: payloads, associated ones, callbacks'. */
  carries: string[];
  file: string;
  kind: string;
  name: string;
  identity: string;
  start: number;
  end: number;
  conditions: string[];
  /** Those written in the macro call that declares it, or in that macro. */
  macroConditions: string[];
  /** Not all of those are known, and another version may be written. */
  macroUnread: boolean;
  opaque: boolean;
  /** The attribute macros over the item, as written. */
  opaqueAttributes: string[];
  gatedFields: string[];
  /** Named fields (not cfg-gated): name and declared type text. */
  fieldTypes: Map<string, string>;
};

export type FileImport = {
  scope: string;
  name: string;
  glob: boolean;
  conditions: string[];
  /** Source-only resolved it to an item that is not a trait. */
  notTrait: boolean;
  /** The items source-only knows it may be. */
  targets: string[];
  /** The path as written. */
  path: string;
};

// Sol review of 3d7fe37e, item 7: selected `use` items by the item
// source-only resolved them to, with the name each binds.
export type SelectedImport = {
  name: string;
  conditions: string[];
  file: string;
  scope: string;
  /** A re-export (not private): it can be reached by path from elsewhere. */
  reexport: boolean;
};

/** An item or a named `use` under conditions, by the name it has. */
export interface Version {
  /** Absent for a `use`. */
  id?: string;
  kind: string;
  file: string;
  scope: string;
  conditions: string[];
  owner?: string;
  type?: string;
  /** Of a `use`: the path it names, and whether it can be reached from elsewhere. */
  path?: string;
  reexport?: boolean;
}

export interface SelectionFacts {
  /** What is under conditions, by name; a Deref impl by `impl Deref for T`. */
  versions: Map<string, Version[]>;
  /**
   * An item under an attribute macro counts as selected: its macro may read
   * conditions. Not so for which declaration a name means: whatever the
   * macro makes of one stands for that one.
   */
  opaqueSelects: boolean;
  /** Each symbol's module-chain conditions (`test` included). */
  moduleChain: ReadonlyMap<string, string[]>;
  identityOf: Map<string, string>;
  placeOf: Map<string, string>;
  symbolFact: Map<string, SymbolFact>;
  /** Members (impl and trait items), by name, with their conditions. */
  members: Map<string, string[][]>;
  /** Deref, DerefMut, Index and IndexMut impls, by the type they are for. */
  derefImpls: Map<string, string[][]>;
  /**
   * Imports, per file: their scope, the name they bind, glob or not, and
   * their conditions (a selected import is one the site does not imply).
   */
  importsByFile: Map<string, FileImport[]>;
  selectedImportNames: Map<string, string[][]>;
  selectedImportsByTarget: Map<string, SelectedImport[]>;
  /**
   * Opus review of 3d7fe37e: selected glob re-exports by the module they
   * import (`#[cfg(feature = "fast")] pub use ga::*;`).
   */
  selectedGlobsByModule: Map<string, SelectedImport[]>;
  /** Functions with a cfg-gated statement or item inside, with its conditions. */
  gatedStatements: Map<string, string[][]>;
  /** The checkout symbols by name, for names written in a type. */
  symbolsByName: Map<string, string[]>;
  /** Items under an attribute macro source-only cannot see through, by file. */
  opaqueItems: Map<
    string,
    { start: number; end: number; attributes: string[] }[]
  >;
  /** Bindings per scope and name (see `importNamespaces`). */
  bindings: Map<string, number>;
  /** Per answer, the scopes whose `use` re-exports it. */
  reexportedFrom: Map<string, Set<string>>;
}

export const lastSegment = (name: string) =>
  name.split("::").at(-1)!.replace(/<.*$/, "");
/** Conditions the site's own do not imply (`?` markers never are). */
export const unmet = (conditions: readonly string[], site: readonly string[]) =>
  conditions.some((c) => !implies(site, c));
export const inScopeChain = (scope: string, site: string) =>
  scope === "" || site === scope || site.startsWith(`${scope}::`);
/**
 * A file's module path by its place under `src/` (`src/a/b.rs`,
 * `src/a/b/mod.rs` -> `a::b`; `lib.rs` and `main.rs` are the root).
 */
export const fileModule = (file: string) => {
  const at = file.lastIndexOf("src/");
  const parts = (at >= 0 ? file.slice(at + 4) : file)
    .replace(/\.rs$/, "")
    .split("/");
  if (["mod", "lib", "main"].includes(parts.at(-1)!)) parts.pop();
  return parts.join("::");
};
/** The module path a glob names, from its file, scope and written path. */
const globModule = (file: string, scope: string, written: string) => {
  const path = (module: string) => (module ? module.split("::") : []);
  let at = [...path(fileModule(file)), ...path(scope)];
  for (const segment of written.replace(/::\*$/, "").split("::")) {
    if (segment === "crate") at = [];
    else if (segment === "super") at = at.slice(0, -1);
    else if (segment !== "self" && segment) at = [...at, segment];
  }
  return at.join("::");
};

type Updated = readonly { path: string }[];
type Facts = readonly { symbols: GraphSymbol[]; links: GraphLink[] }[];
type ByPath = Map<string, { result: AnalyzedFile["result"] }>;

function symbolFacts(
  selection: SelectionFacts,
  updated: Updated,
  facts: Facts,
  byPath: ByPath,
) {
  const { identityOf, placeOf, symbolFact } = selection;
  updated.forEach((f, i) => {
    byPath.get(f.path)?.result.symbols.forEach((symbol, j) => {
      const id = facts[i]!.symbols[j]!.id;
      const data = (symbol.data ?? {}) as Record<string, Json>;
      identityOf.set(id, `${symbol.kind}\u0000${symbol.identity}`);
      placeOf.set(id, `${f.path}\u0000${symbol.identity}`);
      const type = [data.returnType, data.valueType, data.aliasType].find(
        (text): text is string => typeof text === "string" && text !== "",
      );
      // `#[cfg_attr(…, path = "…")] mod m;` is one item with several files.
      const files = (
        (data.pathAlternatives ?? []) as { conditions: string[] }[]
      ).map(({ conditions }) => `all(${conditions.join(",")})`);
      if (files.length)
        selection.versions.set(symbol.name, [
          ...(selection.versions.get(symbol.name) ?? []),
          ...[...files, `not(any(${files.join(",")}))`].map((condition) => ({
            kind: symbol.kind,
            file: f.path,
            scope: typeof data.scope === "string" ? data.scope : "",
            conditions: [condition],
          })),
        ]);
      const owner = implType(symbol.identity);
      symbolFact.set(id, {
        id,
        scope: typeof data.scope === "string" ? data.scope : "",
        ...(owner === undefined ? {} : { owner }),
        ...(type === undefined ? {} : { type }),
        carries: typeof data.callbacks === "string" ? [data.callbacks] : [],
        file: f.path,
        kind: symbol.kind,
        name: symbol.name,
        identity: symbol.identity,
        start: symbol.range.start,
        end: symbol.range.end,
        conditions: [
          ...((data.conditions ?? []) as string[]).map(String),
          // What the macro puts over an item is not known.
          ...(macroCallOf(symbol) ? ["?macro-call"] : []),
        ],
        macroConditions: ((data.macroConditions ?? []) as string[]).map(String),
        macroUnread: !!data.macroUnread,
        opaque: !!data.underOpaqueAttribute,
        opaqueAttributes: ((data.opaqueAttributes ?? []) as string[]).map(
          String,
        ),
        gatedFields: ((data.gatedFields ?? []) as Json[]).map(String),
        fieldTypes: new Map(
          ((data.fields ?? []) as Json[]).flatMap((x) =>
            Array.isArray(x) &&
            typeof x[0] === "string" &&
            typeof x[1] === "string"
              ? [[x[0], x[1]] as [string, string]]
              : [],
          ),
        ),
      });
    });
  });
}

/** The name of the type an impl member's identity says it belongs to. */
const implType = (identity: string) =>
  /(?:^|::)impl\b(?:.*\bfor\s+)?\s*&?\s*(?:[\w]+::)*([A-Za-z_]\w*)[^:]*(?:<.*>)?::\w+$/.exec(
    identity,
  )?.[1];

/** Every name with a version under conditions. */
function versionFacts(selection: SelectionFacts) {
  const { versions, symbolFact, moduleChain } = selection;
  const add = (name: string, version: Version) => {
    const known = versions.get(name);
    if (known) known.push(version);
    else versions.set(name, [version]);
  };
  // A type brings what a pattern, an index, `*` or a loop takes out of it.
  const associated = new Map<string, string[]>();
  for (const { kind, owner, type } of symbolFact.values())
    if (kind === "type" && owner && type)
      associated.set(owner, [...(associated.get(owner) ?? []), type]);
  for (const fact of symbolFact.values()) {
    if (fact.owner) continue;
    fact.carries.push(...(associated.get(fact.name) ?? []));
    for (const [name, text] of fact.fieldTypes)
      if (fact.kind === "variant" || /^\d/.test(name)) fact.carries.push(text);
  }
  for (const [id, fact] of symbolFact) {
    const conditions = [...fact.conditions, ...(moduleChain.get(id) ?? [])];
    if (!conditions.some((each) => !each.startsWith("?"))) continue;
    const { kind, file, scope, owner, type } = fact;
    const version: Version = {
      ...{ id, kind, file, scope, conditions },
      ...(owner === undefined ? {} : { owner }),
      ...(type === undefined ? {} : { type }),
    };
    const deref =
      kind === "impl" &&
      /\bDeref(?:Mut)?\s+for\s+&?\s*(?:mut\s+)?([A-Za-z_]\w*)/.exec(
        fact.identity,
      );
    add(deref ? `impl Deref for ${deref[1]!}` : fact.name, version);
  }
}

function memberFacts(selection: SelectionFacts) {
  const { symbolFact, moduleChain, members, derefImpls } = selection;
  for (const [id, fact] of symbolFact) {
    const chain = [...fact.conditions, ...(moduleChain.get(id) ?? [])];
    const member =
      fact.identity.startsWith("impl ") ||
      (fact.identity.includes("::") &&
        ["function", "method", "const", "type"].includes(fact.kind));
    if (member) {
      const list = members.get(fact.name) ?? [];
      list.push(fact.opaque ? ["?opaque"] : chain);
      members.set(fact.name, list);
    }
    const deref =
      fact.kind === "impl" &&
      /^impl\b.*\b(Deref|DerefMut|Index|IndexMut)\b.*\bfor\s+&?\s*(?:mut\s+)?([A-Za-z_][\w]*)/.exec(
        fact.identity,
      );
    if (deref) {
      const list = derefImpls.get(deref[2]!) ?? [];
      list.push(fact.opaque ? ["?opaque"] : chain);
      derefImpls.set(deref[2]!, list);
    }
  }
}

function importFacts(
  selection: SelectionFacts,
  updated: Updated,
  facts: Facts,
  byPath: ByPath,
  resolutions: Map<string, LinkResolution>,
) {
  const {
    symbolFact,
    importsByFile,
    selectedImportNames,
    selectedImportsByTarget,
    selectedGlobsByModule,
  } = selection;
  updated.forEach((f, i) => {
    const list: FileImport[] = [];
    for (const [j, l] of (byPath.get(f.path)?.result.links ?? []).entries()) {
      if (l.kind !== "imports") continue;
      const resolution = resolutions.get(facts[i]!.links[j]!.id);
      const resolved = resolution?.targetId;
      const notTrait = !!resolved && symbolFact.get(resolved)?.kind !== "trait";
      const data = (l.data ?? {}) as Record<string, Json>;
      const glob = !!data.glob || l.targetName.endsWith("*");
      const name =
        (typeof data.alias === "string" && data.alias) ||
        lastSegment(l.targetName);
      const conditions = ((data.conditions ?? []) as Json[]).map(String);
      list.push({
        scope: typeof data.scope === "string" ? data.scope : "",
        name,
        glob,
        conditions,
        notTrait: !glob && notTrait,
        targets: [
          ...(resolved ? [resolved] : []),
          ...(resolution?.candidateIds ?? []),
        ],
        path: l.targetName.replace(/\s+/g, ""),
      });
      const selected: SelectedImport = {
        name,
        conditions,
        file: f.path,
        scope: typeof data.scope === "string" ? data.scope : "",
        reexport:
          typeof data.visibility === "string" && data.visibility !== "private",
      };
      if (conditions.length && !glob) {
        const known = selection.versions.get(name) ?? [];
        known.push({
          kind: "use",
          file: f.path,
          scope: selected.scope,
          conditions,
          path: l.targetName.replace(/\s+/g, ""),
          reexport: selected.reexport,
        });
        selection.versions.set(name, known);
        const named = selectedImportNames.get(name) ?? [];
        named.push(conditions);
        selectedImportNames.set(name, named);
      }
      if (conditions.length && glob) {
        const module = globModule(f.path, selected.scope, l.targetName);
        const list = selectedGlobsByModule.get(module) ?? [];
        list.push(selected);
        selectedGlobsByModule.set(module, list);
      } else if (conditions.length)
        for (const target of [
          ...(resolved ? [resolved] : []),
          ...(resolution?.candidateIds ?? []),
        ]) {
          const list = selectedImportsByTarget.get(target) ?? [];
          list.push(selected);
          selectedImportsByTarget.set(target, list);
        }
    }
    importsByFile.set(f.path, list);
  });
}

function gatedFunctionFacts(
  selection: SelectionFacts,
  updated: Updated,
  byPath: ByPath,
) {
  const { symbolFact, gatedStatements } = selection;
  const functionsByFile = new Map<
    string,
    [string, { start: number; end: number; conditions: string[] }][]
  >();
  for (const [id, fact] of symbolFact)
    if (fact.kind === "function" || fact.kind === "method") {
      const list = functionsByFile.get(fact.file) ?? [];
      list.push([id, fact]);
      functionsByFile.set(fact.file, list);
    }
  updated.forEach((f) => {
    const result = byPath.get(f.path)?.result;
    if (!result) return;
    const functions = functionsByFile.get(f.path) ?? [];
    // Only facts with conditions can be gated statements.
    const conditioned = [
      ...result.links.map((l) => ({
        range: l.range,
        conditions: (
          ((l.data ?? {}) as { conditions?: Json[] }).conditions ?? []
        ).map(String),
      })),
      ...result.symbols.map((x) => ({
        range: x.range,
        conditions: (
          ((x.data ?? {}) as { conditions?: Json[] }).conditions ?? []
        ).map(String),
      })),
    ].filter((x) => x.conditions.length);
    for (const [id, fn] of functions) {
      const inside = conditioned.filter(
        (x) =>
          x.range.start > fn.start &&
          x.range.end <= fn.end &&
          unmet(x.conditions, fn.conditions),
      );
      if (inside.length)
        gatedStatements.set(id, [
          ...new Map(
            inside.map(({ conditions }) => [conditions.join(), conditions]),
          ).values(),
        ]);
    }
  });
}

// Sixth review A: a name a module binds in more than one namespace
// (cortex-m-rt: `pub use macros::exception;` beside `pub use
// self::Exception as exception;`) is imported in all of them, while the
// toolchain names one. Bindings per scope and name: declared items (not
// impl members) and named `use` items; and, per answer, the scopes whose
// `use` re-exports it.
function bindingFacts(
  selection: SelectionFacts,
  updated: Updated,
  facts: Facts,
  byPath: ByPath,
  resolutions: Map<string, LinkResolution>,
) {
  const { bindings, reexportedFrom } = selection;
  const bind = (key: string) => bindings.set(key, (bindings.get(key) ?? 0) + 1);
  updated.forEach((f, i) => {
    const result = byPath.get(f.path)?.result;
    if (!result) return;
    for (const symbol of result.symbols) {
      if (symbol.identity.startsWith("impl ") || symbol.kind === "impl")
        continue;
      const segments = symbol.identity.split("::");
      bind(
        `${f.path}\u0000${segments.slice(0, -1).join("::")}\u0000${segments.at(-1)}`,
      );
    }
    result.links.forEach((l, j) => {
      if (l.kind !== "imports") return;
      const data = (l.data ?? {}) as Record<string, Json>;
      const name =
        (typeof data.alias === "string" && data.alias) ||
        lastSegment(l.targetName);
      if (name === "*" || name === "self" || data.glob) return;
      const scope = typeof data.scope === "string" ? data.scope : "";
      bind(`${f.path}\u0000${scope}\u0000${name}`);
      const r = resolutions.get(facts[i]!.links[j]!.id);
      for (const target of [
        ...(r?.targetId ? [r.targetId] : []),
        ...(r?.candidateIds ?? []),
      ]) {
        const places = reexportedFrom.get(target) ?? new Set<string>();
        places.add(`${f.path}\u0000${scope}`);
        reexportedFrom.set(target, places);
      }
    });
  });
}

/** Design B: the facts the rule reads, from the analyzed files. */
export function selectionFacts(
  updated: Updated,
  facts: Facts,
  byPath: ByPath,
  resolutions: Map<string, LinkResolution>,
  moduleChain: ReadonlyMap<string, string[]>,
): SelectionFacts {
  const selection: SelectionFacts = {
    opaqueSelects: true,
    moduleChain,
    identityOf: new Map(),
    placeOf: new Map(),
    symbolFact: new Map(),
    members: new Map(),
    derefImpls: new Map(),
    importsByFile: new Map(),
    selectedImportNames: new Map(),
    selectedImportsByTarget: new Map(),
    selectedGlobsByModule: new Map(),
    gatedStatements: new Map(),
    versions: new Map(),
    symbolsByName: new Map(),
    opaqueItems: new Map(),
    bindings: new Map(),
    reexportedFrom: new Map(),
  };
  symbolFacts(selection, updated, facts, byPath);
  memberFacts(selection);
  versionFacts(selection);
  importFacts(selection, updated, facts, byPath, resolutions);
  gatedFunctionFacts(selection, updated, byPath);
  for (const [id, fact] of selection.symbolFact) {
    const list = selection.symbolsByName.get(fact.name) ?? [];
    list.push(id);
    selection.symbolsByName.set(fact.name, list);
  }
  for (const fact of selection.symbolFact.values())
    if (fact.opaque) {
      const list = selection.opaqueItems.get(fact.file) ?? [];
      list.push({
        start: fact.start,
        end: fact.end,
        attributes: fact.opaqueAttributes,
      });
      selection.opaqueItems.set(fact.file, list);
    }
  bindingFacts(selection, updated, facts, byPath, resolutions);
  return selection;
}
