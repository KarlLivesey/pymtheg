// SPDX-License-Identifier: MIT
// Who uses a declaration, or what it uses, with every line where: one row for
// each user, the nearest first, tests apart. It answers from the index alone,
// for whoever asks (Studio's list, a command, a script), and only of links
// that are certain; `command-possible.ts` has the others.
import { shownName } from "../shared/symbol-names.js";
import { compareText } from "../shared/order.js";
import {
  graphLocations,
  lineRange,
  locate,
  type GraphLocations,
} from "./command-locations.js";
import * as graphStore from "./store.js";
import type { LinkSite, SqliteGraphStore } from "./store.js";
import { isTestPath } from "./test-paths.js";

/** One line that uses it. */
export interface UseSite {
  kind: string;
  file: string;
  line: number;
  text: string;
  /** Where in the text the name is, as the file has it. */
  from: number;
  to: number;
}
/** A user, or for `out` what is used. */
export interface Use {
  /** Null for a file's own code outside any declaration. */
  id: string | null;
  name: string;
  kind: string;
  file: string;
  test: boolean;
  /** How often, on how many lines, and the first of these. */
  count: number;
  lines: number;
  sites: UseSite[];
}
export interface UsesQuery {
  direction: "in" | "out";
  /** Only those in this folder; "" is the project. */
  under?: string;
  limit: number;
  /** How many of the users in test code to list, apart from `limit`. Without
   * it none, unless there are no others. */
  tests?: number;
}
export interface Uses {
  /** How many calls, users and files there are under the folder, tests aside. */
  calls: number;
  users: number;
  files: number;
  /** Users in test code. */
  tests: number;
  /** Files that only import it. */
  imports: number;
  /** The folders below, with how many users each has, tests aside: most first. */
  folders: { path: string; users: number }[];
  uses: Use[];
}
/** Lines sent of one user, and characters of one line. */
const SITES = 20,
  WIDTH = 160,
  FOLDERS = 12;

export function usesOf(
  store: SqliteGraphStore,
  id: string,
  { direction, under = "", tests, limit }: UsesQuery,
): Uses {
  const symbol = graphStore.getSymbol(store, id);
  const own = symbol?.file ?? "";
  // Its own parameters and what is written inside it are no others; that it
  // calls itself is told.
  const within = `${symbol?.identity}.`;
  const isInside = ({ other, file, identity, kind }: LinkSite) =>
    (other === id && kind !== "calls") ||
    (file === own &&
      identity.startsWith(within) &&
      (direction === "out" || kind !== "calls"));
  const importing = new Set<string>();
  const sites = graphStore.linkSites(store, id, direction).filter((site) => {
    if (!isUnder(site.file, under) || isInside(site)) return false;
    if (site.kind !== "imports") return true;
    importing.add(site.file);
    return false;
  });
  const users = usersIn(sites);
  // What it uses is one list, whatever that is for.
  const inTest = ([{ file }]: Sites) => direction === "in" && isTestPath(file);
  const code = users.filter((user) => !inTest(user)),
    inTests = users.filter(inTest);
  const files = new Set(code.map(([first]) => first.file));
  const locations = graphLocations(store);
  const used =
    direction === "in" && symbol ? symbol : { file: own };
  return {
    calls: code.flat().filter(({ kind }) => kind === "calls").length,
    users: code.length,
    files: files.size,
    tests: inTests.length,
    imports: [...importing].filter(
      (file) => !isTestPath(file) && !files.has(file),
    ).length,
    folders: foldersBelow(
      code.map(([first]) => first.file),
      under,
    ),
    uses: [
      ...rowsOf(locations, code, used, limit),
      ...rowsOf(
        locations,
        inTests,
        used,
        tests ?? (code.length ? 0 : limit),
      ).map((use) => ({ ...use, test: true })),
    ],
  };
}

/** The places of one user: at least one. */
export type Sites = [LinkSite, ...LinkSite[]];
/** The places by their user. */
export function usersIn(sites: readonly LinkSite[]): Sites[] {
  const users = new Map<string, Sites>();
  for (const site of sites) {
    const key = site.other ?? site.file;
    const same = users.get(key);
    if (same) same.push(site);
    else users.set(key, [site]);
  }
  return [...users.values()];
}
/** The users nearest to `file` as rows, with their lines; `name` is what they
 * use there, or without it each of them is what is used. */
export function rowsOf(
  locations: GraphLocations,
  users: readonly Sites[],
  { file, name }: { file: string; name?: string },
  most: number,
): Use[] {
  const near = nearness(file);
  return users
    .toSorted(
      ([a], [b]) =>
        near(a.file) - near(b.file) ||
        compareText(a.file, b.file) ||
        a.start - b.start,
    )
    .slice(0, most)
    .map((sites) => {
      const [first] = sites;
      const byLine = new Map<string, UseSite>();
      for (const { kind, at, start, stop } of sites) {
        const range = { start, end: stop };
        const found = lineAt(locations, at, range, name ?? first.name);
        const site = { kind, file: at, ...found };
        const key = `${at}:${site.line}`;
        // One that calls it there may name it there as well.
        const same = byLine.get(key);
        if (!same || (kind === "calls" && same.kind !== "calls"))
          byLine.set(key, site);
      }
      return {
        id: first.other,
        name: first.other === null ? "" : shownName(first),
        kind: first.symbolKind,
        file: first.file,
        test: false,
        count: sites.length,
        lines: byLine.size,
        sites: [...byLine.values()].slice(0, SITES),
      };
    });
}

const NAME = "[\\p{L}\\p{N}_$]+";
const lastName = new RegExp(`${NAME}$`, "u"),
  firstName = new RegExp(`^${NAME}`, "u");
/** Where in the text that names a declaration its name is: the last one of
 * `store.open`, whatever the file calls it. What does not end in a name (a
 * whole `impl`, a call's result) has it somewhere, or begins with one. */
function nameIn(text: string, name: string): [from: number, to: number] {
  // A statement (`mod store;`) ends after it.
  const last = lastName.exec(text.replace(/\s*;$/, ""));
  if (last) return [last.index, last.index + last[0].length];
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1))
    if (
      name &&
      !lastName.test(text.slice(0, at)) &&
      !firstName.test(text.slice(at + name.length))
    )
      return [at, at + name.length];
  return [0, firstName.exec(text)?.[0].length ?? 0];
}

/** The line on which `name` is used: its number, its text, and the name in
 * it. A long line is cut around that. */
export function lineAt(
  locations: GraphLocations,
  file: string,
  range: { start: number; end: number },
  name: string,
) {
  const at = locate(locations, file, range);
  const source = locations.files.get(file)!.text;
  const [first, end] = nameIn(source.slice(range.start, range.end), name);
  const start = range.start + first;
  const { line } = first ? locate(locations, file, { start, end: start }) : at;
  const whole = lineRange(locations, file, line)!;
  const text = source.slice(whole.start, whole.end);
  const indent = text.length - text.trimStart().length;
  const from = start - whole.start - indent;
  const cut = from + WIDTH / 2 > WIDTH ? from - WIDTH / 2 : 0;
  // No half of a character at either end.
  const shown = text
    .trim()
    .slice(cut, cut + WIDTH)
    .replace(/^\p{Surrogate}|\p{Surrogate}$/gu, (half) =>
      " ".repeat(half.length),
    );
  const before = cut ? "…" : "";
  const begins = before.length + from - cut;
  return {
    line,
    text: before + shown,
    from: begins,
    to: begins + end - first,
  };
}

/** Whether a file is in a folder; "" is the project. */
export const isUnder = (file: string, folder: string): boolean =>
  !folder || file.startsWith(folder + "/");

/** 0 in the same file, then the fewer folders apart the nearer. */
function nearness(own: string) {
  const mine = own.split("/").slice(0, -1);
  return (file: string) => {
    if (file === own) return 0;
    const theirs = file.split("/").slice(0, -1);
    let shared = 0;
    while (shared < mine.length && mine[shared] === theirs[shared]) shared++;
    return 1 + mine.length + theirs.length - 2 * shared;
  };
}

/** Where the files are, one step below `under`, or below the folder that
 * holds them all. */
function foldersBelow(files: readonly string[], under: string) {
  let base = under ? under + "/" : "";
  for (;;) {
    const next = files[0]?.slice(base.length).split("/") ?? [];
    if (next.length < 2) break;
    const step = `${base}${next[0]}/`;
    if (!files.every((file) => file.startsWith(step))) break;
    base = step;
  }
  const count = new Map<string, number>();
  for (const file of files) {
    const [folder, inside] = file.slice(base.length).split("/");
    if (inside === undefined) continue;
    count.set(base + folder!, (count.get(base + folder!) ?? 0) + 1);
  }
  return [...count]
    .map(([path, users]) => ({ path, users }))
    .sort((a, b) => b.users - a.users || compareText(a.path, b.path))
    .slice(0, FOLDERS);
}
