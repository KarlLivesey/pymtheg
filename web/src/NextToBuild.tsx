// SPDX-License-Identifier: MIT
import { useRef, useState } from "react";
import type { PlanNext } from "../../src/architecture/plan-next";
import { askedThereWords, looksBuiltBriefly } from "../../src/shared/elsewhere";
import { GraphReadError } from "./GraphReadError";
import { usePanelRead } from "./usePanelRead";
import { Button } from "./ui/Button";
import { howItStands, waitsForYou, type ShownState } from "./ui/state";
import type { IsYours } from "./plan/slates";
import { StateMark } from "./ui/StateMark";
import { useElsewhere } from "./plan/useElsewhere";

const filters = ["all", "ready", "waiting"] as const;

const Mark = ({ state }: { state: ShownState }) => (
  <StateMark state={state}>
    <span className="sr-only">{state.word}</span>
  </StateMark>
);

/** Only the open version needs a build order. Its records remain usable
 * while the order is loading or if it needs a retry. */
export function NextToBuild({
  version,
  reads,
  refresh,
  isYours,
  isHeld,
  isGone,
  onOpenRecord,
}: {
  version: string;
  reads: number;
  refresh: () => void;
  /** Whether a question is one that whoever is here answers. */
  isYours: IsYours;
  /** Whether it waits for such an answer, also through others. */
  isHeld: (item: string) => boolean;
  /** Whether the code that was linked to it is no longer there. */
  isGone: (item: string) => boolean;
  onOpenRecord: (item: string) => void;
}) {
  const initial = usePanelRead<PlanNext>("plan-versions/next", reads);
  // While it is read anew the last one stays: nothing below it moves.
  const first = initial.data ?? (initial.error ? undefined : initial.last);
  const elsewhere = useElsewhere(reads, !!first);
  const heading = useRef<HTMLHeadingElement>(null);
  const [start, setStart] = useState(0);
  const [filter, setFilter] = useState<(typeof filters)[number]>("all");
  const all = first?.total ?? 0;
  const ready = first?.ready ?? 0;
  const counts = { all, ready, waiting: all - ready };
  const total = counts[filter];
  const size = first?.items.length ?? 0;
  const last = total && size ? Math.floor((total - 1) / size) * size : 0;
  const offset = Math.min(start, last);
  if (first && start !== offset) setStart(offset);
  const separate = offset > 0 || filter !== "all";
  const query = new URLSearchParams({ offset: String(offset) });
  if (filter !== "all") query.set("readiness", filter);
  const read = usePanelRead<PlanNext>(
    separate && first?.version === version && total > 0
      ? "plan-versions/next?" + query.toString()
      : "",
    first ?? reads,
  );
  if (!first || first.version !== version)
    return (
      <section aria-labelledby="plan-next-heading">
        <h3 id="plan-next-heading">Next, in this order</h3>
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
  const page = separate
    ? (read.data ?? (read.error ? undefined : read.last))
    : first;
  // Two of the same reading: else one of them is on its way.
  const isCurrent = !!initial.data && (!separate || !!read.data);
  // The route follows the open version, which can change between requests.
  const changed =
    isCurrent &&
    page &&
    (page.version !== first.version ||
      page.revision !== first.revision ||
      page.orderDigest !== first.orderDigest ||
      page.total !== total);
  const loading = total > 0 && !page && !read.error;
  const next = changed ? null : page?.nextOffset;
  function browse(at: number) {
    setStart(at);
    heading.current?.focus();
  }
  /** One that has a line of its own here is called by its ID. */
  function recordLink(item: string, title: string, isListed = false) {
    if (!title) return item;
    return (
      <button
        type="button"
        className="text-link opens"
        title={isListed ? title : item}
        aria-label={isListed ? `${item} ${title}` : undefined}
        onClick={() => onOpenRecord(item)}
      >
        {isListed ? item : title}
      </button>
    );
  }
  const listed = new Set(page?.items.map(({ item }) => item));
  return (
    <section aria-labelledby="plan-next-heading">
      <h3 id="plan-next-heading" tabIndex={-1} ref={heading}>
        Next, in this order
      </h3>
      {!first.total ? (
        <p>Nothing is left to build in this version.</p>
      ) : (
        <>
          {filter !== "all" || (ready > 0 && ready < all) ? (
            <div
              className="work-readiness"
              role="radiogroup"
              aria-label="Show work"
            >
              {filters.map((value) => (
                <label key={value}>
                  <input
                    type="radio"
                    name="work-readiness"
                    checked={filter === value}
                    onChange={() => {
                      setStart(0);
                      setFilter(value);
                    }}
                  />
                  {value === "all"
                    ? "All"
                    : value === "ready"
                      ? "Can begin"
                      : "Waiting"}{" "}
                  ({counts[value]})
                </label>
              ))}
            </div>
          ) : (
            <p className="muted">
              {ready === all ? "All can begin now." : "None can begin yet."}
            </p>
          )}
          <div role="status" className={page ? "sr-only" : "muted"}>
            {loading
              ? "Reading build order…"
              : !total
                ? "No records match. Choose All to see the remaining work."
                : page && !changed
                  ? `Showing ${offset + 1}–${offset + page.items.length} of ${total} records.`
                  : ""}
          </div>
          <GraphReadError
            error={changed ? "The plan changed." : read.error}
            label={changed ? "Refresh plan" : "Retry build order"}
            retry={changed ? refresh : read.retry}
          />
          {page && !changed && (
            <ol aria-label="Next to build" start={offset + 1}>
              {page.items.map((n) => {
                const more = [
                  ...(elsewhere[n.item]?.elsewhere
                    ? [looksBuiltBriefly(elsewhere[n.item]!.elsewhere!)]
                    : []),
                  ...(elsewhere[n.item]?.askedThere ?? []).map(askedThereWords),
                  ...(n.location?.symbol || n.location?.path
                    ? [
                        `planned as ${[n.location.symbol, n.location.path && `in ${n.location.path}`].filter(Boolean).join(" ")}`,
                      ]
                    : []),
                ].join(" · ");
                // One that can begin needs no word: that is what the order is.
                const why = isYours(n.item) ? (
                  "waits for your answer"
                ) : n.ready ? null : !n.waitsFor.length ? (
                  isGone(n.item) ? (
                    "its code is gone"
                  ) : (
                    "its code cannot be checked"
                  )
                ) : (
                  <>
                    after{" "}
                    {n.waitsFor.map((w, index) => (
                      <span key={w.item} title={w.because}>
                        {index > 0 && ", "}
                        {recordLink(w.item, w.title, listed.has(w.item))}
                        {w.outOfScope && `, ${w.outOfScope} in this version`}
                      </span>
                    ))}
                  </>
                );
                return (
                  <li key={n.item}>
                    <Mark
                      state={
                        isHeld(n.item) || isYours(n.item)
                          ? waitsForYou
                          : howItStands({ ...n, state: n.status ?? n.state })
                      }
                    />
                    {recordLink(n.item, n.title)} <code>{n.item}</code>
                    {(why || more) && (
                      <span className="next-why">
                        {why}
                        {why && more && " · "}
                        {more}
                      </span>
                    )}
                  </li>
                );
              })}
            </ol>
          )}
          {total > size && (
            <div className="code-graph-actions">
              <Button disabled={!offset} onClick={() => browse(offset - size)}>
                Previous
              </Button>
              <Button
                disabled={next == null}
                onClick={() => next != null && browse(next)}
              >
                Next
              </Button>
              <span>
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
