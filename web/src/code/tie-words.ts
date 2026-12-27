// SPDX-License-Identifier: MIT
// What stands beside a file, in words: how another file uses it, what in it
// uses another, and where a link leads that is not known.
import type { NotKnown, TiedName } from "../../../src/shared/code-ties";
import { whyNotKnown } from "../../../src/shared/not-known-words";

export const counted = (n: number, one: string, more = `${one}s`) =>
  `${n.toLocaleString("en")} ${n === 1 ? one : more}`;

/** What says most comes first: a name that is called is imported as well. */
const verbs: readonly (readonly [kind: string, verb: string])[] = [
  ["calls", "calls"],
  ["implements", "implements"],
  ["extends", "extends"],
  ["embeds", "embeds"],
  ["exports", "passes on"],
  ["types", "has the type"],
  ["receiver", "belongs to"],
  ["references", "names"],
  ["modules", "takes in"],
  ["imports", "imports"],
];
const place = (kind: string) => {
  const at = verbs.findIndex(([known]) => known === kind);
  return at < 0 ? verbs.length : at;
};
type Joined = Pick<TiedName, "with" | "withTotal">;

/** What a file imports is not told where it does something with it. */
const beyondImports = (joined: TiedName["with"]) => {
  const others = joined.filter(({ kind }) => kind !== "imports");
  if (others.length) return others;
  const named = joined.filter(({ name }) => name);
  return named.length ? named : joined;
};

/** `calls refund, refundOf; names Order`: each once, by what says most. */
export function howItUses({ with: joined, withTotal }: Joined): string {
  const said = new Set<string>();
  const byVerb = new Map<string, string[]>();
  for (const { id, name, kind } of beyondImports(joined).toSorted(
    (a, b) => place(a.kind) - place(b.kind),
  )) {
    if (said.has(id)) continue;
    said.add(id);
    const verb = verbs[place(kind)]?.[1] ?? "names";
    byVerb.set(verb, [...(byVerb.get(verb) ?? []), name || "this file"]);
  }
  const parts = [...byVerb].map(
    ([verb, names]) => `${verb} ${names.join(", ")}`,
  );
  return parts.join("; ") + andMore(joined.length, withTotal);
}

/** `from refund, keepNote`. */
export function whereItIsUsed({ with: joined, withTotal }: Joined): string {
  const names = new Set(
    beyondImports(joined).map(({ name }) => name || "the file itself"),
  );
  return `from ${[...names].join(", ")}${andMore(joined.length, withTotal)}`;
}
const andMore = (shown: number, all: number) =>
  shown < all ? " and more" : "";

export interface NotKnownHere {
  why: string;
  help?: string;
  /** The declarations it is written in, each with its lines. */
  at: { id: string; name: string; lines: number[] }[];
}
/** Links that lead nowhere known, by why that is. */
export function byReason(
  first: NotKnown["first"],
  names: ReadonlyMap<string, string>,
  language: string | null,
): NotKnownHere[] {
  const all = new Map<string, NotKnownHere>();
  for (const { id, line, reasons } of first) {
    const { why, help } = whyNotKnown(reasons, language ?? "");
    const one = all.get(why) ?? { why, ...(help ? { help } : {}), at: [] };
    all.set(why, one);
    const here = one.at.find((other) => other.id === id);
    if (!here)
      one.at.push({
        id,
        name: names.get(id) ?? "The file itself",
        lines: [line],
      });
    else if (!here.lines.includes(line)) here.lines.push(line);
  }
  return [...all.values()];
}

/** Whether something beside the file goes with the chosen one in it; undefined
 * where not all that joins them is listed. */
export function goesWith(
  { with: joined, withTotal }: Joined,
  chosen: string,
): boolean | undefined {
  if (joined.some(({ id }) => id === chosen)) return true;
  return joined.length < withTotal ? undefined : false;
}
