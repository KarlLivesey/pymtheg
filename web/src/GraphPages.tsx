// SPDX-License-Identifier: MIT
import { useRef, type RefObject } from "react";
import { GraphReadError } from "./GraphReadError";
import { useFocusOnRemoval } from "./useFocusOnRemoval";
import { FILE_PAGE_SIZE, FOLDER_PAGE_SIZE } from "../../src/shared/graph-pages";
import type { FileView } from "../../src/studio/code-graph";
import type { FolderNodes } from "../../src/studio/code-graph-folders";
import type { Level } from "./code-graph-draw";

export function GraphLevelLoading({
  kind,
  cancelled,
  cancel,
  retry,
  graph,
}: {
  kind: Level["type"];
  cancelled: boolean;
  cancel: () => void;
  retry: () => void;
  graph: RefObject<HTMLElement | null>;
}) {
  const action = useFocusOnRemoval(graph);
  if (kind !== "path" && kind !== "focus")
    return (
      <p className="code-graph-loading muted" aria-busy="true">
        Loading this level…
      </p>
    );
  const path = kind === "path";
  const progress = path
    ? "Searching for a call path…"
    : "Following links between declarations…";
  return (
    <p className="code-graph-loading muted">
      <span role="status">{cancelled ? "Search cancelled." : progress}</span>{" "}
      <button
        type="button"
        className="text-link"
        ref={action}
        onClick={cancelled ? retry : cancel}
      >
        {cancelled ? "Retry" : "Cancel"} {path ? "path" : "link"} search
      </button>
    </p>
  );
}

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
  const file = kind === "file";
  const total = data
    ? ("symbols" in data ? data.symbols.length : data.nodes.length) + data.more
    : 0;
  const pages = Math.ceil(total / (file ? FILE_PAGE_SIZE : FOLDER_PAGE_SIZE));
  const page = data?.page ?? requested ?? 1;
  const loading = !data && requested !== undefined && !error;
  return (
    <PageNavigation
      graph={graph}
      label={file ? "Declaration pages" : "Folder pages"}
      page={page}
      pages={data ? pages : null}
      detail={`${total} ${file ? "declarations" : "entries"}`}
      onPage={onPage}
      loading={loading ? `Opening page ${page}…` : ""}
      failure={error ? { error, retry } : null}
    />
  );
}

/** Keep focus near the controls while either graph replaces its board. */
export function PageNavigation({
  graph,
  label,
  page,
  pages,
  detail,
  unit = "page",
  onPage,
  loading,
  failure,
}: {
  graph: RefObject<HTMLElement | null>;
  label: string;
  page: number;
  pages: number | null;
  detail?: string;
  unit?: "page" | "groups" | "records" | "declarations";
  onPage: (page: number) => void;
  loading: string;
  failure?: { error: string; retry: () => void } | null;
}) {
  const nav = useRef<HTMLElement>(null);
  const controls = useFocusOnRemoval(graph, nav);
  const focusNav = useFocusOnRemoval(nav);
  const paged = pages !== null && (pages > 1 || page > 1);
  if (!loading && !paged && !failure) return null;

  function browse(next: number) {
    nav.current?.focus();
    onPage(next);
  }
  return (
    <nav
      ref={controls}
      tabIndex={-1}
      className="code-graph-legend"
      aria-label={label}
    >
      {failure && (
        <div role="alert">
          <GraphReadError
            error={failure.error}
            label="Retry level"
            focusTarget={nav}
            retry={() => {
              nav.current?.focus();
              failure.retry();
            }}
          />
        </div>
      )}
      {loading && <span role="status">{loading}</span>}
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
          {unit !== "page" && page > 2 && (
            <button
              ref={focusNav}
              className="text-link"
              onClick={() => browse(1)}
            >
              Back to the first page
            </button>
          )}
          <button
            ref={focusNav}
            className="button secondary"
            disabled={page === 1}
            onClick={() => browse(page - 1)}
          >
            Previous {unit}
          </button>
          <span role="status">
            Page {page} of {pages}
            {detail && ` · ${detail}`}
          </span>
          <button
            ref={focusNav}
            className="button secondary"
            disabled={page === pages}
            onClick={() => browse(page + 1)}
          >
            Next {unit}
          </button>
          {pages > 2 && (
            <form
              ref={focusNav}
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
