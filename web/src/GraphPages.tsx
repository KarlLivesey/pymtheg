// SPDX-License-Identifier: MIT
import { useCallback, useRef, type RefObject } from "react";
import { GraphReadError } from "./GraphReadError";
import { FILE_PAGE_SIZE, FOLDER_PAGE_SIZE } from "../../src/shared/graph-pages";
import type { FileView } from "../../src/studio/code-graph";
import type { FolderNodes } from "../../src/studio/code-graph-folders";

/** Keep focus near the controls while the graph loads the chosen page. */
export function GraphPages({
  kind,
  page: requested,
  data,
  onPage,
  error,
  retry,
  graph,
}: {
  page: number | undefined;
  kind: "folder" | "file";
  data: FolderNodes | FileView | null;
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
  // After a reindex only two pages may remain, with no need to jump.
  const jumpForm = useCallback((form: HTMLFormElement | null) => {
    if (!form) return;
    return () => {
      if (form.contains(document.activeElement))
        nav.current?.focus({ preventScroll: true });
    };
  }, []);
  const file = kind === "file";
  const total = data
    ? ("symbols" in data ? data.symbols.length : data.nodes.length) + data.more
    : 0;
  const pages = Math.ceil(total / (file ? FILE_PAGE_SIZE : FOLDER_PAGE_SIZE));
  const page = data && "symbols" in data ? data.page : (requested ?? 1);
  const loading = !data && requested !== undefined && !error;
  const paged = data && (pages > 1 || page > 1);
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
      aria-label={file ? "Declaration pages" : "Folder pages"}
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
            Page {page} of {pages} · {total} {file ? "declarations" : "entries"}
          </span>
          <button
            className="button secondary"
            disabled={page === pages}
            onClick={() => browse(page + 1)}
          >
            Next page
          </button>
          {pages > 2 && (
            <form
              ref={jumpForm}
              className="graph-page-jump"
              onSubmit={(event) => {
                event.preventDefault();
                const next = Number(
                  new FormData(event.currentTarget).get("page"),
                );
                event.currentTarget.reset();
                if (next !== page) browse(next);
              }}
            >
              <input
                className="text-input"
                aria-label="Page number"
                name="page"
                type="number"
                min={1}
                max={pages}
                required
                placeholder={`1–${pages}`}
              />
              <button className="button secondary" type="submit">
                Go to page
              </button>
            </form>
          )}
        </>
      )}
    </nav>
  );
}
