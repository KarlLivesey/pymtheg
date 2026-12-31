// SPDX-License-Identifier: MIT
// What a folder's page shows, read page by page: "80 more" adds rows to those
// that are there. How many and in which order is kept for the way back.
import { useEffect, useEffectEvent, useState } from "react";
import type {
  FolderEntry,
  FolderOrder,
  FolderPage,
} from "../../../src/shared/code-folder";
import { FOLDER_PAGE_SIZE } from "../../../src/shared/graph-pages";
import { readUntilAnswered } from "../api";

interface Asked {
  pages: number;
  order: FolderOrder;
}
const kept = new Map<string, Asked>();
interface Read {
  /** Of which folder, and after which change. */
  dir: string;
  round: string;
  page: FolderPage;
  entries: readonly FolderEntry[];
}
/** The one read last, of which round: whoever goes into a folder that was shown
 * on the page before has it at once. */
let last: Read | undefined;

export function useFolderPages(
  /** None while there is nothing to read. */
  dir: string | null,
  round: string,
  onRead: () => void,
) {
  const told = useEffectEvent(onRead);
  const [asked, setAsked] = useState<Asked>(
    () => kept.get(dir ?? "") ?? { pages: 1, order: "size" },
  );
  const [read, setRead] = useState<Read | undefined>(() =>
    last?.dir === dir && last?.round === round ? last : undefined,
  );
  const [failure, setFailure] = useState({ of: "", why: "" });
  const [tries, setTries] = useState(0);
  const { pages, order } = asked,
    of = `${dir} ${round}`;
  useEffect(() => {
    if (dir === null) return;
    const request = new AbortController();
    Promise.all(
      Array.from({ length: pages }, (_, i) =>
        readUntilAnswered(
          `code-graph/folder-page?dir=${encodeURIComponent(dir)}&order=${order}&offset=${i * FOLDER_PAGE_SIZE}`,
          request.signal,
        ),
      ),
    )
      .then((answers) => {
        if (request.signal.aborted) return;
        const all = answers as FolderPage[],
          page = all[0]!;
        // One that moved from page to page meanwhile stands there once.
        const entries = new Map(
          all.flatMap((one) => one.entries.map((entry) => [entry.id, entry])),
        );
        setFailure({ of: "", why: "" });
        last = {
          dir,
          round,
          page,
          entries: inOrder([...entries.values()], page),
        };
        setRead(last);
        told();
      })
      .catch((reason: unknown) => {
        if (!request.signal.aborted)
          setFailure({
            of,
            why: reason instanceof Error ? reason.message : String(reason),
          });
      });
    return () => request.abort();
  }, [dir, round, of, pages, order, tries]);
  const ask = (change: Partial<Asked>) => {
    const next = { ...asked, ...change };
    kept.set(dir ?? "", next);
    setAsked(next);
  };
  return {
    read,
    error: failure.why,
    /** What was asked for last could not be read; else that is still to come. */
    hasFailed: failure.of === of,
    order,
    retry: () => setTries((n) => n + 1),
    more: () => ask({ pages: pages + 1 }),
    orderBy: (order: FolderOrder) => ask({ order, pages: 1 }),
  };
}

/** Folders first, each by its name, where they are all there. */
const inOrder = (entries: FolderEntry[], { total }: FolderPage) =>
  total > FOLDER_PAGE_SIZE
    ? entries
    : entries.toSorted(
        (a, b) =>
          Number(a.type === "file") - Number(b.type === "file") ||
          a.path.localeCompare(b.path),
      );
