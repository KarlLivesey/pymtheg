// SPDX-License-Identifier: MIT
/**
 * The attributes over a place that the toolchain says are the language's
 * own. The source alone cannot always tell `#[test]` from a macro of that
 * name (`#[macro_use] extern crate …` may bring one in), and then counts it
 * as one. rust-analyzer names the macro at the attribute itself, and the
 * toolchain's library source declares it as a compiler built-in. Whether
 * such a one leaves its item as written is the language's rule
 * (parse-attribute-rules.ts).
 */
import { compilerBuiltin, type LibraryImpls } from "./library-impls.js";
import { attributeRules } from "./parse-attribute-rules.js";
import { parseSymbol } from "./scip.js";
import type { JoinFile } from "./toolchain-join.js";
import {
  type FileText,
  type Occurrence,
  textByte,
} from "./toolchain-join-text.js";

type Written = { name: string; start: number; module: string };
/** An attribute and its item, in text offsets. */
type Reach = { from: number; to: number; builtin: boolean };

const attributesOf = (file: JoinFile) =>
  (file.result.data as { opaqueAttributes?: Written[] } | undefined)
    ?.opaqueAttributes ?? [];

/** The attribute names on `mod` items: they reach into other files. */
export const moduleAttributeNames = (files: readonly JoinFile[]) =>
  new Set(
    files.flatMap((file) =>
      attributesOf(file).flatMap(({ name, module }) => (module ? [name] : [])),
    ),
  );

/** Whether this macro is the language's own and leaves its item as written. */
function leavesItem(symbol: string, library: LibraryImpls): boolean {
  const p = parseSymbol(symbol);
  const rule = attributeRules.get(p.path.at(-1) ?? "");
  return (
    rule?.category === "prelude" &&
    (rule.effect === "inert" || rule.effect === "conditional") &&
    compilerBuiltin(library, symbol, p)
  );
}

/**
 * Whether a `use` in a function around an attribute may bring in a macro of
 * its name. rust-analyzer does not look there when it names the attribute.
 */
function broughtInByBlock(file: JoinFile): (attribute: Written) => boolean {
  const bodies = file.result.symbols.filter(
    ({ kind }) => kind === "function" || kind === "method",
  );
  const uses = file.result.links.flatMap(
    ({ kind, targetName, range, data }) => {
      if (kind !== "imports") return [];
      const { alias, glob } = (data ?? {}) as {
        alias?: string;
        glob?: boolean;
      };
      const name = glob ? "*" : alias || targetName.split("::").at(-1)!;
      return bodies
        .filter(
          (body) =>
            body.range.start <= range.start && range.end <= body.range.end,
        )
        .map((body) => ({ name, body: body.range }));
    },
  );
  return ({ name, start }) =>
    uses.some(
      (use) =>
        (use.name === "*" || use.name === name) &&
        use.body.start <= start &&
        start < use.body.end,
    );
}

/**
 * By place, the written attribute names over it that are the language's own.
 * A name counts only where every attribute of that name over the place has
 * such an answer.
 */
export function builtinAttributes(
  file: JoinFile,
  text: FileText,
  occurrences: readonly Occurrence[],
  library: LibraryImpls,
  onModules: ReadonlySet<string>,
): (at: number) => string[] {
  const written = attributesOf(file).filter(({ name }) => !onModules.has(name));
  if (!written.length) return () => [];
  const named = new Map<number, Occurrence[]>();
  for (const each of occurrences) {
    const at = named.get(each.s);
    if (at) at.push(each);
    else named.set(each.s, [each]);
  }
  const broughtIn = broughtInByBlock(file);
  const answered = ({ name, start }: Written) => {
    const last = name.split("::").at(-1)!;
    const at = start + name.length - last.length;
    if (file.text.slice(at, at + last.length) !== last) return false;
    const end = textByte(text, at + last.length);
    const here = (named.get(textByte(text, at)) ?? []).filter(
      (each) => each.e === end,
    );
    return (
      here.length > 0 &&
      here.every(
        ({ symbol, inactive }) =>
          !inactive &&
          symbol === here[0]!.symbol &&
          leavesItem(symbol, library),
      )
    );
  };
  // An attribute stands before its item, so that is the next one to start.
  const items = file.result.symbols
    .map(({ range }) => range)
    .sort((a, b) => a.start - b.start || b.end - a.end);
  const reaches = new Map<string, Reach[]>();
  let next = 0;
  for (const each of [...written].sort((a, b) => a.start - b.start)) {
    while (next < items.length && items[next]!.start <= each.start) next++;
    const reach = {
      from: each.start,
      to: items[next]?.end ?? file.text.length,
      builtin: answered(each) && !broughtIn(each),
    };
    const list = reaches.get(each.name);
    if (list) list.push(reach);
    else reaches.set(each.name, [reach]);
  }
  const own = [...reaches]
    .filter(([, list]) => list.some(({ builtin }) => builtin))
    .map(([name, list]) => {
      let furthest = 0;
      const until = list.map(({ to }) => (furthest = Math.max(furthest, to)));
      return { name, list, until };
    });
  return (at) =>
    own.flatMap(({ name, list, until }) => {
      let lo = 0;
      let hi = list.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (list[mid]!.from <= at) lo = mid + 1;
        else hi = mid;
      }
      let found = false;
      for (let i = lo - 1; i >= 0 && until[i]! > at; i--) {
        if (list[i]!.to <= at) continue;
        if (!list[i]!.builtin) return [];
        found = true;
      }
      return found ? [name] : [];
    });
}
