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
  if (!result.symbols.some(macroCallOf)) return result;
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

const TOKEN =
  /\/\/[^\n]*|\/\*|\*\/|r(#*)"[\s\S]*?"\1|"(?:\\[\s\S]|[^"\\])*"|'(?:\\(?:u\{[^}]*\}|x..|.)|[^\\'])'|[([{]|[)\]}]/g;
/** Where the first bracketed group at or after an offset ends. */
function groupEnd(text: string, from: number): number {
  const token = new RegExp(TOKEN);
  token.lastIndex = from;
  let depth = 0;
  let comment = 0;
  for (let m = token.exec(text); m; m = token.exec(text)) {
    const [found] = m;
    if (found === "/*") comment++;
    else if (found === "*/") comment = Math.max(0, comment - 1);
    if (comment) {
      // Quotes and brackets in a comment open nothing.
      if (found !== "/*") token.lastIndex = m.index + (found === "*/" ? 2 : 1);
    } else if (/^[([{]$/.test(found)) depth++;
    else if (/^[)\]}]$/.test(found) && --depth === 0) return token.lastIndex;
  }
  return from;
}

/** The conditions written in a text, each as the parser writes one, with their places. */
const conditionsIn = (text: string) =>
  [...text.matchAll(/\bcfg\s*(?=\()/g)].map((m) => {
    const start = m.index + m[0].length;
    return {
      at: m.index,
      condition: compact(text.slice(start + 1, groupEnd(text, start) - 1)),
    };
  });

/** A call among a file's items, with what it is written in. */
interface Call {
  name: string;
  start: number;
  end: number;
  owner: SymbolDraft;
  /** Its own link's data: the conditions over the call. */
  data: Fields;
  /** The words and the build conditions written in it. */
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
      start,
      end,
      owner,
      data,
      words: new Set(written.match(/\w+/g)),
      conditions: conditionsIn(written),
    });
  }
  return calls;
}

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
  for (const { occurrences } of documents)
    for (const { symbol, roles } of occurrences)
      if (roles & 1)
        definitions.set(symbol, (definitions.get(symbol) ?? 0) + 1);
  // What a macro of the checkout may make of a build condition, by name.
  const bodies = new Map<string, string[]>();
  for (const { text, result } of files)
    for (const { kind, name, range } of result.symbols)
      if (kind === "macro") {
        const body = bodies.get(name) ?? [];
        const own = conditionsIn(text.slice(range.start, range.end));
        body.push(...own.map(({ condition }) => condition));
        bodies.set(name, body);
      }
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
      const conditions = [
        ...new Set([
          // An attribute stands before what it is for: not on a field.
          ...call.conditions
            .filter(({ at }) => call.start + at < start)
            .map(({ condition }) => condition),
          ...(bodies.get(call.name) ?? []),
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
            ...(conditions.length ? { macroConditions: conditions } : {}),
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
