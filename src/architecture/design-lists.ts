// SPDX-License-Identifier: MIT
/** The lists Pymtheg keeps of the documents of a design (which headings have
 * which identity, which import a document came from), when a design changed in
 * two places is put together (design-together.ts). They follow from the
 * documents, so nobody is asked about them: what is said of a document is that
 * of the side its text is from, and what is said of anything else is that of
 * the side that changed it. */
import { type Side } from "./design-belongs.js";
import { headingRegistryPath } from "./headings.js";
import { sourceRegistryPath } from "./import-merge.js";

type Json = Record<string, unknown>;
type Sides<T> = { was: T; saved: T; files: T };

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
/** The file that holds a list, as the design folder names it. */
const lists: Record<
  string,
  (sides: Sides<Json>, sideOf: DocumentSide) => Json
> = {
  ["documents/" + headingRegistryPath]: headingList,
  ["documents/" + sourceRegistryPath]: sourceList,
};
export const isList = (path: string) => Object.hasOwn(lists, path);

/** Which side the text of a document is from, by its path in the design;
 * undefined where both have it, null where it is gone. */
export type DocumentSide = (document: string) => Side | null | undefined;

/** The list at `path` with the entries of both. */
export function mergeList(
  path: string,
  texts: { was: string | undefined; saved: string; files: string },
  sideOf: DocumentSide,
): string {
  const read = (text: string | undefined) =>
    (text === undefined ? {} : JSON.parse(text)) as Json;
  const files = read(texts.files);
  const merged = lists[path]!(
    { was: read(texts.was), saved: read(texts.saved), files },
    sideOf,
  );
  // As the files have it, so that no more changes there than has to.
  const names = new Set([...Object.keys(files), ...Object.keys(merged)]);
  const ordered = [...names]
    .filter((name) => Object.hasOwn(merged, name))
    .map((name) => [name, merged[name]] as const);
  return (
    JSON.stringify(Object.fromEntries(ordered), null, 2) +
    /\n?$/.exec(texts.files)![0]
  );
}

const listOf = (from: Json, field: string) =>
  (Array.isArray(from[field]) ? from[field] : []) as Json[];
const of = <T, U>(sides: Sides<T>, get: (side: T) => U): Sides<U> => ({
  was: get(sides.was),
  saved: get(sides.saved),
  files: get(sides.files),
});

/** A value one of them changed: that; the files' where both did. */
const changedOne = <T>({ was, saved, files }: Sides<T>) =>
  same(files, was) ? saved : files;

/** The entries of both, each by its key, in the files' order with those only
 * the store has after them. `merge` decides between two that differ. */
function entries<T>(
  sides: Sides<readonly T[]>,
  key: (entry: T) => string,
  merge: (entry: Sides<T | undefined>, key: string) => T | undefined,
): T[] {
  const maps = of(
    sides,
    (list) => new Map(list.map((entry) => [key(entry), entry])),
  );
  return [...new Set([...maps.files.keys(), ...maps.saved.keys()])].flatMap(
    (name) =>
      merge(
        of(maps, (map) => map.get(name)),
        name,
      ) ?? [],
  );
}

/** The fields of an object, each from the side that changed it. */
function fields(sides: Sides<Json>, except: readonly string[]): Json {
  const merged: Json = {};
  for (const name of new Set([
    ...Object.keys(sides.files),
    ...Object.keys(sides.saved),
  ])) {
    if (except.includes(name)) continue;
    const value = changedOne(of(sides, (side) => side[name]));
    if (value !== undefined) merged[name] = value;
  }
  return merged;
}

/** What is said of a document: by the side its text is from. */
const ofDocument =
  (sideOf: DocumentSide) =>
  (entry: Sides<Json | undefined>, document: string) => {
    const side = sideOf(document);
    return side ? entry[side] : changedOne(entry);
  };
const pathOf = (entry: Json) => String(entry.path);

function headingList(sides: Sides<Json>, sideOf: DocumentSide): Json {
  const both = (field: string) =>
    entries(
      of(sides, (side) => listOf(side, field)),
      (entry) => JSON.stringify(entry),
      changedOne,
    );
  const merged: Json = {
    ...fields(sides, ["documents", "moveWarnings", "moveCandidates"]),
    documents: entries(
      of(sides, (side) => listOf(side, "documents")),
      pathOf,
      ofDocument(sideOf),
    ),
  };
  for (const field of ["moveWarnings", "moveCandidates"])
    if (sides.saved[field] ?? sides.files[field]) merged[field] = both(field);
  return merged;
}

function sourceList(sides: Sides<Json>, sideOf: DocumentSide): Json {
  const documents = (of_: Sides<Json>) =>
    entries(
      of(of_, (side) => listOf(side, "documents")),
      pathOf,
      ofDocument(sideOf),
    );
  return {
    ...fields(sides, ["sources", "nativeDocuments", "divergedDocuments"]),
    sources: entries(
      of(sides, (side) => listOf(side, "sources")),
      ({ id }) => String(id),
      (source) => {
        const { saved, files } = source;
        if (!saved || !files) return changedOne(source);
        const both = { was: source.was ?? {}, saved, files };
        return { ...fields(both, ["documents"]), documents: documents(both) };
      },
    ),
    nativeDocuments: entries(
      of(sides, (side) => (side.nativeDocuments ?? []) as string[]),
      (path) => path,
      changedOne,
    ),
    divergedDocuments: entries(
      of(sides, (side) => listOf(side, "divergedDocuments")),
      pathOf,
      ofDocument(sideOf),
    ),
  };
}
