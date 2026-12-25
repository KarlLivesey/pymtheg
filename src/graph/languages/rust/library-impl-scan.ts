// SPDX-License-Identifier: MIT
/**
 * The impl headers of a library file, read from its tokens: each module's
 * trait impls with the type parameters they declare, and what its macro
 * calls could declare. Tokens, not a syntax tree: the standard library is
 * written in syntax no released grammar reads whole, and a header needs only
 * balanced brackets. Every cfg alternative is kept; nothing is evaluated.
 */
import { isScopeNeutralMacro } from "./macro-rules-tokens.js";

/** One written `impl<…> Trait for Self { … }`. */
export type TraitImpl = {
  /** The type parameters it declares; null when they are not all written. */
  parameters: string[] | null;
  /** The trait and the self type as written, without spaces or lifetimes. */
  trait: string;
  self: string;
  /** The items its body declares; null when a macro there may add some. */
  items: string[] | null;
};
/** The type parameters of the impls some macro text can write. */
type MacroText = {
  parameters: string[] | null;
  /** The macros it calls, by their last name. */
  calls: string[];
};
export type ScannedModule = {
  impls: TraitImpl[];
  /** Item-level macro calls, with what their input can write. */
  calls: (MacroText & { name: string })[];
  /** Each `#[derive]`d trait's last name, with the type it is written on. */
  derives: { trait: string; type: string }[];
  /** The names of its attributes and derives, as written. */
  attributes: Set<string>;
  /** Its structs, enums and unions. */
  types: Set<string>;
  /** Its `macro` items that only say the compiler has them built in. */
  builtins: Set<string>;
  modules: {
    name: string;
    /** The `#[path]` written on it, or null when one may apply by cfg. */
    path?: string | null;
    /** The module's contents, unless it has a file of its own. */
    inline?: ScannedModule;
  }[];
};
export type ScannedFile = {
  root: ScannedModule;
  /** Its `macro_rules!` definitions at any depth, by name. */
  macros: Map<string, MacroText[]>;
};

// Every character past ASCII counts as a letter: outside comments and
// literals Rust allows it in names only.
const TOKEN =
  /[ \t\r\n]+|\/\/[^\n]*|(\/\*)|[bc]?r(#*)"|[bc]?"(?:[^"\\]|\\[^])*"|b?'(?:[^'\\\n]|[\ud800-\udbff][\udc00-\udfff]|\\[^][^'\n]*)'|('[A-Za-z_\x80-\uffff][\w\x80-\uffff]*)|(?:r#)?([A-Za-z_\x80-\uffff][\w\x80-\uffff]*)|\d\w*|=>|->|[^]/y;

/** The file's tokens; comments, lifetimes and literals' text are left out. */
function tokens(text: string): string[] | undefined {
  const out: string[] = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < text.length) {
    const start = TOKEN.lastIndex;
    const m = TOKEN.exec(text)!;
    const first = m[0].charCodeAt(0);
    if (first <= 32 || (first === 47 && m[0].startsWith("//"))) continue;
    if (m[4]) out.push(m[4]);
    else if (m[1]) {
      // Block comments nest.
      let depth = 1;
      const edge = /\/\*|\*\//g;
      edge.lastIndex = TOKEN.lastIndex;
      while (depth) {
        const next = edge.exec(text);
        if (!next) return undefined;
        depth += next[0] === "/*" ? 1 : -1;
      }
      TOKEN.lastIndex = edge.lastIndex;
    } else if (m[2] !== undefined) {
      const end = text.indexOf(`"${m[2]}`, TOKEN.lastIndex);
      if (end < 0) return undefined;
      TOKEN.lastIndex = end + 1 + m[2].length;
      out.push(text.slice(start, TOKEN.lastIndex));
    } else if (m[3]) out.push("'");
    else out.push(m[0]);
  }
  return out;
}

const CLOSE: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
const isWord = (token: string | undefined) =>
  !!token && /^[A-Za-z_\x80-\uffff][\w\x80-\uffff]*$/.test(token);

/** Each opening bracket's closing one; undefined when they do not pair. */
function pairs(list: readonly string[]): Map<number, number> | undefined {
  const out = new Map<number, number>();
  const open: number[] = [];
  for (let i = 0; i < list.length; i++) {
    const token = list[i]!;
    if (token.length > 1) continue;
    if (token in CLOSE) open.push(i);
    else if (token === ")" || token === "]" || token === "}") {
      const at = open.pop();
      if (at === undefined || CLOSE[list[at]!] !== token) return undefined;
      out.set(at, i);
    }
  }
  return open.length ? undefined : out;
}

type Source = { list: string[]; pair: Map<number, number> };

/**
 * The type parameters of the generics opening at `open` (a `<`) and the
 * index after them. Null parameters when a macro variable stands for some.
 */
function generics(
  { list, pair }: Source,
  open: number,
  end: number,
): { parameters: string[] | null; next: number } {
  let parameters: string[] | null = [];
  let depth = 0;
  let starts = true;
  for (let i = open; i < end; i++) {
    const token = list[i]!;
    if (token === "<") {
      depth++;
      continue;
    }
    if (token === ">") {
      if (--depth === 0) return { parameters, next: i + 1 };
      continue;
    }
    if (depth === 1 && token === ",") {
      starts = true;
      continue;
    }
    if (token === "$") parameters = null;
    if (depth === 1 && starts) {
      if (token === "#") {
        i = pair.get(i + 1) ?? i;
        continue;
      }
      if (isWord(token) && token !== "const") parameters?.push(token);
      starts = false;
    }
    if (token in CLOSE) {
      const close = pair.get(i)!;
      if (list.slice(i, close).includes("$")) parameters = null;
      i = close;
    }
  }
  return { parameters: null, next: end };
}

/**
 * What macro text between two indexes can write at item level: impls and
 * further macro calls. The body of an impl, trait or function holds none.
 */
function macroText(source: Source, from: number, to: number): MacroText {
  const { list, pair } = source;
  let parameters: string[] | null = [];
  const calls = new Set<string>();
  let bodied = false;
  for (let i = from; i < to; i++) {
    const token = list[i]!;
    if (token === "impl" && !bodied) {
      if (list[i + 1] === "$") parameters = null;
      else if (list[i + 1] === "<") {
        const found = generics(source, i + 1, to).parameters;
        parameters = found && parameters && [...parameters, ...found];
      }
    }
    if (token === "impl" || token === "fn" || token === "trait") bodied = true;
    else if (token === ";") bodied = false;
    else if (token === "{" && bodied) {
      i = pair.get(i)!;
      bodied = false;
    } else if (
      token === "!" &&
      (list[i + 1] ?? "") in CLOSE &&
      isWord(list[i - 1]) &&
      list[i - 1] !== "macro_rules"
    )
      calls.add(list[i - 2] === "$" ? "$" : list[i - 1]!);
  }
  return { parameters, calls: [...calls] };
}

/** What a `macro_rules!` definition's transcribers can write. */
function definitionText(source: Source, from: number, to: number): MacroText {
  const arms: MacroText[] = [];
  for (let i = from; i < to; i++) {
    if (source.list[i] === "=>")
      arms.push(macroText(source, i + 2, source.pair.get(i + 1) ?? to));
    i = source.pair.get(i) ?? i;
  }
  return {
    parameters: arms.some((arm) => !arm.parameters)
      ? null
      : arms.flatMap((arm) => arm.parameters!),
    calls: arms.flatMap((arm) => arm.calls),
  };
}

/** The items declared directly in the impl body between two indexes. */
function bodyItems(
  { list, pair }: Source,
  from: number,
  to: number,
): string[] | null {
  const items: string[] = [];
  for (let i = from; i < to; i++) {
    const token = list[i]!;
    if (token === "!" && (list[i + 1] ?? "") in CLOSE) return null;
    if (token === "$") return null;
    if (
      (token === "fn" || token === "type" || token === "const") &&
      isWord(list[i + 1]) &&
      !(token === "const" && ["fn", "unsafe"].includes(list[i + 1]!))
    )
      items.push(list[i + 1]!);
    if (token in CLOSE) i = pair.get(i)!;
  }
  return items;
}

/** The trait impl whose `impl` stands at `at`, when it is one. */
function traitImpl(
  source: Source,
  at: number,
  open: number,
): TraitImpl | undefined {
  const { list } = source;
  let i = at + 1;
  let parameters: string[] | null = [];
  if (list[i] === "<") ({ parameters, next: i } = generics(source, i, open));
  let depth = 0;
  let split = -1;
  let end = open;
  for (let j = i; j < open; j++) {
    const token = list[j]!;
    if (token === "<") depth++;
    else if (token === ">") depth--;
    else if (depth === 0 && token === "where") {
      end = j;
      break;
    } else if (depth === 0 && token === "for" && split < 0) split = j;
    if (token in CLOSE) j = source.pair.get(j)!;
  }
  if (split < 0) return undefined;
  const written = (from: number, to: number) =>
    list
      .slice(from, to)
      .filter((token) => token !== "'")
      .join("")
      .replace(/^const(?=[^\w])/, "");
  return {
    parameters,
    trait: written(list[i] === "const" ? i + 1 : i, split),
    self: written(split + 1, end),
    items: bodyItems(source, open + 1, source.pair.get(open)!),
  };
}

/** The index of an item's own keyword, after its visibility and modifiers. */
function itemHead({ list, pair }: Source, from: number, to: number): number {
  let i = from;
  while (i < to) {
    const token = list[i]!;
    const next = list[i + 1] ?? "";
    if (token === "pub") i = next === "(" ? pair.get(i + 1)! + 1 : i + 1;
    else if (
      (token === "default" && next !== "!" && next !== ":") ||
      ["unsafe", "async", "auto"].includes(token) ||
      (token === "const" &&
        ["impl", "fn", "unsafe", "async", "extern", "trait"].includes(next))
    )
      i++;
    else break;
  }
  return i;
}

/**
 * The attribute between two indexes, those a `cfg_attr` adds, and the
 * derives of each: every path one names, with the index it starts at.
 */
function attributePaths(
  { list, pair }: Source,
  from: number,
  to: number,
): { name: string; at: number; derive?: true }[] {
  let end = from;
  while (end < to && (isWord(list[end]) || list[end] === ":")) end++;
  const name = list.slice(from, end).join("");
  const out: ReturnType<typeof attributePaths> = [{ name, at: from }];
  if (name !== "derive" && name !== "cfg_attr") return out;
  const close = pair.get(end) ?? end;
  // The first argument of `cfg_attr` is its condition.
  for (let i = end + 1, first = name === "cfg_attr"; i < close; i++) {
    let next = i;
    while (next < close && list[next] !== ",")
      next = (pair.get(next) ?? next) + 1;
    if (first) first = false;
    else if (name === "derive")
      out.push({ name: list.slice(i, next).join(""), at: i, derive: true });
    else out.push(...attributePaths({ list, pair }, i, next));
    i = next;
  }
  return out;
}

/** Where the block that is a constant's whole value opens, or -1. */
function valueBlock({ list, pair }: Source, head: number, end: number): number {
  for (let i = head; i < end; i++) {
    if (list[i] === "=")
      return list[i + 1] === "{" && pair.get(i + 1) === end - 1 ? i + 1 : -1;
    i = pair.get(i) ?? i;
  }
  return -1;
}

/** The items between two indexes. */
function scanItems(source: Source, from: number, to: number): ScannedModule {
  const { list, pair } = source;
  const module: ScannedModule = {
    impls: [],
    calls: [],
    derives: [],
    attributes: new Set(),
    types: new Set(),
    builtins: new Set(),
    modules: [],
  };
  let path: string | null | undefined;
  let derived: string[] = [];
  let builtin = false;
  for (let i = from; i < to; ) {
    if (list[i] === "#") {
      const open = list[i + 1] === "!" ? i + 2 : i + 1;
      const close = pair.get(open) ?? open;
      for (const written of attributePaths(source, open + 1, close)) {
        if (written.name === "path")
          path =
            written.at === open + 1
              ? (/^"([^"\\]*)"$/.exec(list[written.at + 2] ?? "")?.[1] ?? null)
              : null;
        if (written.derive) derived.push(written.name.replace(/^.*::/, ""));
        if (written.name === "rustc_builtin_macro") builtin = true;
        module.attributes.add(written.name);
      }
      i = close + 1;
      continue;
    }
    const head = itemHead(source, i, to);
    // One item: to its body's end, or its semicolon.
    const valued = ["const", "static", "use", "type"].includes(list[head]!);
    let close = head;
    let open = -1;
    for (; close < to && list[close] !== ";"; close++) {
      if (!(list[close]! in CLOSE)) continue;
      const brace = list[close] === "{" && !valued;
      if (brace) open = close;
      close = pair.get(close)!;
      if (brace) break;
    }
    // A macro call's path, `a::b!`, up to its `!`.
    let bang = head;
    while (bang < close && (list[bang] === ":" || isWord(list[bang]))) bang++;
    if (list[head] === "impl") {
      const found = open < 0 ? undefined : traitImpl(source, head, open);
      if (found) module.impls.push(found);
    } else if (list[head] === "mod")
      module.modules.push({
        name: list[head + 1]!,
        ...(path === undefined ? {} : { path }),
        ...(open < 0
          ? {}
          : { inline: scanItems(source, open + 1, pair.get(open)!) }),
      });
    else if (
      bang > head &&
      bang < close &&
      list[bang] === "!" &&
      pair.has(bang + 1)
    )
      module.calls.push({
        name: list[bang - 1]!,
        ...macroText(source, bang + 2, pair.get(bang + 1)!),
      });
    // The items in a constant's block (`const _: () = { … };`): an impl
    // there is the module's as well.
    const value = list[head] === "const" ? valueBlock(source, head, close) : -1;
    if (value >= 0) {
      const within = scanItems(source, value + 1, pair.get(value)!);
      module.impls = module.impls.concat(within.impls);
      module.calls = module.calls.concat(within.calls);
      module.derives = module.derives.concat(within.derives);
      for (const name of within.attributes) module.attributes.add(name);
    }
    const next = close + 1;
    if (["struct", "enum", "union"].includes(list[head]!)) {
      module.types.add(list[head + 1]!);
      for (const trait of derived)
        module.derives.push({ trait, type: list[head + 1]! });
    }
    if (builtin && list[head] === "macro") module.builtins.add(list[head + 1]!);
    derived = [];
    builtin = false;
    path = undefined;
    i = next;
  }
  return module;
}

/** The file's modules and macros; undefined when its brackets do not pair. */
export function scanLibraryFile(text: string): ScannedFile | undefined {
  const list = tokens(text);
  const pair = list && pairs(list);
  if (!pair) return undefined;
  const source = { list, pair };
  const macros: ScannedFile["macros"] = new Map();
  for (let i = 0; i < list.length; i++)
    if (list[i] === "macro_rules" && list[i + 1] === "!") {
      const close = pair.get(i + 3);
      if (close === undefined) continue;
      const name = list[i + 2]!;
      const found = macros.get(name) ?? [];
      found.push(definitionText(source, i + 4, close));
      macros.set(name, found);
    }
  return { root: scanItems(source, 0, list.length), macros };
}

/**
 * Whether a macro call in the file can write an impl that declares `name`
 * as a type parameter. A macro that is not defined in the file may.
 */
export function macrosMayDeclare(
  file: ScannedFile,
  module: ScannedModule,
  name: string,
): boolean {
  const seen = new Set<string>();
  const may = (text: MacroText): boolean =>
    !text.parameters ||
    text.parameters.includes(name) ||
    text.calls.some(called);
  const called = (macro: string): boolean => {
    if (seen.has(macro) || isScopeNeutralMacro(macro)) return false;
    seen.add(macro);
    const definitions = file.macros.get(macro);
    return !definitions || definitions.some(may);
  };
  return module.calls.some((call) => may(call) || called(call.name));
}
