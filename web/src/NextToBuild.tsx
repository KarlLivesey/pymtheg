// SPDX-License-Identifier: MIT
import { useRef, useState } from "react";
import type { PlanNext } from "../../src/architecture/plan-next";
import { GraphReadError } from "./GraphReadError";
import { usePanelRead } from "./usePanelRead";

/** The panel already has the first page. A new open version starts over. */
export function NextToBuild({
  first,
  refresh,
}: {
  first: PlanNext;
  refresh: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [start, setStart] = useState(0);
  const size = first.items.length;
  const last = size ? Math.floor((first.total - 1) / size) * size : 0;
  const offset = Math.min(start, last);
  if (start !== offset) setStart(offset);
  const read = usePanelRead<PlanNext>(
    offset ? "plan-versions/next?offset=" + offset : "",
    first,
  );
  const page = offset ? read.data : first;
  // The route follows the open version, which can change between requests.
  const changed =
    page &&
    (page.version !== first.version ||
      page.revision !== first.revision ||
      page.total !== first.total);
  const loading = !page && !read.error;
  const next = changed ? null : page?.nextOffset;
  function browse(at: number) {
    setStart(at);
    heading.current?.focus();
  }
  return (
    <section aria-labelledby="plan-next-heading">
      <h3 id="plan-next-heading" tabIndex={-1} ref={heading}>
        Next to build
      </h3>
      {!first.total ? (
        <p>Nothing is left to build in this version.</p>
      ) : (
        <>
          <p className="muted">
            {first.ready} of {first.total} ready now; each later record waits
            for the ones it names.
          </p>
          {first.nextOffset !== null && (
            <div className="code-graph-actions">
              <button disabled={!offset} onClick={() => browse(offset - size)}>
                Previous
              </button>
              <button
                disabled={next == null}
                onClick={() => next != null && browse(next)}
              >
                Next
              </button>
              <span role="status">
                {loading
                  ? "Loading…"
                  : page && !changed
                    ? `${offset + 1}–${offset + page.items.length} of ${page.total}`
                    : ""}
              </span>
            </div>
          )}
          <GraphReadError
            error={changed ? "The plan changed." : read.error}
            label={changed ? "Refresh plan" : "Retry build order"}
            retry={changed ? refresh : read.retry}
          />
          {page && !changed && (
            <ol aria-label="Next to build" start={offset + 1}>
              {page.items.map((n) => (
                <li key={n.item}>
                  {n.title || n.item} ({n.item}){" — "}
                  {n.ready
                    ? "ready"
                    : `waits for ${n.waitsFor
                        .map((w) => `${w.title || w.item} (${w.because})`)
                        .join(", ")}`}
                  {n.location?.symbol || n.location?.path
                    ? ` · planned as ${[n.location.symbol, n.location.path && `in ${n.location.path}`].filter(Boolean).join(" ")}`
                    : ""}
                </li>
              ))}
            </ol>
          )}
          {first.cycles.map((c) => (
            <p key={c.join()} role="note">
              These wait for each other and cannot be ordered: {c.join(", ")}.
              Build one first, or change a connection.
            </p>
          ))}
        </>
      )}
    </section>
  );
}
