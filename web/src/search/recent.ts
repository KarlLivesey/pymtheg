// SPDX-License-Identifier: MIT
// What was opened last in this browser, by its address and the name it had.
// Every place reports what it shows (usePlaces.ts), so a thing counts however
// one came to it.
import type { Address } from "../address";
import { basename } from "../app-helpers";
import { codeRow, designFileRow, documentRow, recordRow } from "./found-rows";
import type { FoundRow } from "./found-rows";

type Kept =
  | { of: "record"; id: string; name: string; kind: string }
  | { of: "document"; path: string; fragment?: string; name: string }
  | { of: "design"; path: string }
  | { of: "code"; file: string; id?: string; name: string; kind: string };

const most = 9;
const storageKey = "pymtheg.recent";
let kept: Kept[] | undefined;

const keyOf = (thing: Kept) => rowOf(thing).key;
function rowOf(thing: Kept): FoundRow {
  switch (thing.of) {
    case "record":
      return recordRow({ ...thing, status: "", text: "" });
    case "document":
      return documentRow({ ...thing, text: "" });
    case "design":
      return designFileRow(thing.path);
    case "code":
      return codeRow(thing);
  }
}

function read(): Kept[] {
  if (kept) return kept;
  try {
    const said = JSON.parse(sessionStorage.getItem(storageKey) ?? "[]") as
      | Kept[]
      | null;
    kept = Array.isArray(said) ? said.filter((thing) => keyOf(thing)) : [];
  } catch {
    // Refused or unreadable: it begins anew.
    kept = [];
  }
  return kept;
}
function keep(things: Kept[]) {
  kept = things.slice(0, most);
  try {
    sessionStorage.setItem(storageKey, JSON.stringify(kept));
  } catch {
    // It still holds until the page is left.
  }
}
function toFront(thing: Kept) {
  const key = keyOf(thing);
  keep([thing, ...read().filter((other) => keyOf(other) !== key)]);
}

/** The thing an address shows, if it is one thing. */
function shownBy(address: Address): Kept | undefined {
  const { view, record, doc, at, file } = address;
  if (view === "plan" && record?.startsWith("plan:"))
    return { of: "record", id: record, name: "", kind: "record" };
  if (view === "documents" && doc)
    return {
      of: "document",
      path: doc,
      name: basename(doc),
      ...(at ? { fragment: at } : {}),
    };
  if (view === "designs" && file) return { of: "design", path: file };
  if (view === "code" && address.graph === "file" && file)
    return {
      of: "code",
      file,
      name: file,
      kind: "file",
      ...(at ? { id: at } : {}),
    };
  return undefined;
}

/** What a place shows now. A thing opened from the search is known by name;
 * a section or declaration that is not counts as its document or file. */
export function noteShown(address: Address): void {
  const shown = shownBy(address);
  if (!shown) return;
  const known = read().find((thing) => keyOf(thing) === keyOf(shown));
  if (!known && shown.of === "document") delete shown.fragment;
  if (!known && shown.of === "code") delete shown.id;
  if (!known || known !== read()[0]) toFront(known ?? shown);
}

/** What was chosen in the search, with its name. */
export function noteOpened(row: FoundRow): void {
  const address = "address" in row.opens ? row.opens.address : undefined;
  const shown = address && shownBy(address);
  if (!shown) return;
  if (shown.of !== "design") shown.name = row.name;
  if (shown.of === "record" || shown.of === "code") shown.kind = row.word;
  toFront(shown);
}

/** The names records have now; one that is gone is left out. */
export function renameRecent(asked: readonly string[], now: FoundRow[]): void {
  const names = new Map(now.map((row) => ["plan:" + row.id, row]));
  keep(
    read().flatMap((thing) => {
      if (thing.of !== "record" || !asked.includes(thing.id)) return [thing];
      const row = names.get(thing.id);
      return row ? [{ ...thing, name: row.name, kind: row.word }] : [];
    }),
  );
}

export const recentRecords = (): string[] =>
  read().flatMap((thing) => (thing.of === "record" ? [thing.id] : []));

/** The things opened last, without the one that is shown. */
export function recentRows(here: Address): FoundRow[] {
  const shown = shownBy(here);
  const key = shown && keyOf(shown);
  return read()
    .map(rowOf)
    .filter((row) => row.key !== key)
    .slice(0, most - 1);
}
