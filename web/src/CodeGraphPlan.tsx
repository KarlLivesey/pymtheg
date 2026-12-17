// SPDX-License-Identifier: MIT
// Progress and drift between the plan and the code.
import { useEffect, useRef, useState } from "react";
import type { PlanDrift as DriftResult } from "../../src/architecture/plan-drift";
import type { PlanVersionItem } from "../../src/architecture/plan-versions-store";
import { api } from "./api";
import { STATE_LABEL, type PlanStatus } from "./code-graph-plan";
import { driftEvidence } from "./display";
import { GraphReadError } from "./GraphReadError";
import { useOneAction } from "./OneAction";
import { usePanelRead } from "./usePanelRead";

export function PlanProgress({
  plan,
  onSelect,
}: {
  plan: PlanStatus;
  onSelect: (id: string) => void;
}) {
  const version = plan.version;
  if (!version) return null;
  const { progress } = version;
  // The first items still to build, with titles, from the server.
  const waiting = plan.toBuild;
  return (
    <section aria-label="Plan progress">
      <h2>
        Plan {version.title || version.id}
        {version.status === "finished" ? " (finished)" : ""}
      </h2>
      <p>
        {progress.built} of {progress.total} built
        {progress.unverified ? ` · ${progress.unverified} not verified` : ""}
        {progress.planned ? ` · ${progress.planned} still planned` : ""}
        {progress.dropped ? ` · ${progress.dropped} dropped` : ""}
        {progress.carried ? ` · ${progress.carried} carried` : ""}
      </p>
      {version.groups.length > 1 && (
        <ul className="code-graph-plan-items">
          {version.groups.map((g) => (
            <li key={g.group}>
              {g.group || "Ungrouped"}: {g.progress.built}/{g.progress.total}{" "}
              built
            </li>
          ))}
        </ul>
      )}
      {waiting.length > 0 && (
        <>
          <h3>Still to build</h3>
          <ul className="code-graph-plan-items">
            {waiting.map((item) => (
              <li key={item.item}>
                <button
                  className="text-link"
                  onClick={() => onSelect("plan:" + item.item)}
                >
                  {item.title}
                </button>
              </li>
            ))}
            {version.toBuildTotal > waiting.length && (
              <li>… {version.toBuildTotal - waiting.length} more</li>
            )}
          </ul>
        </>
      )}
    </section>
  );
}

export const itemStates = (items: PlanVersionItem[]) =>
  items.map((i) => `${i.title || i.item} (${STATE_LABEL[i.state]})`).join("; ");

interface Drift {
  compared: number;
  /** How many there are of each list (the lists hold the first few). */
  totals?: { unplanned: number; missing: number; unconfirmed: number };
  unplanned: {
    from: string;
    to: string;
    via: { path: string; kind: string }[];
    next?: string;
  }[];
  missing: (DriftResult["missing"][number] & { next?: string })[];
  unconfirmed: (DriftResult["unconfirmed"][number] & { next?: string })[];
  /** The listed records' titles, by record ID. */
  titles?: Record<string, string>;
  /** The record edit that would make the plan say what the code does:
   * offered, applied only when the user confirms it. */
  change?: {
    revision: string;
    items: {
      item: string;
      connections?: { kind: string; to: string }[];
      disconnect?: { kind: string; to: string }[];
    }[];
    partial: boolean;
  };
}
interface DriftLeft {
  unplanned: number;
  missing: number;
  unconfirmed: number;
}

/** Where the code and the plan disagree about what connects to what. */
export function PlanDrift({
  plan,
  onSelect,
}: {
  plan: PlanStatus;
  onSelect: (id: string) => void;
}) {
  const read = usePanelRead<Drift>("code-graph/drift", plan.revision ?? "");
  const drift = read.data;
  const heading = useRef<HTMLHeadingElement>(null);
  const [confirming, setConfirming] = useState(false);
  const [left, setLeft] = useState<DriftLeft | null>(null);
  const [error, setError] = useState("");
  // Focus after the confirmation closes: back to "Apply to plan" after
  // Cancel, to the result after Apply (it stays while drift is read again).
  const refocus = useRef<"trigger" | "result" | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const result = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const target = refocus.current && { trigger, result }[refocus.current];
    if (!target?.current) return;
    target.current.focus();
    refocus.current = null;
  });
  // Applying is the view's main action; its confirmation holds it while open.
  const action = useOneAction();
  const confirm = (open: boolean, focus: "trigger" | "result" = "trigger") => {
    setConfirming(open);
    if (open) action.claim();
    else {
      action.release();
      refocus.current = focus;
    }
  };
  const title = (
    <h3 key="heading" ref={heading} tabIndex={-1}>
      Drift
    </h3>
  );
  const outcome = (
    <div key="outcome" ref={result} tabIndex={-1}>
      {left && (
        <p role="status">
          Applied. Drift left: {left.unplanned} unplanned, {left.missing}{" "}
          missing, {left.unconfirmed} unconfirmed.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
  // While drift is read again, an applied change's result stays (keyed, so
  // it keeps its focus when the lists return).
  if (!drift)
    return (
      <section aria-label="Plan and code drift">
        {title}
        {outcome}
        {read.error ? (
          <GraphReadError
            error={read.error}
            label="Retry drift comparison"
            retry={read.retry}
            focusTarget={heading}
          />
        ) : (
          <p className="muted" role="status">
            Comparing the plan with the code…
          </p>
        )}
      </section>
    );
  const change = drift.change;
  const apply = () =>
    api("code-graph/drift-fix", {
      revision: change!.revision,
      items: change!.items,
    })
      .then((value) => {
        setLeft((value as { driftAfter: DriftLeft }).driftAfter);
        setError("");
      })
      .catch((e: unknown) =>
        setError(e instanceof Error ? e.message : String(e)),
      )
      .finally(() => {
        confirm(false, "result");
        read.retry();
      });
  // Titles from the drift itself, then of the items this level shows.
  const titles = new Map<string, string>([
    ...Object.entries(drift.titles ?? {}),
    ...plan.toBuild.map((i) => ["plan:" + i.item, i.title] as const),
    ...plan.planned.map((i) => [i.record, i.title || i.item] as const),
    ...Object.values(plan.nodes).flatMap((n) =>
      n.list.map((i) => [i.record, i.title || i.item] as const),
    ),
  ]);
  const titled = (id: string) => {
    const title = titles.get("plan:" + id);
    return title ? `${id} (${title})` : id;
  };
  const named = (record: string) =>
    titles.get(record) ?? record.replace(/^plan:/, "");
  const item = (record: string) => (
    <button className="text-link" onClick={() => onSelect(record)}>
      {named(record)}
    </button>
  );
  const quiet =
    !drift.unplanned.length &&
    !drift.missing.length &&
    !drift.unconfirmed.length;
  return (
    <section aria-label="Plan and code drift">
      {title}
      {quiet && (
        <p className="muted">
          {drift.compared
            ? `The code matches the ${drift.compared} planned connections between built records.`
            : "No planned connection between built records to compare yet."}
        </p>
      )}
      {outcome}
      {/* The view's one main action: make the plan say what the code
          does. It comes first; the items it covers are listed below. */}
      {change &&
        (confirming ? (
          <div role="group" aria-label="Apply these plan changes?">
            <p>
              Apply these changes to the plan? They make it say what the code
              does{change.partial ? " for the records listed" : ""}.
            </p>
            <ul aria-label="Plan changes">
              {change.items.flatMap((c) => [
                ...(c.connections ?? []).map((x) => (
                  <li key={`+${c.item}${x.kind}${x.to}`}>
                    Connect {titled(c.item)} {x.kind} {titled(x.to)}
                  </li>
                )),
                ...(c.disconnect ?? []).map((x) => (
                  <li key={`-${c.item}${x.kind}${x.to}`}>
                    Disconnect {titled(c.item)} {x.kind} {titled(x.to)}
                  </li>
                )),
              ])}
            </ul>
            <button
              type="button"
              className={`button ${action.primary ? "primary" : "secondary"}`}
              onClick={() => void apply()}
            >
              Apply
            </button>{" "}
            <button
              type="button"
              className="button secondary"
              onClick={() => confirm(false)}
            >
              Cancel
            </button>
          </div>
        ) : (
          <button
            ref={trigger}
            type="button"
            className={`button ${action.idle ? "primary" : "secondary"}`}
            onClick={() => {
              setLeft(null);
              confirm(true);
            }}
          >
            Apply to plan
          </button>
        ))}
      {drift.unplanned.length > 0 && (
        <>
          <p>In the code, not in the plan:</p>
          <ul className="code-graph-plan-items">
            {drift.unplanned.map((d, i) => (
              <li key={i}>
                {item(d.from)} → {item(d.to)}{" "}
                <span className="muted">
                  {d.via.map((v) => `${v.kind} in ${v.path}`).join("; ")}
                </span>
                {d.next && (
                  <details className="drift-next">
                    <summary>What to do</summary>
                    <p className="muted">{d.next}</p>
                  </details>
                )}
              </li>
            ))}
            {(drift.totals?.unplanned ?? 0) > drift.unplanned.length && (
              <li>… {drift.totals!.unplanned - drift.unplanned.length} more</li>
            )}
          </ul>
        </>
      )}
      {drift.missing.length > 0 && (
        <>
          <p>Planned, not in the code:</p>
          <ul className="code-graph-plan-items">
            {drift.missing.map((d, i) => (
              <li key={i}>
                {item(d.from)} {d.kind} {item(d.to)}
                {driftEvidence(d, named)}
                {d.next && (
                  <details className="drift-next">
                    <summary>What to do</summary>
                    <p className="muted">{d.next}</p>
                  </details>
                )}
              </li>
            ))}
            {(drift.totals?.missing ?? 0) > drift.missing.length && (
              <li>… {drift.totals!.missing - drift.missing.length} more</li>
            )}
          </ul>
        </>
      )}
      {drift.unconfirmed.length > 0 && (
        <>
          <p>Not confirmed either way:</p>
          <ul className="code-graph-plan-items">
            {drift.unconfirmed.map((d, i) => (
              <li key={i}>
                {item(d.from)} {d.kind} {item(d.to)}{" "}
                <span className="muted">{d.reason}</span>
                {driftEvidence(d, named)}
                {d.next && (
                  <details className="drift-next">
                    <summary>What to do</summary>
                    <p className="muted">{d.next}</p>
                  </details>
                )}
              </li>
            ))}
            {(drift.totals?.unconfirmed ?? 0) > drift.unconfirmed.length && (
              <li>
                … {drift.totals!.unconfirmed - drift.unconfirmed.length} more
              </li>
            )}
          </ul>
        </>
      )}
    </section>
  );
}
