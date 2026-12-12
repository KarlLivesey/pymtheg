// SPDX-License-Identifier: MIT
import { useState } from "react";
import type { recordsLinkedAt } from "../../src/architecture/plan-versions-store";
import { GraphReadError } from "./GraphReadError";
import { usePanelRead } from "./usePanelRead";

export type LinkedPage = Awaited<ReturnType<typeof recordsLinkedAt>>;

/** The panel already fetched the first page for its note previews.
 * Mount afresh for a new selection or a refreshed first page. */
export function LinkedRecords({
  path,
  first,
  onOpen,
}: {
  path: string;
  first: LinkedPage;
  onOpen: (item: string) => void;
}) {
  const [offset, setOffset] = useState(0);
  const read = usePanelRead<LinkedPage>(
    offset ? path + "&offset=" + offset : "",
    0,
  );
  const page = offset ? read.data : first;
  const size = first.items.length;
  if (!size) return null;
  const range = page?.items.length
    ? `${offset + 1}–${offset + page.items.length} of ${page.total}`
    : "No records left on this page.";
  return (
    <details>
      <summary>Browse linked records ({first.total})</summary>
      {first.total > size && (
        <div className="code-graph-actions">
          <button disabled={!offset} onClick={() => setOffset(offset - size)}>
            Previous
          </button>
          <button
            disabled={!page || offset + size >= page.total}
            onClick={() => setOffset(offset + size)}
          >
            Next
          </button>
          <span role="status">
            {page ? range : read.error ? "" : "Loading…"}
          </span>
        </div>
      )}
      <GraphReadError
        error={read.error}
        label="Retry page"
        retry={read.retry}
      />
      {page && (
        <ol className="code-graph-ranking" start={offset + 1}>
          {page.items.map((id) => (
            <li key={id}>
              <button className="text-link" onClick={() => onOpen(id)}>
                {id} {page.titles[id]}
              </button>
            </li>
          ))}
        </ol>
      )}
    </details>
  );
}
