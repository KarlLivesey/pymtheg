// SPDX-License-Identifier: MIT
import { useRef } from "react";
import { FOLDER_PAGE_SIZE } from "../../src/shared/graph-folders";
import type { FolderNodes } from "../../src/studio/code-graph-folders";

/** Keep focus near the controls while the graph loads the chosen page. */
export function FolderPages({
  page,
  folder,
  onPage,
}: {
  page: number;
  folder: FolderNodes | null;
  onPage: (page: number) => void;
}) {
  const nav = useRef<HTMLElement>(null);
  const total = folder ? folder.nodes.length + folder.more : 0;
  const pages = Math.ceil(total / FOLDER_PAGE_SIZE);
  if (folder && page === 1 && pages <= 1) return null;

  function browse(next: number) {
    nav.current?.focus();
    onPage(next);
  }
  return (
    <nav
      ref={nav}
      tabIndex={-1}
      className="code-graph-legend"
      aria-label="Folder pages"
    >
      {!folder ? (
        <span role="status">Opening page {page}…</span>
      ) : page > pages ? (
        <>
          <span role="status">This page is no longer in the index.</span>
          <button className="text-link" onClick={() => browse(1)}>
            First page
          </button>
        </>
      ) : (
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
