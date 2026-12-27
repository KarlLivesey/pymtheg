// SPDX-License-Identifier: MIT
/** What reached the main branch, from the project's own Git: its first-parent
 * line, on which a merge is one change and so is a commit made on it. Offline,
 * and no host is known. Git is started here: for a trusted folder only. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  commonDirectory,
  gitDirectoryOf,
  workTreeRoot,
} from "./git-folders.js";
import { safeGit } from "./safe-git.js";

export interface MainChange {
  at: string;
  title: string;
  isMerge: boolean;
  /** As its message has it: `#214`. */
  number?: string;
}
export interface MainChanges {
  /** The branch's own name. */
  branch: string;
  /** When each change since the time asked for came, the newest first. */
  times: string[];
  /** The newest changes, however old they are. */
  latest: MainChange[];
  /** Before this the history is not here (a shallow clone). */
  knownFrom?: string;
}

const LIMIT = 16 * 1024 * 1024;
/** Between the fields of a line, and after it. */
const FIELD = "\x1f",
  END = "\x1e";
const usual = ["main", "master"];

async function git(root: string, args: string[], signal?: AbortSignal) {
  const done = await safeGit(args, {
    cwd: root,
    timeoutMs: 20_000,
    maxBytes: LIMIT,
    ...(signal ? { signal } : {}),
  });
  return done?.kind === "exited" && done.code === 0 ? done.stdout : undefined;
}

/** The branch the project calls its main one: what a remote has as its
 * default, as last fetched, else `main` or `master`, else the one that is
 * checked out. Of the remote's and one's own the one that has the other. It
 * has no `ref` before the first commit. */
async function mainBranch(root: string, signal?: AbortSignal) {
  const refs = await git(
    root,
    [
      "for-each-ref",
      "--format=%(refname)%1f%(symref)%1f%(objectname)",
      "refs/remotes",
      "refs/heads",
    ],
    signal,
  );
  if (refs === undefined) return undefined;
  const all = refs
    .split("\n")
    .filter(Boolean)
    .map(
      (line) =>
        line.split(FIELD) as [name: string, leadsTo: string, commit: string],
    );
  const names = new Map(all.map(([name, , commit]) => [name, commit]));
  const remote = all.find(
    ([name, leadsTo]) =>
      /^refs\/remotes\/[^/]+\/HEAD$/.test(name) && names.has(leadsTo),
  )?.[1];
  const name = remote
    ? remote.replace(/^refs\/remotes\/[^/]+\//, "")
    : usual.find((one) => names.has(`refs/heads/${one}`));
  if (name === undefined) {
    const head = await git(
      root,
      ["symbolic-ref", "-q", "--short", "HEAD"],
      signal,
    );
    return {
      ref: all.length ? "HEAD" : undefined,
      name: head?.trim() || "HEAD",
    };
  }
  const own = `refs/heads/${name}`;
  if (!remote) return { ref: own, name, commit: names.get(own) };
  const isAhead =
    names.has(own) &&
    (await git(root, ["merge-base", "--is-ancestor", remote, own], signal)) !==
      undefined;
  const ref = isAhead ? own : remote;
  return { ref, name, commit: names.get(ref) };
}

const isoOf = (seconds: number) => new Date(seconds * 1000).toISOString();
/** A merge says in its text what it brings; its subject says which branch. */
function changeOf(line: string): MainChange {
  const [at = "", parents = "", subject = "", body = ""] = line.split(FIELD);
  const isMerge = parents.includes(" "),
    said = isMerge ? body.split("\n").find((one) => one.trim()) : undefined,
    number = /#\d+\b/.exec(subject)?.[0];
  return {
    at: isoOf(Number(at)),
    title: (said ?? subject.replace(/\s*\(#\d+\)$/, "")).trim().slice(0, 300),
    isMerge,
    ...(number ? { number } : {}),
  };
}

/** What was read, for Home that asks once a minute. */
const kept = new Map<string, MainChanges>();
const keptMost = 8;
/** The changes since `from`, and the newest `most`. Undefined where there is
 * no Git, or it gave no answer. */
export async function changesToMain(
  root: string,
  from: string,
  most: number,
  signal?: AbortSignal,
  /** How many commits Git is asked for at once: a command has a longest
   * length, on Windows some 800 of them. */
  atOnce = 200,
): Promise<MainChanges | undefined> {
  const tree = workTreeRoot(root),
    folder = tree && gitDirectoryOf(tree);
  if (!folder) return undefined;
  const main = await mainBranch(root, signal);
  if (!main) return undefined;
  const { ref, name: branch, commit: at } = main;
  if (!ref) return { branch, times: [], latest: [] };
  const shallow = join(commonDirectory(folder), "shallow"),
    cutText = existsSync(shallow) ? readFileSync(shallow, "utf8") : "";
  // The same as long as the branch is where it was.
  const key = at && [folder, ref, at, from, most, cutText].join("\n"),
    known = key ? kept.get(key) : undefined;
  if (known) return known;
  // The whole line, once: a history made anew can have an older time between
  // newer ones, so where to stop is not known before.
  const line = await git(
    root,
    ["log", at ?? ref, "--first-parent", "--format=%ct %H", "--"],
    signal,
  );
  if (line === undefined) return undefined;
  // As numbers: a long line is read in one go, with others waiting.
  const all = line
    .split("\n")
    .filter(Boolean)
    .map((one) => {
      const gap = one.indexOf(" ");
      return { at: Number(one.slice(0, gap)), commit: one.slice(gap + 1) };
    });
  const newestFirst = all.toSorted((a, b) => b.at - a.at),
    shown = newestFirst.slice(0, most).map(({ commit }) => commit);
  const latest: MainChange[] = [];
  while (latest.length < shown.length) {
    const said = await git(
      root,
      [
        "log",
        "--no-walk=unsorted",
        `--format=%ct${FIELD}%P${FIELD}%s${FIELD}%b${END}`,
        ...shown.slice(latest.length, latest.length + atOnce),
        "--",
      ],
      signal,
    );
    const read = said?.split(END).filter((one) => one.trim());
    if (!read?.length) return undefined;
    latest.push(...read.map((one) => changeOf(one.trimStart())));
  }
  const cuts = cutText.split("\n").filter(Boolean);
  const cut = cuts.length
    ? all.find(({ commit }) => cuts.includes(commit))
    : undefined;
  const cutAt = cut && isoOf(cut.at),
    begins = Date.parse(from) / 1000,
    older = newestFirst.findIndex(({ at }) => at < begins);
  const found: MainChanges = {
    branch,
    times: newestFirst
      .slice(0, older < 0 ? undefined : older)
      .map(({ at }) => isoOf(at)),
    latest,
    ...(cutAt && cutAt >= from ? { knownFrom: cutAt } : {}),
  };
  if (key) {
    kept.set(key, found);
    if (kept.size > keptMost) kept.delete(kept.keys().next().value!);
  }
  return found;
}
