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
  language: string | null,
): NotKnownHere[] {
  const all = new Map<string, NotKnownHere>();
  for (const { id, within, line, reasons } of first) {
    const { why, help } = whyNotKnown(reasons, language ?? "");
    const one = all.get(why) ?? { why, ...(help ? { help } : {}), at: [] };
    all.set(why, one);
    const here = one.at.find((other) => other.id === id);
    if (!here)
      one.at.push({
        id,
        name: within || "The file itself",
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

export const sentence = (words: string) =>
  words[0]!.toUpperCase() + words.slice(1);

type Open = { links: number; calls: number };
/** `3 calls not known`. */
export function notKnownInWords({ links, calls }: Open): string {
  if (calls === links) return `${counted(calls, "call")} not known`;
  const all = `${counted(links, "link")} not known`;
  return calls ? `${all}, ${calls.toLocaleString("en")} of them calls` : all;
}
/** `Uses 3 files, 3 calls not known`; without any what is known instead. */
export function usesInWords(
  n: number,
  one: string,
  { open, libraries }: { open: Open; libraries: Open },
): string {
  const all = n
    ? `Uses ${counted(n, one)}`
    : libraries.links
      ? intoLibraries(libraries)
      : `Uses ${one === "file" ? "no other file" : "nothing outside"}, as far as is known`;
  return open.links ? `${all}, ${notKnownInWords(open)}` : all;
}
/** `2 calls into libraries`. */
export const intoLibraries = ({ links, calls }: Open) =>
  `${calls ? counted(calls, "call") : counted(links, "link")} into libraries`;

/** What the server has in the place of all that is on other pages. */
const OTHER_PAGES = "@more";

/** How the others in the same list go with the chosen one, by their IDs; and
 * what is to be said of those on other pages. */
export function goingWith(
  edges: readonly { from: string; to: string }[],
  chosen: string | null,
): { how: (id: string) => string | undefined; elsewhere: string | undefined } {
  const uses = new Set<string>(),
    used = new Set<string>();
  for (const { from, to } of edges) {
    if (from === to) continue;
    if (to === chosen) uses.add(from);
    if (from === chosen) used.add(to);
  }
  const said = (id: string, both: string, one: string, other: string) =>
    uses.has(id)
      ? used.has(id)
        ? both
        : one
      : used.has(id)
        ? other
        : undefined;
  return {
    how: (id) => said(id, "both ways", "uses it", "it uses this"),
    elsewhere: said(
      OTHER_PAGES,
      "More on other pages goes with it.",
      "More on other pages uses it.",
      "It uses more on other pages.",
    ),
  };
}
