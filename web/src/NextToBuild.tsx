// SPDX-License-Identifier: MIT
import { useRef, useState } from "react";
import type { PlanNext } from "../../src/architecture/plan-next";
import { GraphReadError } from "./GraphReadError";
import { usePanelRead } from "./usePanelRead";

/** Only the open version needs a build order. Its records remain usable
 * while the order is loading or if it needs a retry. */
export function NextToBuild({
  version,
  reads,
  refresh,
  onOpenRecord,
}: {
  version: string;
  reads: number;
  refresh: () => void;
  onOpenRecord: (item: string) => void;
}) {
  const initial = usePanelRead<PlanNext>("plan-versions/next", reads);
  const first = initial.data;
  const heading = useRef<HTMLHeadingElement>(null);
  const [start, setStart] = useState(0);
  const size = first?.items.length ?? 0;
  const last = first && size ? Math.floor((first.total - 1) / size) * size : 0;
  const offset = Math.min(start, last);
  if (first && start !== offset) setStart(offset);
  const read = usePanelRead<PlanNext>(
    offset && first?.version === version
      ? "plan-versions/next?offset=" + offset
      : "",
    first ?? reads,
  );
  if (!first || first.version !== version)
    return (
      <section aria-labelledby="plan-next-heading">
        <h3 id="plan-next-heading">Next to build</h3>
        {first || initial.error ? (
          <GraphReadError
            error={first ? "The plan changed." : initial.error}
            label={first ? "Refresh plan" : "Retry build order"}
            retry={first ? refresh : initial.retry}
          />
        ) : (
          <p role="status">Reading build order…</p>
        )}
      </section>
    );
  const page = offset ? read.data : first;
  // The route follows the open version, which can change between requests.
  const changed =
    page &&
    (page.version !== first.version ||
      page.revision !== first.revision ||
      page.orderDigest !== first.orderDigest ||
      page.total !== first.total);
  const loading = !page && !read.error;
  const next = changed ? null : page?.nextOffset;
  function browse(at: number) {
    setStart(at);
    heading.current?.focus();
  }
  function recordLink(item: string, title: string) {
    if (!title) return item;
    return (
      <button
        type="button"
        className="text-link"
        onClick={() => onOpenRecord(item)}
      >
        {title} ({item})
      </button>
    );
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
          <GraphReadError
            error={changed ? "The plan changed." : read.error}
            label={changed ? "Refresh plan" : "Retry build order"}
            retry={changed ? refresh : read.retry}
          />
          {page && !changed && (
            <ol aria-label="Next to build" start={offset + 1}>
              {page.items.map((n) => (
                <li key={n.item}>
                  {recordLink(n.item, n.title)}
                  {" — "}
                  {n.ready ? (
                    "ready"
                  ) : (
                    <>
                      waits for{" "}
                      {n.waitsFor.map((w, index) => (
                        <span key={w.item}>
                          {index > 0 && ", "}
                          {recordLink(w.item, w.title)} ({w.because}
                          {w.outOfScope &&
                            ", " + w.outOfScope + " in this version"}
                          )
                        </span>
                      ))}
                    </>
                  )}
                  {n.location?.symbol || n.location?.path
                    ? ` · planned as ${[n.location.symbol, n.location.path && `in ${n.location.path}`].filter(Boolean).join(" ")}`
                    : ""}
                </li>
              ))}
            </ol>
          )}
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
