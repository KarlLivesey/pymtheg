// SPDX-License-Identifier: MIT
// The columns beside a file or a folder of the code: who uses it, and what it
// uses. Names are read only of the files that are listed, so a file that the
// whole project uses costs a count and no more.
import {
  FILE_ITSELF,
  type Column,
  type FileTies,
  type FolderTies,
  type TiedName,
  type TiedPlace,
} from "../shared/code-ties.js";
import { shownName } from "../shared/symbol-names.js";
import { lineOf } from "../shared/lines.js";
import { compareText } from "../shared/order.js";
import type { SqliteGraphStore } from "../graph/store.js";
import * as graphStore from "../graph/store.js";
import { checkedPath } from "../graph/store-folders.js";
import {
  folderOpenCounts,
  folderPlaces,
  type FolderPlaceRow,
} from "../graph/folder-places.js";
import { uncertaintyReasons } from "../graph/target-lists.js";
import { isTestPath } from "../graph/test-paths.js";
import { linkHints } from "./code-graph-hints.js";
import {
  byPlace,
  fileSource,
  foldDeclarations,
  sourceLines,
  type SourceCache,
} from "./code-graph.js";

/** Files in a column, names of each, and declarations that join them. */
const FILES = 24,
  NAMES = 8,
  WITH = 5;
/** Files named where only a few are, and links listed that are not known. */
const FEW = 3,
  OPEN = 20;

export function fileTies(
  store: SqliteGraphStore,
  asked: string,
  cache?: SourceCache,
): FileTies {
  const path = checkedPath(asked);
  const { owner, visible } = foldDeclarations(
    graphStore.fileDeclarations(store, path).sort(byPlace),
  );
  const nameOf = new Map(visible.map((one) => [one.id, one.name]));
  const local = (id: string | null) => (id && owner.get(id)) || FILE_ITSELF;
  const column = (
    direction: graphStore.TieDirection,
    all: { path: string; links: number }[],
  ): Column => {
    const listed = all.slice(0, FILES);
    const names = namesByFile(
      graphStore.namedTies(
        store,
        path,
        direction,
        listed.map((file) => file.path),
      ),
      local,
      nameOf,
    );
    return {
      total: all.length,
      files: listed.map((file) => {
        const found = names.get(file.path) ?? [];
        return { ...file, names: found.slice(0, NAMES), total: found.length };
      }),
    };
  };
  const users = graphStore.tiedFiles(store, path, "in"),
    tests = users.filter((file) => isTestPath(file.path));
  const { counts, open, libraryNames } = graphStore.linksOutOfSight(
    store,
    path,
    OPEN,
  );
  const sum = (of: string, kind?: string) =>
    counts.reduce(
      (n, one) =>
        one.class === of && (!kind || one.kind === kind) ? n + one.links : n,
      0,
    );
  const starts = open.length ? sourceLines(fileSource(store, path, cache)) : [];
  const state = graphStore.fileState(store, path);
  return {
    path,
    exists: !!state,
    early: graphStore.atSyntaxLevel(store),
    usedBy: column(
      "in",
      users.filter((file) => !isTestPath(file.path)),
    ),
    tests: {
      total: tests.length,
      links: tests.reduce((n, file) => n + file.links, 0),
      files: tests.slice(0, FEW).map((file) => file.path),
    },
    uses: column("out", graphStore.tiedFiles(store, path, "out")),
    notKnown: {
      links: sum("unresolved"),
      calls: sum("unresolved", "calls"),
      first: open.map(({ source, name, kind, start, reason }) => ({
        id: local(source),
        within: nameOf.get(local(source)) ?? "",
        name,
        kind,
        line: lineOf(starts, start),
        reasons: uncertaintyReasons(reason),
      })),
    },
    libraries: {
      links: sum("library"),
      calls: sum("library", "calls"),
      names: libraryNames,
    },
    hints: linkHints(
      store,
      { type: "file", path },
      state?.module ?? null,
      counts,
      (offset) => lineOf(sourceLines(fileSource(store, path, cache)), offset),
    ),
  };
}

/** The other ends in each file, the most linked first, each once. */
function namesByFile(
  ties: readonly graphStore.NamedTie[],
  local: (id: string | null) => string,
  nameOf: ReadonlyMap<string, string>,
): Map<string, TiedName[]> {
  interface Gathered extends TiedName {
    joined: Map<string, TiedName["with"][number]>;
    one: boolean;
  }
  const files = new Map<string, Map<string | null, Gathered>>();
  for (const tie of ties) {
    const names: Map<string | null, Gathered> =
      files.get(tie.file) ?? new Map<string | null, Gathered>();
    files.set(tie.file, names);
    let name = names.get(tie.other);
    if (!name)
      names.set(
        tie.other,
        (name = {
          id: tie.other,
          name: tie.other === null ? "" : shownName(tie),
          kind: tie.symbolKind,
          links: 0,
          with: [],
          withTotal: 0,
          joined: new Map(),
          one: false,
        }),
      );
    name.links += tie.links;
    name.one ||= tie.class === "resolved";
    const id = local(tie.own),
      key = `${tie.kind} ${id}`;
    const same = name.joined.get(key);
    if (same) same.links += tie.links;
    else
      name.joined.set(key, {
        id,
        name: nameOf.get(id) ?? "",
        kind: tie.kind,
        links: tie.links,
      });
  }
  return new Map(
    [...files].map(([file, names]) => [
      file,
      [...names.values()]
        // That a file imports what is used in it is nothing to say of its own.
        .filter(
          ({ id, joined }) =>
            id !== null ||
            names.size === 1 ||
            [...joined.values()].some(({ kind }) => kind !== "imports"),
        )
        .sort((a, b) => b.links - a.links || compareText(a.name, b.name))
        .map(({ joined, one, ...name }) => ({
          ...name,
          with: [...joined.values()]
            .sort((a, b) => b.links - a.links)
            .slice(0, WITH),
          withTotal: joined.size,
          ...(one ? {} : { several: true as const }),
        })),
    ]),
  );
}

export function folderTies(store: SqliteGraphStore, asked: string): FolderTies {
  const dir = checkedPath(asked),
    rollup = graphStore.currentRollup(store);
  const tests = { total: 0, links: 0, files: [] as string[] };
  const users = placesOf(
    folderPlaces(rollup, dir, "in", store.readCheckpoint),
    tests,
  );
  const open = folderOpenCounts(rollup, dir);
  const of = (from: string) => open.filter((row) => row.class === from);
  const sum = (rows: typeof open) => ({
    links: rows.reduce((n, row) => n + row.links, 0),
    calls: rows.reduce(
      (n, row) => n + (row.kind === "calls" ? row.links : 0),
      0,
    ),
  });
  const notKnown = of("unresolved");
  const least = mostLinked();
  for (const row of notKnown) least.add(row.child, row.links);
  return {
    dir,
    early: graphStore.atSyntaxLevel(store),
    usedBy: users,
    tests,
    uses: placesOf(folderPlaces(rollup, dir, "out", store.readCheckpoint)),
    notKnown: { ...sum(notKnown), with: least.first() },
    libraries: sum(of("library")),
  };
}

type Counted = [name: string, links: number];
const mostFirst = ([a, x]: Counted, [b, y]: Counted) =>
  y - x || compareText(a, b);
/** Counts names that come sorted, and holds only the few most linked. */
function countSorted() {
  let total = 0,
    now: Counted | undefined;
  const first: Counted[] = [];
  const end = () => {
    if (!now) return;
    total++;
    first.push(now);
    first.sort(mostFirst);
    if (first.length > FEW) first.pop();
    now = undefined;
  };
  return {
    add(name: string, links: number) {
      if (now?.[0] !== name) {
        end();
        now = [name, 0];
      }
      now[1] += links;
    },
    counted() {
      end();
      return { total, files: first.map(([name]) => name) };
    },
  };
}
/** Counts a folder's own entries, which come in any order. */
function mostLinked() {
  const counts = new Map<string, number>();
  return {
    add: (name: string, links: number) =>
      counts.set(name, (counts.get(name) ?? 0) + links),
    total: () => counts.size,
    first: () =>
      [...counts]
        .sort(mostFirst)
        .slice(0, FEW)
        .map(([name]) => name),
  };
}

/** Rows come by place, then by file: of one place at a time a count is held,
 * and as many names as are shown. Test code is told apart where `tests` is
 * given. */
function placesOf(
  rows: Iterable<FolderPlaceRow>,
  tests?: FolderTies["tests"],
): FolderTies["uses"] {
  const places: TiedPlace[] = [];
  let total = 0;
  let place = "",
    links = 0,
    files = countSorted(),
    joined = mostLinked();
  const inTests = countSorted();
  const end = () => {
    if (!links) return;
    total++;
    places.push({
      path: place,
      links,
      ...files.counted(),
      with: joined.first(),
      withTotal: joined.total(),
    });
    places.sort((a, b) => b.links - a.links || compareText(a.path, b.path));
    if (places.length > FILES) places.pop();
  };
  for (const row of rows) {
    if (tests && isTestPath(row.file)) {
      tests.links += row.links;
      inTests.add(row.file, row.links);
      continue;
    }
    if (row.place !== place) {
      end();
      place = row.place;
      links = 0;
      files = countSorted();
      joined = mostLinked();
    }
    links += row.links;
    files.add(row.file, row.links);
    joined.add(row.child, row.links);
  }
  end();
  if (tests) {
    Object.assign(tests, inTests.counted());
  }
  return { places, total };
}
