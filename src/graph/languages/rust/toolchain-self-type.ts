// SPDX-License-Identifier: MIT
/**
 * Where `Self` in a written impl gets its answer. rust-analyzer names the
 * impl there, which has no name in the text; the type is what it names at
 * the impl's header (`impl<T> Trait for Type<T>`).
 */
import type { ParsedSymbol } from "./scip.js";
import type { JoinFile } from "./toolchain-join.js";
import { macroCallOf } from "./toolchain-macro-items.js";

type Link = JoinFile["result"]["links"][number];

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
): (self: Link, p: ParsedSymbol) => Link | undefined {
  let owners: JoinFile["result"]["symbols"] | undefined;
  const headers = new Map<string, Link | undefined>();
  return (self, p) => {
    owners ??= file.result.symbols.filter(
      ({ kind }) => kind === "impl" || kind === "trait",
    );
    let around: (typeof owners)[number] | undefined;
    for (const owner of owners)
      if (
        owner.range.start <= self.range.start &&
        self.range.end <= owner.range.end &&
        (!around || owner.range.start > around.range.start)
      )
        around = owner;
    if (around?.kind !== "impl" || macroCallOf(around)) return undefined;
    const { implType = "" } = (around.data ?? {}) as { implType?: string };
    const name = lastName(implType);
    const named = p.path[p.path.lastIndexOf("impl") + 1]!;
    if (!name || lastName(named) !== name) return undefined;
    if (!headers.has(around.key))
      headers.set(around.key, headerLink(file, around.range.start, implType));
    const header = headers.get(around.key);
    return header && header.range.end <= self.range.start ? header : undefined;
  };
}

const typePath = (type: string) =>
  type.replace(/<.*$/s, "").replace(/\s+/g, "");

/** The first link of that type after an impl's start: its header's. */
function headerLink(file: JoinFile, start: number, implType: string) {
  const path = typePath(implType);
  let header: Link | undefined;
  for (const link of file.result.links)
    if (
      link.kind === "types" &&
      link.range.start > start &&
      (!header || link.range.start < header.range.start) &&
      typePath(link.targetName) === path
    )
      header = link;
  return header;
}
