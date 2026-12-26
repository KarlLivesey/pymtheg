// SPDX-License-Identifier: MIT
import { useRef, useState, type Ref } from "react";
import type { DriftPair, PlanDrift } from "../../src/architecture/plan-drift";
import { CodeLinkActions, type OpenCode } from "./CodeLinkActions";
import { driftEvidence } from "./display";
import { GraphReadError } from "./GraphReadError";
import { PlannedNotes } from "./PlannedNotes";
import { useFocusOnRemoval } from "./useFocusOnRemoval";
import { usePanelRead } from "./usePanelRead";
import { Button } from "./ui/Button";

type Drift = PlanDrift & { titles: Record<string, string> };
type DriftList = "unplanned" | "missing" | "unconfirmed";
type DriftFilter = DriftList | "all";

// Each list has its own page at the same offset. Keep the comparison totals.
function visibleDrift(page: Drift, filter: DriftFilter) {
  if (filter === "all") return page;
  return {
    ...page,
    unplanned: filter === "unplanned" ? page.unplanned : [],
    missing: filter === "missing" ? page.missing : [],
    unconfirmed: filter === "unconfirmed" ? page.unconfirmed : [],
  };
}

/** A comparison failure must leave the selected version's records usable. */
export function VersionDrift({
  reads,
  onOpenRecord,
  onOpenCode,
}: {
  reads: number;
  onOpenRecord: (item: string) => void;
  onOpenCode: OpenCode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const leaving = useFocusOnRemoval(heading);
  const [filter, setFilter] = useState<DriftFilter>("all");
  const [offset, setOffset] = useState(0);
  const [paused, setPaused] = useState(false);
  const path = "plan-versions/drift" + (offset ? "?offset=" + offset : "");
  const read = usePanelRead<Drift>(paused ? "" : path, reads);
  // Keep this page mounted during a refresh. A different offset has a
  // different request path, so it never inherits the previous page.
  const page = read.last;
  const count = page
    ? filter === "all"
      ? Math.max(page.unplannedTotal, page.missingTotal, page.unconfirmedTotal)
      : page[`${filter}Total`]
    : 0;
  const pages = page ? Math.ceil(count / page.limit) : 0;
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
      <label>
        Show drift{" "}
        <select
          disabled={paused}
          value={filter}
          onChange={(event) => {
            setFilter(event.target.value as DriftFilter);
            setOffset(0);
          }}
        >
          <option value="all">All results</option>
          <option value="unplanned">Not in the plan</option>
          <option value="missing">Not in the code</option>
          <option value="unconfirmed">Unconfirmed</option>
        </select>
      </label>{" "}
      <button
        type="button"
        className="text-link"
        onClick={() => {
          // Resume with a fresh comparison even if the plan hasn't changed.
          if (paused) read.retry();
          setPaused(!paused);
        }}
      >
        {paused ? "Resume drift" : "Pause drift"}
      </button>{" "}
      <span role="status">
        {paused && "Drift comparisons paused."}
        {!paused &&
          !read.error &&
          !read.data &&
          (page
            ? "Refreshing drift… Showing results from the previous comparison."
            : "Comparing the plan with the code…")}
      </span>
      {read.error && (
        <>
          <GraphReadError
            error={read.error}
            label="Retry drift comparison"
            focusTarget={heading}
            retry={() => {
              heading.current?.focus();
              read.retry();
            }}
          />
          {offset > 0 && (
            <Button ref={leaving} type="button" onClick={() => browse(0)}>
              First drift page
            </Button>
          )}
        </>
      )}
      {page && (
        <div aria-busy={!read.data && !read.error}>
          {pages > 1 && (
            <div className="code-graph-actions">
              <Button
                ref={leaving}
                type="button"
                disabled={!offset}
                onClick={() => browse(offset - page.limit)}
              >
                Previous drift page
              </Button>
              <span role="status">
                Page {current} of {pages}
              </span>
              <Button
                ref={current < pages ? leaving : null}
                type="button"
                disabled={current >= pages}
                onClick={() => browse(offset + page.limit)}
              >
                Next drift page
              </Button>
            </div>
          )}
          <DriftRows
            rowRef={leaving}
            drift={visibleDrift(page, filter)}
            onOpenRecord={onOpenRecord}
            onOpenCode={onOpenCode}
          />
        </div>
      )}
    </section>
  );
}

function pairKey(pair: DriftPair & { kind?: string }) {
  return JSON.stringify([pair.from, pair.to, pair.kind]);
}

function DriftRows({
  rowRef,
  drift,
  onOpenRecord,
  onOpenCode,
}: {
  rowRef: Ref<HTMLLIElement>;
  drift: Drift;
  onOpenRecord: (item: string) => void;
  onOpenCode: OpenCode;
}) {
  const [selected, setSelected] = useState<{
    list: DriftList;
    key: string;
  } | null>(null);
  // Use the refreshed pair. Once it leaves the list, it stays closed even
  // if the same connection appears again later.
  const active =
    selected && drift[selected.list].find((d) => pairKey(d) === selected.key);
  if (selected && !active) setSelected(null);

  function compare(list: DriftList, pair: DriftPair) {
    const open = active === pair;
    return (
      <>
        {" "}
        <button
          type="button"
          className="text-link"
          aria-expanded={open}
          aria-label={`Compare records ${pair.from} and ${pair.to}`}
          onClick={() =>
            setSelected(open ? null : { list, key: pairKey(pair) })
          }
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
      ) : !drift.unplanned.length &&
        !drift.missing.length &&
        !drift.unconfirmed.length ? (
        <p role="status">
          No results for this filter. Choose All results to see all drift.
        </p>
      ) : (
        <ul aria-label="Drift">
          {drift.unplanned.map((d) => (
            <li key={"u" + pairKey(d)} ref={rowRef}>
              Not in the plan: {named(d.from)} – {named(d.to)} (
              {d.via.map((x) => `${x.kind}: ${x.from} → ${x.to}`).join("; ")})
              {compare("unplanned", d)}
              {active === d && (
                <DriftSources
                  via={d.via}
                  rowRef={rowRef}
                  onOpenCode={onOpenCode}
                />
              )}
            </li>
          ))}
          {drift.missing.map((d) => (
            <li key={"m" + pairKey(d)} ref={rowRef}>
              Not in the code: {named(d.from)} {d.kind} {named(d.to)}
              {driftEvidence(d, named)}
              {compare("missing", d)}
            </li>
          ))}
          {drift.unconfirmed.map((d) => (
            <li key={"c" + pairKey(d)} ref={rowRef}>
              Cannot confirm: {named(d.from)} {d.kind} {named(d.to)} ({d.reason}
              ){driftEvidence(d, named)}
              {compare("unconfirmed", d)}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** Several example links can come from the same declaration. */
function DriftSources({
  via,
  rowRef,
  onOpenCode,
}: {
  via: Drift["unplanned"][number]["via"];
  rowRef: Ref<HTMLLIElement>;
  onOpenCode: OpenCode;
}) {
  const [open, setOpen] = useState<string>();
  const sources = new Map<string, string>();
  for (const link of via)
    if (link.sourceId)
      sources.set(link.sourceId, `${link.from} in ${link.path}`);
  if (open && !sources.has(open)) setOpen(undefined);
  if (!sources.size) return null;
  return (
    <ul aria-label="Source declarations">
      {Array.from(sources, ([id, label]) => (
        <li key={id} ref={rowRef}>
          {label}{" "}
          <CodeLinkActions
            id={id}
            refresh={via}
            label={label}
            open={open === id}
            onToggle={() => setOpen(open === id ? undefined : id)}
            onOpenCode={onOpenCode}
          />
        </li>
      ))}
    </ul>
  );
}
