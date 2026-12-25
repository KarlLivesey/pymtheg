// SPDX-License-Identifier: MIT
/**
 * Where `Self` in a written impl gets its answer. rust-analyzer names the
 * impl there, which has no name in the text; the type is what it names at
 * the impl's header (`impl<T> Trait for Type<T>`).
 */
import type { ParsedSymbol } from "./scip.js";
import { enclosing, firstAfter } from "./toolchain-enclosing.js";
import type { JoinFile } from "./toolchain-join.js";
import { macroCallOf } from "./toolchain-macro-items.js";

type Link = JoinFile["result"]["links"][number];
/** A link with its index in its file. */
type Indexed = { link: Link; index: number };

const lastName = (type: string) =>
  /^(?:::)?(?:[\w#]+::)*(?:r#)?(\w+)(?:<.*>)?$/s.exec(type.trim())?.[1];

/** Whether a symbol is an impl itself, not one of its items. */
export const namesImpl = (p: ParsedSymbol) => {
  const at = p.path.lastIndexOf("impl");
  return (
    at >= 0 &&
    p.kinds[at] === "type" &&
    at + 1 < p.path.length &&
    p.kinds.slice(at + 1).every((kind) => kind === "typeparam")
  );
};

/**
 * For each `Self` rust-analyzer answers with an impl, the link of the type's
 * name in that impl's header. None when the self type is no plain path, or
 * when the impl around the place is not the one rust-analyzer names.
 */
export function selfTypes(
  file: JoinFile,
): (self: Link, p: ParsedSymbol) => Indexed | undefined {
  type Item = JoinFile["result"]["symbols"][number];
  let around: ((at: number) => Item[]) | undefined;
  let types: Indexed[] | undefined;
  const headers = new Map<string, Indexed | undefined>();
  /** The first link of the type after its impl's start: its header's. */
  const headerOf = ({ range }: Item, implType: string) => {
    types ??= file.result.links
      .map((link, index) => ({ link, index }))
      .filter(({ link }) => link.kind === "types")
      .sort((a, b) => a.link.range.start - b.link.range.start);
    const path = typePath(implType);
    let i = firstAfter(types, ({ link }) => link.range.start, range.start);
    while (i < types.length && types[i]!.link.range.start < range.end) {
      if (typePath(types[i]!.link.targetName) === path) return types[i];
      i++;
    }
    return undefined;
  };
  return (self, p) => {
    around ??= enclosing(
      file.result.symbols.filter(
        ({ kind }) => kind === "impl" || kind === "trait",
      ),
      ({ range }) => range,
    );
    const [owner] = around(self.range.start);
    if (owner?.kind !== "impl" || macroCallOf(owner)) return undefined;
    const { implType = "" } = (owner.data ?? {}) as { implType?: string };
    const name = lastName(implType);
    const named = p.path[p.path.lastIndexOf("impl") + 1]!;
    if (!name || lastName(named) !== name) return undefined;
    if (!headers.has(owner.key))
      headers.set(owner.key, headerOf(owner, implType));
    const header = headers.get(owner.key);
    return header && header.link.range.end <= self.range.start
      ? header
      : undefined;
  };
}

const typePath = (type: string) =>
  type.replace(/<.*$/s, "").replace(/\s+|\br#/g, "");
