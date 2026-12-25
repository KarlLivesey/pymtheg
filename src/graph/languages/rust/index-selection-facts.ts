// SPDX-License-Identifier: MIT
// Design B: the checkout facts the selection label reads, gathered once per
// toolchain decision from the analyzed files (see index-selection.ts).
import type { MacroUse } from "./macro-uses.js";
import { LOCAL_CALLS } from "../../link-kinds.js";
import type { MacroProfile } from "./macro-rules.js";
import { onlyShows } from "./macro-rules-tokens.js";
import type {
  AnalyzedFile,
  GraphLink,
  GraphSymbol,
  Json,
  LinkResolution,
} from "../../types.js";
import { posix } from "node:path";
import { implies } from "./cfg.js";
import { macroCallOf } from "./toolchain-macro-items.js";

export type SymbolFact = {
  id: string;
  scope: string;
  /** The type a member is written in an impl of. */
  owner?: string;
  /** The type written of what it gives: a result, a value, an alias. */
  type?: string;
  /** What the functions and closures it takes are given. */
  takes?: string;
  /** The files a module may be, and those only some build has it in. */
  files: string[];
  alternatives: { files: string[]; conditions: string[] }[];
  otherwise: string[];
  /** Types written in it for some builds only, where a field is written twice. */
  twiceTyped: { text: string; conditions: string[] }[];
  /** The types of its fields that are written once per build. */
  fieldVersions: { name: string; text: string; conditions: string[] }[];
  /** What its code asks of its build. */
  bodyConditions: string[];
  /** The names a macro writes. */
  body: string[];
  /** What a macro leaves for the code after it: nothing, if every macro it
   * calls there is a neutral standard one. Undefined when it may leave
   * something, or decide the type of an argument. */
  leavesNothingBut?: string[] | undefined;
  /** A type's parameters by name, and what each is if left out. */
  defaults?: [name: string, type: string][];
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
  /** Seen only in its module and those within. */
  hidden: boolean;
  /** The traits it derives, in any build. */
  derives: string[];
  /** Named fields (not cfg-gated): name and declared type text. */
  fieldTypes: Map<string, string>;
};

export type FileImport = {
  scope: string;
  name: string;
  glob: boolean;
  /** Seen only in its module and those within. */
  hidden: boolean;
  conditions: string[];
  /** Source-only resolved it to an item that is not a trait. */
  notTrait: boolean;
  /** The path as written, and the items source-only knows it may be. */
  path: string;
  targets: string[];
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

export interface SelectionFacts {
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
  /** The same for those written in macros, where a condition is over them. */
  macroUses: Readonly<Record<string, readonly MacroUse[]>>;
  selectedImportNames: Map<string, string[][]>;
  selectedImportsByTarget: Map<string, SelectedImport[]>;
  /**
   * Opus review of 3d7fe37e: selected glob re-exports by the module they
   * import (`#[cfg(feature = "fast")] pub use ga::*;`).
   */
  selectedGlobsByModule: Map<string, SelectedImport[]>;
  /** By file and written name: where it is, and the items it is known to be. */
  written: Map<string, Map<string, { at: number; ids: string[] }[]>>;
  /** By function: the statements in it under conditions, and what they name. */
  gatedStatements: Map<string, { conditions: string[]; names: string[] }[]>;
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

/** The name of the type an impl member's identity says it belongs to. */
const IMPL_TYPE =
  /(?:^|::)impl\b(?:.*\bfor\s+)?\s*&?\s*(?:[\w]+::)*([A-Za-z_]\w*)[^:]*(?:<.*>)?::\w+$/;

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
/** The module path a glob names, from its scope and written path. */
const globModule = (scope: string, written: string) => {
  let at = scope ? scope.split("::") : [];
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

/** The macros called anywhere in one that by itself leaves nothing. */
const leftByMacro = (profile: MacroProfile | undefined) =>
  profile?.readable &&
  profile.neutral &&
  (profile.drops || !!profile.forwards?.every(onlyShows))
    ? [...profile.nested, ...profile.bodyMacros.map(({ name }) => name)]
    : undefined;

/** A type's written defaults, and every parameter of an alias, whose right
 * side can name them in another order. */
function defaultsOf(data: Record<string, Json>): Pick<SymbolFact, "defaults"> {
  const { typeDefaults, generics, genericDefaults } = data as {
    typeDefaults?: [string, string][];
    generics?: string[];
    genericDefaults?: (string | null)[];
  };
  const defaults =
    typeDefaults ??
    (genericDefaults?.length
      ? genericDefaults.flatMap((text, i): [string, string][] =>
          generics![i]!.startsWith("'") ? [] : [[generics![i]!, text ?? ""]],
        )
      : undefined);
  return defaults ? { defaults } : {};
}

function symbolFacts(
  selection: SelectionFacts,
  updated: Updated,
  facts: Facts,
  byPath: ByPath,
) {
  const { identityOf, placeOf, symbolFact } = selection;
  updated.forEach((f, i) => {
    const derived = new Map<string | null | undefined, string[]>();
    for (const { sourceKey, targetName, data } of byPath.get(f.path)?.result
      .links ?? [])
      if (
        (data as { libraryMacroFlavor?: string } | undefined)
          ?.libraryMacroFlavor === "derive"
      )
        derived.set(sourceKey, [
          ...(derived.get(sourceKey) ?? []),
          lastSegment(targetName),
        ]);
    byPath.get(f.path)?.result.symbols.forEach((symbol, j) => {
      const id = facts[i]!.symbols[j]!.id;
      const data = (symbol.data ?? {}) as Record<string, Json>;
      identityOf.set(id, `${symbol.kind}\u0000${symbol.identity}`);
      placeOf.set(id, `${f.path}\u0000${symbol.identity}`);
      const type = [data.returnType, data.valueType, data.aliasType].find(
        (text): text is string => typeof text === "string" && text !== "",
      );
      const owner = IMPL_TYPE.exec(symbol.identity)?.[1];
      const near = (path: string) =>
        posix.normalize(posix.join(posix.dirname(f.path), path));
      const base = f.path.replace(/(?:(?<=^|\/)(?:mod|lib|main))?\.rs$/, "");
      const gated = ((data.gatedFields ?? []) as Json[]).map(String);
      symbolFact.set(id, {
        id,
        scope: typeof data.scope === "string" ? data.scope : "",
        ...(owner === undefined ? {} : { owner }),
        ...(type === undefined ? {} : { type }),
        ...(typeof data.takes === "string" ? { takes: data.takes } : {}),
        files:
          symbol.kind === "module" && data.inline === false
            ? [
                ...((data.paths ?? []) as string[]).map(near),
                posix.join(base, `${symbol.name}.rs`),
                posix.join(base, symbol.name, "mod.rs"),
              ].filter((path) => byPath.has(path))
            : [],
        alternatives: (
          (data.pathAlternatives ?? []) as {
            path: string;
            conditions: string[];
          }[]
        ).map(({ path, conditions }) => ({ files: [near(path)], conditions })),
        otherwise: [`${symbol.name}.rs`, `${symbol.name}/mod.rs`]
          .map((path) => posix.join(base, path))
          .filter((path) => byPath.has(path)),
        twiceTyped:
          new Set(gated).size < gated.length
            ? byPath.get(f.path)!.result.links.flatMap((l) => {
                const { conditions } = (l.data ?? {}) as {
                  conditions?: string[];
                };
                return l.kind === "types" &&
                  conditions?.length &&
                  symbol.range.start <= l.range.start &&
                  l.range.end <= symbol.range.end
                  ? [{ text: l.targetName, conditions }]
                  : [];
              })
            : [],
        fieldVersions: (data.fieldVersions ??
          []) as SymbolFact["fieldVersions"],
        bodyConditions: (data.bodyConditions ?? []) as string[],
        body: (data.macroNames ?? []) as string[],
        leavesNothingBut: leftByMacro(
          data.macroProfile as unknown as MacroProfile | undefined,
        ),
        ...defaultsOf(data),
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
        hidden: data.visibility === "private" && symbol.kind !== "macro",
        derives: derived.get(symbol.key) ?? [],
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

/** What each name written outside a call is, by rust-analyzer or by the source. */
function writtenFacts(
  { written, symbolFact }: SelectionFacts,
  updated: readonly { path: string }[],
  facts: readonly { links: GraphLink[] }[],
  byPath: Map<string, { result: AnalyzedFile["result"] }>,
  resolutions: ReadonlyMap<string, LinkResolution>,
) {
  updated.forEach((f, i) => {
    const names = new Map<string, { at: number; ids: string[] }[]>();
    written.set(f.path, names);
    byPath.get(f.path)?.result.links.forEach((l, j) => {
      if (["calls", LOCAL_CALLS, "contains"].includes(l.kind)) return;
      const { tc, tcLocal } = (l.data ?? {}) as Record<string, Json>;
      // A parameter's answer is the item it is a parameter of.
      if (tcLocal) return;
      const known = resolutions.get(facts[i]!.links[j]!.id);
      const ids =
        typeof tc === "string" && symbolFact.has(tc)
          ? [tc]
          : [
              ...(known?.targetId ? [known.targetId] : []),
              ...(known?.candidateIds ?? []),
            ];
      if (!ids.length) return;
      const name = l.targetName.replace(/\s+/g, "");
      const list = names.get(name) ?? [];
      if (!list.length) names.set(name, list);
      list.push({ at: l.range.start, ids });
    });
  });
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
        hidden: data.visibility === "private",
        conditions,
        notTrait: !glob && notTrait,
        path: l.targetName.replace(/\s+/g, ""),
        targets: [
          ...(typeof data.tc === "string" && symbolFact.has(data.tc)
            ? [data.tc]
            : resolved
              ? [resolved]
              : []),
          ...(resolution?.candidateIds ?? []),
        ],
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
        const named = selectedImportNames.get(name) ?? [];
        named.push(conditions);
        selectedImportNames.set(name, named);
      }
      if (conditions.length && glob) {
        // As written, and from the file's own module.
        const { scope } = selected;
        const full = [fileModule(f.path), scope].filter(Boolean).join("::");
        for (const module of new Set(
          [scope, full].map((from) => globModule(from, l.targetName)),
        )) {
          const list = selectedGlobsByModule.get(module) ?? [];
          list.push(selected);
          selectedGlobsByModule.set(module, list);
        }
      } else if (conditions.length)
        for (const target of [
          ...(resolved ? [resolved] : []),
          ...(resolution?.candidateIds ?? []),
          // And what rust-analyzer says it is.
          ...(typeof data.tc === "string" && data.tc !== resolved
            ? [data.tc]
            : []),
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
        name: l.targetName,
        conditions: (
          ((l.data ?? {}) as { conditions?: Json[] }).conditions ?? []
        ).map(String),
      })),
      ...result.symbols.map((x) => ({
        range: x.range,
        name: "",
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
      const together = new Map<
        string,
        { conditions: string[]; names: string[] }
      >();
      for (const { conditions, name } of inside) {
        const key = conditions.join();
        const known = together.get(key) ?? { conditions, names: [] };
        if (/^[\w:.]+$/.test(name)) known.names.push(name);
        together.set(key, known);
      }
      if (inside.length) gatedStatements.set(id, [...together.values()]);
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
  macroUses: SelectionFacts["macroUses"] = {},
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
    macroUses,
    selectedImportNames: new Map(),
    selectedImportsByTarget: new Map(),
    selectedGlobsByModule: new Map(),
    gatedStatements: new Map(),
    written: new Map(),
    symbolsByName: new Map(),
    opaqueItems: new Map(),
    bindings: new Map(),
    reexportedFrom: new Map(),
  };
  symbolFacts(selection, updated, facts, byPath);
  memberFacts(selection);
  importFacts(selection, updated, facts, byPath, resolutions);
  writtenFacts(selection, updated, facts, byPath, resolutions);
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
