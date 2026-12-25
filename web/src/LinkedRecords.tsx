// SPDX-License-Identifier: MIT
import { useState } from "react";
import type { recordsLinkedAt } from "../../src/architecture/plan-versions-store";
import { GraphReadError } from "./GraphReadError";
import { usePanelRead } from "./usePanelRead";
import { Button } from "./ui/Button";

export type LinkedPage = Awaited<ReturnType<typeof recordsLinkedAt>>;

/** The panel already fetched the first page for its note previews.
 * A new selection remounts this list. A refresh keeps the open page. */
export function LinkedRecords({
  path,
  first,
  refreshing,
  onOpen,
}: {
  path: string;
  first: LinkedPage;
  refreshing: boolean;
  onOpen: (item: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [start, setOffset] = useState(0);
  const size = first.items.length;
  const last = size ? Math.floor((first.total - 1) / size) * size : 0;
  const offset = Math.min(start, last);
  if (start !== offset) setOffset(offset);
  // Only a fresh first page can tell us whether this offset still exists.
  const read = usePanelRead<LinkedPage>(
    open && offset ? path + "&offset=" + offset : "",
    first,
  );
  const page = offset ? read.last : first;
  const busy = refreshing || (!!offset && !read.data && !read.error);
  if (!size) return null;
  const range = page?.items.length
    ? `${offset + 1}–${offset + page.items.length} of ${page.total}`
    : "No records left on this page.";
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Browse linked records ({first.total})</summary>
      {first.total > size && (
        <div className="code-graph-actions">
          <Button disabled={!offset} onClick={() => setOffset(offset - size)}>
            Previous
          </Button>
          <Button
            disabled={busy || !page || offset + size >= page.total}
            onClick={() => setOffset(offset + size)}
          >
            Next
          </Button>
          <span role="status">{busy ? "Loading…" : page ? range : ""}</span>
        </div>
      )}
      <GraphReadError
        error={read.error}
        label="Retry page"
        retry={read.retry}
      />
      {page && (
        <ol className="code-graph-ranking" start={offset + 1} aria-busy={busy}>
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
