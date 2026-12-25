// SPDX-License-Identifier: MIT
/**
 * Items written in the arguments of a macro call (`handler!(get, GET);`).
 * The parser sees tokens there, and the source alone cannot say what the
 * macro makes of them. rust-analyzer's index can: a definition at a written
 * name says that the expansion declares an item of exactly that name, taken
 * from that place. Such an item gets a symbol, ranged over its name.
 *
 * Only a certain one does. The call stands among a file's items (not in a
 * function) and under no attribute macro, the index defines the item once,
 * and its path is the modules the call is written in, then only modules the
 * call names (a macro may repeat a name in a helper module of its own, and
 * the index gives one item per written name). The resolver
 * does not look names up among these symbols: only rust-analyzer's own
 * answers name them. They go with those answers when a run has none.
 */
import type {
  GraphFile,
  Json,
  LinkDraft,
  ParseResult,
  SymbolDraft,
} from "../../types.js";
import { conditionsIn, groupEnd, macroBuilds } from "./macro-builds.js";
import { possible } from "./cfg.js";
import { compact } from "./parse-syntax.js";
import { parseSymbol, type ParsedSymbol, type ScipDocument } from "./scip.js";
import { category, GRAPH_KINDS } from "./toolchain-join-symbols.js";
import {
  openFileText,
  textOffset,
  textSlice,
  textUnit,
} from "./toolchain-join-text.js";

export interface MacroItems {
  symbols: SymbolDraft[];
  /** Each item's `contains` link from what the call is written in. */
  links: LinkDraft[];
}
type Source = Pick<GraphFile, "path" | "text" | "result">;
type Fields = Record<string, Json>;
const fields = (value: { data?: Json }) => (value.data ?? {}) as Fields;

/** The macro whose call declares this symbol, or its `contains` link. */
export const macroCallOf = (value: { data?: Json }): string | undefined => {
  const { macroCall } = fields(value);
  return typeof macroCall === "string" ? macroCall : undefined;
};

/** The parse facts without an earlier run's items. */
export function withoutMacroItems(result: ParseResult): ParseResult {
  // Both are asked: a file's own links come without its symbols
  // (index-by-turn.ts).
  if (!result.symbols.some(macroCallOf) && !result.links.some(macroCallOf))
    return result;
  return {
    ...result,
    symbols: result.symbols.filter((symbol) => !macroCallOf(symbol)),
    links: result.links.filter((link) => !macroCallOf(link)),
  };
}

/** The file with this run's items after its own facts, whose ids stay. */
export const withMacroItems = <T extends { path: string; result: ParseResult }>(
  file: T,
  items: ReadonlyMap<string, MacroItems>,
): T => {
  const own = items.get(file.path);
  if (!own) return file;
  const { symbols, links } = file.result;
  return {
    ...file,
    result: {
      ...file.result,
      symbols: [...symbols, ...own.symbols],
      links: [...links, ...own.links],
    },
  };
};

/** Graph kinds by SCIP's SymbolInformation.Kind; fields and modules have none. */
const KIND_OF: Readonly<Record<number, string>> = {
  3: "type", // AssociatedType
  4: "function", // Attribute: the function that defines an attribute macro
  8: "const",
  11: "enum",
  12: "variant",
  17: "function",
  26: "method",
  49: "struct",
  53: "trait",
  55: "type", // TypeAlias
  59: "union",
  70: "method", // TraitMethod
  80: "method", // StaticMethod
  82: "static",
};

/** Comments and strings. */
const UNCODED =
  /\/\/[^\n]*|\/\*[\s\S]*?\*\/|r(#*)"[\s\S]*?"\1|"(?:\\[\s\S]|[^"\\])*"/g;

/** A call among a file's items, with what it is written in. */
interface Call {
  name: string;
  /** The macro's own name, when a `use` gives it another here. */
  macro: string;
  start: number;
  end: number;
  owner: SymbolDraft;
  /** Its own link's data: the conditions over the call. */
  data: Fields;
  /** The names it can declare (none is written after `::` or `.`, nor as a field's type, `: T<`) and the build conditions written in it. */
  words: ReadonlySet<string>;
  conditions: ReturnType<typeof conditionsIn>;
}

/** The call, of those in order, that holds an offset. */
function callAt(calls: readonly Call[], offset: number): Call | undefined {
  let lo = 0;
  let hi = calls.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (calls[mid]!.start < offset) lo = mid + 1;
    else hi = mid;
  }
  const call = calls[lo - 1];
  return call && offset < call.end ? call : undefined;
}

function itemCalls({ text, result }: Source): Call[] {
  const owners = new Map(
    result.symbols
      .filter(({ kind }) => ["module", "impl", "trait"].includes(kind))
      .map((symbol) => [symbol.key, symbol]),
  );
  const isOpaque = (data: Fields) =>
    ((data.opaqueItemAttributes ?? []) as Json[]).length > 0;
  const opaque = result.symbols.filter((symbol) => isOpaque(fields(symbol)));
  const calls: Call[] = [];
  const renamed = new Map(
    result.links
      .filter(({ kind }) => kind === "imports")
      .map((link) => [fields(link).alias, link.targetName.split("::").at(-1)!]),
  );
  for (const link of result.links
    .filter(({ kind }) => kind === "macros")
    .sort((a, b) => a.range.start - b.range.start)) {
    const { start, end: from } = link.range;
    const owner = owners.get(link.sourceKey ?? "");
    const data = fields(link);
    if (
      !owner ||
      // In the arguments of the call before it.
      start < (calls.at(-1)?.end ?? 0) ||
      // A derive or an attribute.
      !/^\s*!/.test(text.slice(from, from + 20)) ||
      isOpaque(data) ||
      opaque.some(({ range }) => range.start <= start && start < range.end)
    )
      continue;
    const name = link.targetName.replace(/!$/, "").split("::").at(-1)!;
    const end = groupEnd(text, from);
    const written = text.slice(start, end);
    calls.push({
      name,
      macro: renamed.get(name) ?? name,
      start,
      end,
      owner,
      data,
      words: new Set(
        written
          .replace(UNCODED, " ")
          .match(/(?<!\w|::\s*|\.\s*)(?!(?<=:\s*)\w+\s*<)\w+/g),
      ),
      conditions: conditionsIn(written),
    });
  }
  return calls;
}

const conditionsOf = (data: Fields): string[] =>
  ((data.conditions ?? []) as Json[]).map(String);

const path = (scope: Json | undefined) =>
  typeof scope === "string" && scope ? scope.split("::") : [];

/** The identity the parser would give the item, or undefined when its path is not that of the call. */
function identityOf(
  item: ParsedSymbol,
  fileModule: readonly string[],
  { owner, words }: Call,
): string | undefined {
  const inModule = owner.kind === "module";
  const inline = inModule
    ? owner.key === "file"
      ? []
      : path(owner.identity)
    : path(fields(owner).scope);
  const place = [...fileModule, ...inline];
  const modules = item.kinds.findIndex((kind) => kind !== "namespace");
  if (
    modules < place.length ||
    place.some((name, i) => item.path[i] !== name) ||
    item.kinds.includes("?")
  )
    return undefined;
  if (!inModule)
    return modules === place.length
      ? `${owner.identity}::${item.last}`
      : undefined;
  const added = item.path.slice(place.length, modules);
  if (added.some((name) => !words.has(name))) return undefined;
  const names = [...inline, ...added];
  for (let i = modules; i < item.path.length; i++) {
    if (item.path[i] !== "impl" || item.kinds[i + 1] !== "typeparam") {
      names.push(item.path[i]!);
      continue;
    }
    const self = item.path[++i]!;
    const trait = item.kinds[i + 1] === "typeparam" ? item.path[++i]! : "";
    names.push(`impl ${trait ? `${compact(trait)} for ` : ""}${compact(self)}`);
  }
  return names.join("::");
}

/** The modules a file is: its own definition stands at its start. */
function moduleOf(document: ScipDocument): string[] | undefined {
  for (const { range, roles, symbol } of document.occurrences) {
    if (!(roles & 1) || range[0] || range[1] || symbol.startsWith("local "))
      continue;
    const parsed = parseSymbol(symbol);
    if (!parsed.kinds.every((kind) => kind === "namespace")) continue;
    return category(parsed) === "crate-root" ? [] : parsed.path;
  }
  return undefined;
}

/**
 * Whether a second version of a call's item can be written: another item of
 * its name where it stands (or on its type), a `use` that can bring one, or
 * another macro call there that holds the name. Without one, code that is
 * built where this item is not would not compile. One that is written never
 * to be built beside this item does not count: their conditions are read.
 * Asked only for a macro that is not read: a name another macro makes, or a
 * path that leads to one, is not seen here.
 */
function otherVersions(
  files: readonly Source[],
  calls: ReadonlyMap<string, readonly Call[]>,
  /** The checkout's own crates, as paths name them. */
  crates: ReadonlySet<string>,
) {
  const word = (text: string, name: string) =>
    new RegExp(`(?<!\\w)${name}(?!\\w)`).test(text);
  const declared = new Map<
    string,
    { path: string; scope: string; conditions: string[] }[]
  >();
  const uses = new Map<
    string,
    { scope: string; name: string; glob: string; conditions: string[] }[]
  >();
  for (const { path, result } of files) {
    for (const symbol of result.symbols) {
      const { key, kind, name, identity } = symbol;
      if (key === "file" || kind === "impl") continue;
      const same = declared.get(name) ?? [];
      declared.set(name, same);
      same.push({
        path,
        scope: identity.slice(0, -name.length - 2),
        conditions: conditionsOf(fields(symbol)),
      });
    }
    const own = [];
    for (const link of result.links) {
      if (link.kind !== "imports") continue;
      const { alias, glob, scope } = fields(link);
      const written = link.targetName.split("::");
      own.push({
        scope: typeof scope === "string" ? scope : "",
        name: typeof alias === "string" && alias ? alias : written.at(-1)!,
        glob: glob || written.at(-1) === "*" ? written[0]! : "",
        conditions: conditionsOf(fields(link)),
      });
    }
    if (own.length) uses.set(path, own);
  }
  const every = [...calls].flatMap(([path, own]) =>
    own.map((call) => ({ path, call })),
  );
  return (path: string, call: Call, item: ParsedSymbol, identity: string) => {
    const name = item.last;
    const here = conditionsOf(call.data);
    const beside = ({ conditions }: { conditions: string[] }) =>
      possible([...here, ...conditions]);
    const others = every.filter(
      (each) =>
        each.call !== call &&
        each.call.words.has(name) &&
        beside({ conditions: conditionsOf(each.call.data) }),
    );
    const items = (declared.get(name) ?? []).filter(beside);
    const modules = item.kinds.findIndex((kind) => kind !== "namespace");
    if (item.path.length - modules > 1) {
      // A member: of the same type, wherever its impl is.
      const type = item.path[
        item.path[modules] === "impl" ? modules + 1 : modules
      ]!.replace(/<.*/s, "")
        .split("::")
        .at(-1)!;
      return (
        items.some(({ scope }) => word(scope, type)) ||
        others.some(
          ({ call: { words, owner } }) =>
            words.has(type) || word(owner.identity, type),
        )
      );
    }
    const scope = identity.slice(0, -name.length - 2);
    const elsewhere = items.length > 0 || others.length > 0;
    return (
      items.some((each) => each.path === path && each.scope === scope) ||
      others.some(
        (each) =>
          each.path === path &&
          each.call.owner.kind === "module" &&
          (each.call.data.scope ?? "") === (call.data.scope ?? ""),
      ) ||
      (uses.get(path) ?? []).some(
        (use) =>
          use.scope === scope &&
          beside(use) &&
          (use.glob
            ? // What a dependency's module holds is not read here.
              elsewhere ||
              !(
                /^(crate|self|super)$/.test(use.glob) ||
                crates.has(use.glob) ||
                declared.has(use.glob)
              )
            : use.name === name),
      )
    );
  };
}

/** The items of an index that are written in the files' macro calls. */
export function macroItems(
  documents: readonly ScipDocument[],
  files: readonly Source[],
): Map<string, MacroItems> {
  const found = new Map<string, MacroItems>();
  const calls = new Map<string, Call[]>();
  for (const file of files) {
    const own = itemCalls(file);
    if (own.length) calls.set(file.path, own);
  }
  if (!calls.size) return found;
  const definitions = new Map<string, number>();
  const crates = new Set<string>();
  for (const { occurrences } of documents) {
    const own = occurrences.find(
      ({ roles, symbol }) => roles & 1 && !symbol.startsWith("local "),
    );
    if (own) crates.add(parseSymbol(own.symbol).crate.replace(/-/g, "_"));
    for (const { symbol, roles } of occurrences)
      if (roles & 1)
        definitions.set(symbol, (definitions.get(symbol) ?? 0) + 1);
  }
  const buildsOf = macroBuilds(files);
  let versions: ReturnType<typeof otherVersions> | undefined;
  const sources = new Map(files.map((file) => [file.path, file]));
  const read = new Set<string>();
  for (const document of documents) {
    const own = calls.get(document.path);
    const module = moduleOf(document);
    if (!own || !module || read.has(document.path)) continue;
    read.add(document.path);
    const { text, result } = sources.get(document.path)!;
    const file = openFileText(text);
    const taken = new Map<string, number>();
    const take = (kind: string, identity: string) => {
      const key = `${kind}\u0000${identity}`;
      taken.set(key, (taken.get(key) ?? 0) + 1);
      return () => taken.get(key) === 1;
    };
    for (const { kind, identity } of result.symbols) take(kind, identity);
    const items: {
      alone: () => boolean;
      symbol: SymbolDraft;
      owner: string;
    }[] = [];
    for (const { symbol, roles, range } of document.occurrences) {
      const kind = KIND_OF[document.kinds?.get(symbol) ?? 0];
      if (!(roles & 1) || !kind || definitions.get(symbol) !== 1) continue;
      const from = textOffset(file, range[0], range[1], true);
      const to = textOffset(file, range[2], range[3], true);
      if (from < 0 || to <= from) continue;
      const start = textUnit(file, from);
      const call = callAt(own, start);
      const item = parseSymbol(symbol);
      const name = textSlice(file, from, to).replace(/^r#/, "");
      if (
        !call ||
        name !== item.last ||
        !GRAPH_KINDS[category(item)]?.has(kind)
      )
        continue;
      const identity = identityOf(item, module, call);
      if (identity === undefined) continue;
      const macro = buildsOf(call.macro);
      // A macro that is not read may put a condition over it. That matters
      // only between two versions, and most such items have one.
      const unread =
        macro.unread &&
        (versions ??= otherVersions(files, calls, crates))(
          document.path,
          call,
          item,
          identity,
        );
      const conditions = [
        ...new Set([
          // An attribute stands before what it is for: not on a field.
          ...call.conditions
            .filter(({ at }) => call.start + at < start)
            .map(({ condition }) => condition),
          ...macro.conditions,
        ]),
      ];
      const { scope = "", attributeContext } = call.data;
      items.push({
        alone: take(kind, identity),
        owner: call.owner.key,
        symbol: {
          key: `macro:${start}`,
          name,
          kind,
          identity,
          range: { start, end: textUnit(file, to) },
          data: {
            scope,
            conditions: call.data.conditions ?? [],
            ...(attributeContext === undefined ? {} : { attributeContext }),
            macroCall: call.name,
            codeRange: { start: call.start, end: call.end },
            ...(conditions.length ? { macroConditions: conditions } : {}),
            ...(unread ? { macroUnread: true } : {}),
          },
        },
      });
    }
    // Two of one identity could not be told apart after an edit.
    const certain = items.filter(({ alone }) => alone());
    if (certain.length)
      found.set(document.path, {
        symbols: certain.map(({ symbol }) => symbol),
        links: certain.map(({ owner, symbol }) => ({
          sourceKey: owner,
          kind: "contains",
          targetName: symbol.name,
          range: symbol.range,
          data: { ...fields(symbol), key: symbol.key },
        })),
      });
  }
  return found;
}
