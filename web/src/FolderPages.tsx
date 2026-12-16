// SPDX-License-Identifier: MIT
import { useCallback, useRef, type RefObject } from "react";
import { GraphReadError } from "./GraphReadError";
import { FOLDER_PAGE_SIZE } from "../../src/shared/graph-folders";
import type { FolderNodes } from "../../src/studio/code-graph-folders";

/** Keep focus near the controls while the graph loads the chosen page. */
export function FolderPages({
  page: requested,
  folder,
  onPage,
  error,
  retry,
  graph,
}: {
  page: number | undefined;
  folder: FolderNodes | null;
  onPage: (page: number) => void;
  error: string;
  retry: () => void;
  graph: RefObject<HTMLElement | null>;
}) {
  const nav = useRef<HTMLElement>(null);
  // A refresh can remove the last page and then the controls themselves.
  // Leave focus alone if the user moved elsewhere while the read ran.
  const controls = useCallback(
    (node: HTMLElement | null) => {
      nav.current = node;
      if (!node) return;
      return () => {
        if (node.contains(document.activeElement))
          graph.current?.focus({ preventScroll: true });
        nav.current = null;
      };
    },
    [graph],
  );
  const total = folder ? folder.nodes.length + folder.more : 0;
  const pages = Math.ceil(total / FOLDER_PAGE_SIZE);
  const page = requested ?? 1;
  const loading = !folder && requested !== undefined && !error;
  const paged = folder && (pages > 1 || page > 1);
  if (!loading && !paged && !error) return null;

  function browse(next: number) {
    nav.current?.focus();
    onPage(next);
  }
  return (
    <nav
      ref={controls}
      tabIndex={-1}
      className="code-graph-legend"
      aria-label="Folder pages"
    >
      {error && (
        <div role="alert">
          <GraphReadError
            error={error}
            label="Retry level"
            retry={() => {
              nav.current?.focus();
              retry();
            }}
          />
        </div>
      )}
      {loading && <span role="status">Opening page {page}…</span>}
      {paged && page > pages && (
        <>
          <span role="status">This page is no longer in the index.</span>
          <button className="text-link" onClick={() => browse(1)}>
            First page
          </button>
        </>
      )}
      {paged && page <= pages && (
        <>
          <button
            className="button secondary"
            disabled={page === 1}
            onClick={() => browse(page - 1)}
          >
            Previous page
          </button>
          <span role="status">
            Page {page} of {pages} · {total} entries
          </span>
          <button
            className="button secondary"
            disabled={page === pages}
            onClick={() => browse(page + 1)}
          >
            Next page
          </button>
        </>
      )}
    </nav>
  );
}
