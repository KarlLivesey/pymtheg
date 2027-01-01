// SPDX-License-Identifier: MIT
// One line of the search over everything, whatever it is of, and how the
// answers of the server become lines.
import type {
  FoundCode,
  FoundDeclaration,
  FoundDocument,
  FoundOf,
  FoundRecord,
  SearchedKind,
} from "../../../src/shared/search-found";
import type { Findable } from "../../../src/shared/search-match";
import type { Address } from "../address";
import { basename } from "../app-helpers";
import {
  shownDesignState,
  type ShownState,
  type StandFacts,
} from "../ui/state";

export type RowKind = SearchedKind | "commands";

/** What choosing a line does. */
export type Opens =
  | { address: Address }
  | { file: string; start: number }
  | { run: () => void };

export interface FoundRow extends Findable {
  /** The same thing has the same key, wherever the line comes from. */
  key: string;
  kind: RowKind;
  /** What is shown for its path: that from where one looks, or its place. */
  where?: string;
  /** What it is, in a word: requirement, section, function. */
  word: string;
  id?: string;
  name: string;
  state?: ShownState;
  /** Of a record, by what it is said whether it waits for whoever looks. */
  stands?: StandFacts;
  opens: Opens;
  /** The keys that do the same. */
  keys?: string | undefined;
  /** A parameter, a field: after what holds it. */
  part?: boolean;
  /** Only the note of the declaration matched. */
  byNote?: boolean;
  /** What was typed is its name with the path to it, or its ticket. */
  exact?: boolean;
  /** Found at the place that was typed: these stay in the order they have. */
  byPlace?: true;
  /** Nothing is called what was typed: this is called nearly so. */
  similar?: true;
  /** It leads on from the answers: Enter pressed before them does not mean
   * it. */
  leads?: boolean;
  /** The words the server found it for, which it knows by more than the line
   * says. */
  foundFor?: string;
}

const words: Record<string, string> = { op: "operation" };
const wordOf = (kind: string) => words[kind] ?? kind.replace(/[-_]/g, " ");

export function recordRow({
  id,
  name,
  kind,
  status,
  drift,
  waitsForAnswers,
  text,
  ticket,
  exact,
}: FoundRecord): FoundRow {
  const short = id.replace(/^plan:/, "");
  return {
    key: "record " + id,
    kind: "records",
    word: wordOf(kind),
    id: short,
    name: name || short,
    names: [short, name, `${short} ${name}`],
    // The beginning of a ticket comes after what is called so itself.
    ...(ticket ? { path: ticket } : {}),
    ...(exact ? { exact } : {}),
    text: ticket ? `Ticket ${ticket}` : text,
    ...(!status
      ? {}
      : id.startsWith("plan:")
        ? { stands: { state: status, kind, drift, waitsForAnswers } }
        : { state: shownDesignState(status) }),
    opens: { address: { view: "plan", record: id } },
  };
}

export function documentRow({
  path,
  name,
  fragment,
  text,
}: FoundDocument): FoundRow {
  return {
    key: `document ${path}#${fragment ?? ""}`,
    kind: "documents",
    word: fragment === undefined ? "document" : "section",
    name,
    names: fragment === undefined ? [name, path] : [name],
    path,
    text,
    opens: {
      address: {
        view: "documents",
        doc: path,
        ...(fragment === undefined ? {} : { at: fragment }),
      },
    },
  };
}

export const designFileRow = (path: string): FoundRow => ({
  key: "design " + path,
  kind: "designs",
  word: "design",
  name: basename(path),
  names: [basename(path), path, basename(path).replace(/\.pym$/, "")],
  path,
  opens: { address: { view: "designs", file: path } },
});

export const declarationRow = ({
  name,
  kind,
  file,
  signature,
  start,
}: FoundDeclaration): FoundRow => ({
  key: `design ${file}#${name}`,
  kind: "designs",
  word: wordOf(kind),
  name,
  names: [name],
  path: file,
  // Only what the line does not say already.
  text: signature.replace(`${kind} ${name}`, "").trim(),
  opens: { file, start },
});

const parts = new Set([
  "parameter",
  "property",
  "field",
  "variable",
  "variant",
  "getter",
  "setter",
]);
export function codeRow({
  id,
  name,
  kind,
  file,
  text,
  exact,
  similar,
  at,
  notRead,
  byPlace,
}: FoundCode): FoundRow {
  const last = name.split(/[.:›#\s]+/).at(-1)!;
  return {
    key: `code ${file}#${id ?? ""}`,
    kind: "code",
    word: wordOf(kind),
    name: id ? name : basename(file),
    names: id ? [name, last] : [basename(file), file],
    path: file,
    ...(at ? { where: at } : {}),
    ...(text ? { text, byNote: true } : {}),
    ...(exact ? { exact } : {}),
    ...(byPlace ? { byPlace } : {}),
    ...(similar ? { similar } : {}),
    part: parts.has(kind),
    opens: {
      address: {
        view: "code",
        graph: "file",
        file,
        ...(id ? { at: id, selected: id } : {}),
        // What kept it from being read is said of the file itself.
        ...(notRead ? { selected: "@file" } : {}),
      },
    },
  };
}

type RowMakers = {
  [Kind in SearchedKind]: (item: FoundOf[Kind]["items"][number]) => FoundRow;
};
const makers: RowMakers = {
  records: recordRow,
  documents: documentRow,
  designs: declarationRow,
  code: codeRow,
};
export const rowsOf = <Kind extends SearchedKind>(
  kind: Kind,
  found: FoundOf[Kind],
  words: readonly string[],
  /** The folder or file of the code that is looked in: paths are said from
   * there. */
  from = "",
): FoundRow[] =>
  (found.items as FoundOf[Kind]["items"][number][]).map((item) => {
    const row = makers[kind](item),
      { path = "", where = pathFrom(from, path) } = row;
    return { ...row, where, foundFor: words.join(" ") };
  });
const pathFrom = (from: string, path: string) =>
  path === from
    ? ""
    : from && path.startsWith(from + "/")
      ? path.slice(from.length + 1)
      : path;

/** Something to do, found by what it is called and by `also`. */
export const commandRow = (
  name: string,
  run: () => void,
  more: { keys?: string; also?: readonly string[] } = {},
): FoundRow => ({
  key: "command " + name,
  kind: "commands",
  word: "command",
  name,
  names: [name, ...(more.also ?? [])],
  keys: more.keys,
  opens: { run },
});
