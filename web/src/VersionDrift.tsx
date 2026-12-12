// SPDX-License-Identifier: MIT
import { useRef, useState } from "react";
import type { DriftPair, PlanDrift } from "../../src/architecture/plan-drift";
import { GraphReadError } from "./GraphReadError";
import { PlannedNotes } from "./PlannedNotes";
import { usePanelRead } from "./usePanelRead";

type Drift = PlanDrift & { titles: Record<string, string> };

/** A comparison failure must leave the selected version's records usable. */
export function VersionDrift({
  reads,
  onOpenRecord,
}: {
  reads: number;
  onOpenRecord: (item: string) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [offset, setOffset] = useState(0);
  const read = usePanelRead<Drift>(
    "plan-versions/drift" + (offset ? "?offset=" + offset : ""),
    reads,
  );
  const page = read.data;
  // Each kind has its own list, all paged at the same offset.
  const pages = page
    ? Math.ceil(
        Math.max(
          page.unplannedTotal,
          page.missingTotal,
          page.unconfirmedTotal,
        ) / page.limit,
      )
    : 0;
  const current = page ? offset / page.limit + 1 : 1;
  // A refresh can remove the last page. Never report that as no drift.
  if (page && offset && current > pages) setOffset(0);

  function browse(start: number) {
    heading.current?.focus();
    setOffset(start);
  }
  return (
    <section aria-labelledby="plan-drift-heading">
      <h3 id="plan-drift-heading" ref={heading} tabIndex={-1}>
        Drift
      </h3>
      {read.error ? (
        <>
          <GraphReadError
            error={read.error}
            label="Retry drift comparison"
            retry={() => {
              heading.current?.focus();
              read.retry();
            }}
          />
          {offset > 0 && (
            <button type="button" onClick={() => browse(0)}>
              First drift page
            </button>
          )}
        </>
      ) : page ? (
        <>
          {pages > 1 && (
            <div className="code-graph-actions">
              <button
                type="button"
                disabled={!offset}
                onClick={() => browse(offset - page.limit)}
              >
                Previous drift page
              </button>
              <span role="status">
                Page {current} of {pages}
              </span>
              <button
                type="button"
                disabled={current >= pages}
                onClick={() => browse(offset + page.limit)}
              >
                Next drift page
              </button>
            </div>
          )}
          <DriftRows drift={page} onOpenRecord={onOpenRecord} />
        </>
      ) : (
        <p role="status">Comparing the plan with the code…</p>
      )}
    </section>
  );
}

function DriftRows({
  drift,
  onOpenRecord,
}: {
  drift: Drift;
  onOpenRecord: (item: string) => void;
}) {
  const [selected, setSelected] = useState<DriftPair | null>(null);
  // Read only the expanded pair. Drift always compares the current plan.
  function compare(pair: DriftPair) {
    const open = selected === pair;
    return (
      <>
        {" "}
        <button
          type="button"
          className="text-link"
          aria-expanded={open}
          aria-label={`Compare records ${pair.from} and ${pair.to}`}
          onClick={() => setSelected(open ? null : pair)}
        >
          Compare records
        </button>
        {open && (
          <PlannedNotes
            heading="Current planning records"
            onOpen={onOpenRecord}
            items={[pair.from, pair.to]}
            revision={drift.revision}
          />
        )}
      </>
    );
  }
  const total =
    drift.unplannedTotal + drift.missingTotal + drift.unconfirmedTotal;
  const named = (id: string) => drift.titles[id] ?? id.replace(/^plan:/, "");
  return (
    <>
      <p className="muted">
        {drift.compared} planned connection
        {drift.compared === 1 ? "" : "s"} between built records compared.
        {total > 0 && (
          <>
            {" "}
            {drift.unplannedTotal} not in the plan · {drift.missingTotal} not in
            the code · {drift.unconfirmedTotal} unconfirmed
          </>
        )}
      </p>
      {!total ? (
        <p>
          {drift.compared
            ? "No drift: the code and the plan connect the same records."
            : "Nothing to compare yet: drift needs planned connections between built records."}
        </p>
      ) : (
        <ul aria-label="Drift">
          {drift.unplanned.map((d) => (
            <li key={JSON.stringify(["u", d.from, d.to])}>
              Not in the plan: {named(d.from)} – {named(d.to)} (
              {d.via.map((x) => `${x.kind}: ${x.from} → ${x.to}`).join("; ")})
              {compare(d)}
            </li>
          ))}
          {drift.missing.map((d) => (
            <li key={JSON.stringify(["m", d.from, d.to, d.kind])}>
              Not in the code: {named(d.from)} {d.kind} {named(d.to)}
              {d.codeKinds &&
                ` (the code shows: ${d.codeKinds.join(", ") || "other links"})`}
              {compare(d)}
            </li>
          ))}
          {drift.unconfirmed.map((d) => (
            <li key={JSON.stringify(["c", d.from, d.to, d.kind])}>
              Cannot confirm: {named(d.from)} {d.kind} {named(d.to)} ({d.reason}
              ){compare(d)}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
