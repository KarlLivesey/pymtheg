// SPDX-License-Identifier: MIT
/** The other plans of a repository: a folder of it can have one of its own
 * (`apps/shop/.pymtheg`), and none of them knows of the others. Whoever plans in
 * one is told where they are, and no more: nothing of them is read. */
import { existsSync, readdirSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { loadSourceFilter, walkEntry } from "../graph/source-filter.js";
import { workTreeRoot } from "../shared/git-folders.js";
import { designFolder } from "../storage/layout.js";

/** A plan is where there is a record. */
function hasPlan(folder: string): boolean {
  try {
    return readdirSync(join(folder, designFolder, "plan/records")).some(
      (name) => name.endsWith(".json"),
    );
  } catch {
    return false;
  }
}
/** The folders in one, but for other checkouts, and what is theirs. */
function foldersIn(folder: string): string[] {
  try {
    return readdirSync(folder, { withFileTypes: true })
      .filter((one) => one.isDirectory() && !one.name.startsWith("."))
      .map(({ name }) => join(folder, name))
      .filter((one) => !existsSync(join(one, ".git")));
  } catch {
    return [];
  }
}
/** The folders of the repository that have a plan, but `root`: the top, and
 * those at most two folders below it that its ignore rules do not leave out.
 * Git is not asked, so this holds for a project that is not trusted too. */
export function otherPlans(root: string): string[] {
  const own = resolve(root),
    top = workTreeRoot(own);
  if (!top) return [];
  const found = [
    top,
    ...foldersIn(top).flatMap((one) => [one, ...foldersIn(one)]),
  ].filter((one) => one !== own && hasPlan(one));
  if (!found.length) return [];
  const filter = loadSourceFilter(top);
  const isLeftOut = (folder: string) => {
    let path = "",
      ignored = false;
    return relative(top, folder)
      .split(sep)
      .some((name) => {
        path = path ? `${path}/${name}` : name;
        const said = walkEntry(filter, path, name, true, ignored);
        ({ ignored } = said);
        return said.skip;
      });
  };
  return found.filter((one) => one === top || !isLeftOut(one)).sort();
}

const mostNamed = 8;
/** They in one line, by the way to them from the folder one is in; empty where
 * there are none. */
export function otherPlansLine(root: string, from = process.cwd()): string {
  const ways = otherPlans(root).map(
    (one) => relative(from, one).split(sep).join("/") || ".",
  );
  if (!ways.length) return "";
  // A name can hold anything: only a plain one goes into a command.
  const isPlain = (way: string) =>
    /^[\p{L}\p{N}_.][\p{L}\p{N}_./-]*$/u.test(way);
  const names = ways
      .slice(0, mostNamed)
      .map((way) => (isPlain(way) ? way : JSON.stringify(way))),
    more = ways.length - names.length,
    one = ways.find(isPlain);
  return `Other plans in this repository: ${names.join(", ")}${more ? ` and ${more} more` : ""}.${one ? ` Read one: pymtheg plan status --root ${one}` : ""}`;
}
