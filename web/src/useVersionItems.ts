// SPDX-License-Identifier: MIT
import { useState } from "react";
import { usePanelRead } from "./usePanelRead";

export interface VersionItem {
  item: string;
  title: string;
  kind: string;
  group: string;
  state: string;
  /** The word it is shown with, where that is another. */
  status?: string;
  /** In the open version: its code and the plan have come apart since. */
  drift?: true;
  /** The questions it cannot be built before, whoever is to answer them. */
  waitsForAnswers?: string[];
  reason?: string;
  /** The stored entry as shown; sent back with a drop, carry or replan. */
  entry?: string;
  /** Linked already when planned, and that code has not changed since. */
  unchangedSincePlanned?: true;
  links: { id: string; state: string; identity: string; path: string }[];
  builtThrough?: {
    item: string;
    title: string;
    links: { identity: string; path: string }[];
  }[];
  /** Not built yet: the parts (clauses) it still waits on. */
  missingParts?: {
    item: string;
    kind: string;
    title: string;
    state: string;
  }[];
  missingPartsTotal?: number;
  /** Only all its live parts build it. */
  requires?: "parts";
}

export interface VersionPage {
  id: string;
  status: "open" | "finished";
  entriesDigest: string;
  filterDigest?: string;
  itemsTotal: number;
  items: VersionItem[];
  nextOffset: number | null;
  /** Whether their code fits, and what they wait for, is not known yet. */
  isStateToCome?: true;
}
type Stands = ReadonlyMap<
  string,
  Pick<VersionItem, "drift" | "waitsForAnswers">
>;
const standsOf = ({ items }: VersionPage): Stands =>
  new Map(
    items.map(({ item, drift, waitsForAnswers }) => [
      item,
      { ...(drift && { drift }), ...(waitsForAnswers && { waitsForAnswers }) },
    ]),
  );

/** The same filter applies before paging, including the first read. */
export function versionItemsPath(
  version: string,
  toBuildOnly: boolean,
  offset = 0,
  /** With how they stand, however long that takes. */
  withStands = false,
) {
  const query = new URLSearchParams();
  if (version) query.set("version", version);
  if (toBuildOnly) query.set("toBuildOnly", "true");
  if (offset) query.set("offset", String(offset));
  if (withStands) query.set("stands", "1");
  return "plan-versions" + (query.size ? "?" + query.toString() : "");
}

/** Keep only the chosen page. A refreshed first page invalidates the data
 * but keeps the position, including on return from an open record. */
export function useVersionItems(
  first: VersionPage,
  toBuildOnly: boolean,
  revision: string,
) {
  const [start, setStart] = useState(0);
  const size = first.items.length;
  const last = size ? Math.floor((first.itemsTotal - 1) / size) * size : 0;
  const offset = Math.min(start, last);
  if (start !== offset) setStart(offset);
  const read = usePanelRead<{ revision: string; version: VersionPage | null }>(
    offset ? versionItemsPath(first.id, toBuildOnly, offset) : "",
    first,
  );
  const page = offset ? read.data?.version : first;
  // A carry or disable can move the page boundary without changing the
  // record revision or even the number of matching records.
  const changed =
    !!offset &&
    !!read.data &&
    (read.data.revision !== revision ||
      page?.id !== first.id ||
      page.status !== first.status ||
      page.entriesDigest !== first.entriesDigest ||
      page.filterDigest !== first.filterDigest ||
      page.itemsTotal !== first.itemsTotal);
  // What takes long to know comes after the table. What was known of its
  // records a moment ago stays until then.
  const isToCome = !changed && !!page?.isStateToCome;
  const stands = usePanelRead<{ version: VersionPage | null }>(
    isToCome ? versionItemsPath(first.id, toBuildOnly, offset, true) : "",
    page ?? first,
  );
  const told = isToCome ? stands.data?.version : page;
  const [known, setKnown] = useState<{ of: VersionPage; stands: Stands }>();
  if (told && known?.of !== told)
    setKnown({ of: told, stands: standsOf(told) });
  const asKnown =
    page && isToCome
      ? {
          ...page,
          items: page.items.map((one) => ({
            ...one,
            ...known?.stands.get(one.item),
          })),
        }
      : page;
  return {
    page: changed ? null : asKnown,
    /** How they stand: still being read, or why it could not be. */
    isToCome: isToCome && !told,
    standsError: isToCome ? stands.error : "",
    readStands: stands.retry,
    changed,
    offset,
    previous: Math.max(0, offset - size),
    browse: setStart,
    error: offset ? read.error : "",
    retry: read.retry,
  };
}
