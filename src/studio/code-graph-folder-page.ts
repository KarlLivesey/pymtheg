// SPDX-License-Identifier: MIT
// What a folder's page says of its code: each entry with the first sentence of
// its comment, the names in it that others use, and who uses it. Files are
// read as they come, sorted by what they lead to: of one entry at a time its
// users are held, and the few files that are used most.
import type {
  CodeOfFolder,
  FolderOrder,
  NotRead,
} from "../shared/code-folder.js";
import { FOLDER_PAGE_SIZE } from "../shared/graph-pages.js";
import { compareText } from "../shared/order.js";
import {
  checkedPath,
  folderBounds,
  folderChildren,
  folderRange,
} from "../graph/store-folders.js";
import type { SqliteGraphStore } from "../graph/store.js";
import * as graphStore from "../graph/store.js";
import type { FileDeclaration } from "../graph/store-view.js";
import { isTestPath } from "../graph/test-paths.js";
import { byPlace } from "./code-graph.js";
import { firstWithChoice, folderNode } from "./code-graph-folders.js";

const NAMES = 4,
  USERS = 6,
  /** Files of a folder whose names are looked at: those used most. */
  FILES = 12;
const longestNote = 240;
const notWhole: ReadonlySet<string> = new Set(["failed", "partial"]);

type Entry = CodeOfFolder["entries"][number];

export function codeOfFolder(
  store: SqliteGraphStore,
  asked: { under: string; offset: number; order: FolderOrder },
): CodeOfFolder {
  const rollup = graphStore.currentRollup(store),
    dir = firstWithChoice(rollup, checkedPath(asked.under));
  const { children, total } = folderChildren(rollup, dir, FOLDER_PAGE_SIZE, {
    offset: asked.offset,
    byName: asked.order === "name",
  });
  const { files, folders } = holds(rollup, dir);
  const uses = usesOfEntries(store, dir, new Set(children.map(({ id }) => id)));
  return {
    dir,
    topmost: dir === firstWithChoice(rollup, ""),
    files,
    folders,
    total,
    early: graphStore.atSyntaxLevel(store),
    notRead: graphStore.problemFilesUnder(store, dir),
    entries: children.map((child): Entry => {
      const { id, path, type, files, symbols } = folderNode(dir, child);
      const { places, most } = uses.get(id) ?? { places: [], most: [] };
      const at = (dir && dir + "/") + id,
        // Without the one that stands for the file itself.
        own = type === "file" ? graphStore.fileDeclarations(store, at) : null;
      return {
        id,
        path,
        type,
        files,
        symbols: own?.length ?? symbols,
        ...(own && notWhole.has(graphStore.fileState(store, at)?.status ?? "")
          ? { isPartly: true as const }
          : {}),
        note: noteOf(store, path, type),
        ...namesOf(store, at, own, most),
        usedBy: places.slice(0, USERS).map((path) => ({ path })),
        usedByTotal: places.length,
      };
    }),
  };
}
/** At most as many as a folder's page has rows. */
export function notReadUnder(store: SqliteGraphStore, asked: string): NotRead {
  const dir = checkedPath(asked);
  return {
    total: graphStore.problemFilesUnder(store, dir),
    files: graphStore
      .problemsUnder(store, dir, FOLDER_PAGE_SIZE)
      .map(({ path, status, said }) => ({
        path,
        isFailed: status === "failed",
        said,
      })),
  };
}
type Rollup = ReturnType<typeof graphStore.currentRollup>;
const filesOf = ({ files }: Rollup) => files ?? "graph_rollup_files";
const pairsOf = ({ pairs }: Rollup) => pairs ?? "graph_rollup_pairs";

function holds(rollup: Rollup, dir: string) {
  const { values, inside, childOf } = folderBounds(dir);
  const isOwn = `path=${dir ? ":prefix||" : ""}${childOf("path")}`;
  const row = rollup.db
    .prepare(
      `SELECT count(*) AS files,count(DISTINCT CASE WHEN ${isOwn} THEN NULL ELSE ${childOf("path")} END) AS folders
       FROM ${filesOf(rollup)} WHERE ${inside("path")}`,
    )
    .get(values)!;
  return { files: Number(row.files), folders: Number(row.folders) };
}

interface Used {
  /** Who uses it, the most links first. */
  places: string[];
  /** Its own files that are used most from outside it. */
  most: string[];
}
type Counted = [path: string, links: number];
const mostFirst = ([a, x]: Counted, [b, y]: Counted) =>
  y - x || compareText(a, b);

/** Who uses each of these entries of a folder, tests not counted. The files of an entry
 * come one after the other. */
function usesOfEntries(
  store: SqliteGraphStore,
  dir: string,
  entries: ReadonlySet<string>,
) {
  const rollup = graphStore.currentRollup(store),
    prefix = dir && dir + "/";
  const { values, inside, childOf } = folderBounds(dir);
  const found = new Map<string, Used>();
  let entry = "",
    file = "",
    links = 0,
    places = new Map<string, number>(),
    most: Counted[] = [];
  const endFile = () => {
    if (!links) return;
    most.push([file, links]);
    most.sort(mostFirst);
    if (most.length > FILES) most.pop();
    links = 0;
  };
  const endEntry = () => {
    endFile();
    if (places.size)
      found.set(entry, {
        places: [...places].sort(mostFirst).map(([path]) => path),
        most: most.map(([path]) => path),
      });
    places = new Map();
    most = [];
  };
  const rows = rollup.db.prepare(
    `SELECT dst,src,sum(n) AS links,${childOf("dst")} AS child FROM ${pairsOf(rollup)}
     WHERE dst IS NOT NULL AND src<>dst AND ${inside("dst")} GROUP BY 1,2 ORDER BY 1,2`,
  );
  rows.setReturnArrays(true);
  for (const row of rows.iterate(values)) {
    store.readCheckpoint?.();
    const [to, from, count, child] = row as unknown as [
      string,
      string,
      number,
      string,
    ];
    if (!entries.has(child) || isIn(from, prefix + child) || isTestPath(from))
      continue;
    if (child !== entry) {
      endEntry();
      entry = child;
    }
    if (to !== file) {
      endFile();
      file = to;
    }
    links += count;
    const place = placeFrom(prefix + child, from);
    places.set(place, (places.get(place) ?? 0) + count);
  }
  endEntry();
  return found;
}
const isIn = (path: string, entry: string) =>
  path === entry || path.startsWith(entry + "/");
/** Where a file is, as seen from `entry`: the outermost folder or file that
 * does not hold both (folder-places.ts says the same of one folder). */
function placeFrom(entry: string, file: string) {
  const own = entry.split("/"),
    steps = file.split("/");
  let shared = 0;
  while (shared < own.length - 1 && own[shared] === steps[shared]) shared++;
  return steps.slice(0, shared + 1).join("/");
}

/** The names an entry is known by outside; of one that nobody uses its own
 * first ones. */
function namesOf(
  store: SqliteGraphStore,
  entry: string,
  /** What is declared in it, of a file. */
  own: readonly FileDeclaration[] | null,
  files: readonly string[],
): Pick<Entry, "names" | "namesTotal"> {
  const stem = entry.slice(entry.lastIndexOf("/") + 1).replace(/\.[^.]*$/, "");
  const says = (name: string) => !/[/.]/.test(name) && !(own && name === stem);
  const used = new Map<string, number>();
  for (const file of files)
    for (const { name, file: from, links } of graphStore.usedDeclarations(
      store,
      file,
    ))
      if (says(name) && !isIn(from, entry) && !isTestPath(from))
        used.set(name, (used.get(name) ?? 0) + links);
  const firstOf = (all: readonly FileDeclaration[]) =>
    all
      .filter(
        ({ name, identity, kind, scoped }) =>
          identity === name && !scoped && kind !== "module" && says(name),
      )
      .toSorted(byPlace)
      .map(({ name }) => name);
  const names = new Set([...used].sort(mostFirst).map(([name]) => name));
  if (!names.size && own) for (const name of firstOf(own)) names.add(name);
  // Of a folder that nobody uses the first files are looked at.
  if (!names.size && !own)
    for (const file of firstFiles(store, entry)) {
      for (const name of firstOf(graphStore.fileDeclarations(store, file)))
        names.add(name);
      if (names.size >= NAMES) break;
    }
  return {
    names: [...names].slice(0, NAMES),
    namesTotal: own ? names.size : null,
  };
}
function firstFiles(store: SqliteGraphStore, dir: string): string[] {
  const rollup = graphStore.currentRollup(store);
  const { prefix, end } = folderRange(dir);
  return rollup.db
    .prepare(
      `SELECT path FROM ${filesOf(rollup)} WHERE path>=:prefix AND path<:end ORDER BY path LIMIT ${FILES}`,
    )
    .all({ prefix, end })
    .map((row) => row.path as string);
}

/** The first sentence an entry says of itself: a file in the comment it
 * begins with, a folder in that of the file its language has for this. */
function noteOf(
  store: SqliteGraphStore,
  path: string,
  type: Entry["type"],
): string | null {
  for (const file of type === "file" ? [path] : speakersFor(store, path)) {
    const note = graphStore.fileNote(store, file);
    if (note) return firstSentence(note);
  }
  return null;
}
/** The files that speak for a folder: the module file in Rust, also beside it
 * and in a crate's `src`, the index file in TypeScript and JavaScript, and in
 * Go every file of the package. */
function* speakersFor(store: SqliteGraphStore, dir: string) {
  for (const name of ["mod", "lib", "main", "src/lib", "src/main"])
    yield `${dir}/${name}.rs`;
  yield `${dir}.rs`;
  for (const end of ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"])
    yield `${dir}/index.${end}`;
  const rollup = graphStore.currentRollup(store);
  const { values, inside } = folderBounds(dir);
  const { prefix, end } = values as Record<string, string>;
  for (const row of rollup.db
    .prepare(
      `SELECT path FROM ${filesOf(rollup)} WHERE ${inside("path")} AND path LIKE '%.go' AND path NOT LIKE '%\\_test.go' ESCAPE '\\' AND instr(substr(path,length(:prefix)+1),'/')=0 ORDER BY path`,
    )
    .all({ prefix: prefix!, end: end! }))
    yield row.path as string;
}
function firstSentence(note: string) {
  const [paragraph = ""] = note.trim().split(/\n\s*\n/);
  const text = paragraph.replace(/\s+/g, " ").trim();
  const [first = text] = /^.+?[.!?](?=\s+[^\p{Ll}\s]|$)/u.exec(text) ?? [];
  return first.length > longestNote
    ? first.slice(0, longestNote).replace(/\s+\S*$/, "") + " …"
    : first;
}
