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
  missingParts?: { item: string; title: string; state: string }[];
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
}

/** The same filter applies before paging, including the first read. */
export function versionItemsPath(
  version: string,
  toBuildOnly: boolean,
  offset = 0,
) {
  const query = new URLSearchParams();
  if (version) query.set("version", version);
  if (toBuildOnly) query.set("toBuildOnly", "true");
  if (offset) query.set("offset", String(offset));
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
  return {
    page: changed ? null : page,
    changed,
    offset,
    previous: Math.max(0, offset - size),
    browse: setStart,
    error: offset ? read.error : "",
    retry: read.retry,
  };
}
