// SPDX-License-Identifier: MIT
// The plan in the code graph's panel: a version's progress, and the planned
// note of each item a node holds (what the design says it is for), shown
// beside the code's own note.
import { useEffect, useRef, useState } from "react";
import type {
  PlanItemDetail,
  PlanVersionItem,
} from "../../src/architecture/plan-versions-store";
import { api } from "./api";
import { GraphReadError } from "./GraphReadError";
import { usePanelRead } from "./usePanelRead";
import { QuestionAnswer } from "./QuestionAnswer";
import { PlannedEdit } from "./CodeGraphPlanForms";
import { STATE_LABEL, type PlanStatus } from "./code-graph-plan";
import { useOneAction } from "./OneAction";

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

export interface NoteVersion {
  id: string;
  titles: Record<string, string>;
  finished: boolean;
  showOpen: (() => void) | undefined;
}

type NoteOptions = {
  /** Opens an item's planning record, where offered. */
  onOpen?: ((item: string) => void) | undefined;
  /** The version viewed and the versions' titles: an item outside it says
   * which version last held it. */
  version?: NoteVersion | undefined;
  /** The plan revision read: a new one reads the notes again. */
  revision: string;
  /** Editing, where offered: the version's items and what to do once saved. */
  edit?: { items: PlanVersionItem[]; onSaved: () => void };
};

/** A failed note leaves the other notes and their edit forms in place. */
export function PlannedNotes({
  items,
  moreLinks = false,
  pending = false,
  ...options
}: NoteOptions & {
  items: string[];
  /** The linked list has more pages. */
  moreLinks?: boolean;
  /** More items may yet be found: no "nothing links here" until then. */
  pending?: boolean;
}) {
  return (
    <section aria-label="Planned" aria-busy={pending}>
      <h3>Planned</h3>
      {items.length > 0 && options.version?.finished && (
        <p className="muted">
          Notes in a finished version are read-only.{" "}
          {options.version.showOpen && (
            <button
              type="button"
              className="text-link"
              onClick={options.version.showOpen}
            >
              Switch to open version
            </button>
          )}
        </p>
      )}
      {!items.length && (
        <p className="muted">
          {pending ? "Loading…" : "No planned record links to this code."}
        </p>
      )}
      {items.slice(0, 3).map((item) => (
        <PlannedNote key={item} item={item} {...options} />
      ))}
      {items.length > 3 && (
        <p className="muted">
          {moreLinks
            ? "Showing the first 3 planned notes."
            : `and ${items.length - 3} more planned items.`}
        </p>
      )}
    </section>
  );
}

function PlannedNote({
  item,
  onOpen,
  version,
  revision,
  edit,
}: NoteOptions & { item: string }) {
  // Keep a note during a refresh of the same version. Changing the
  // version changes the request path, so its old note is never shown.
  const asOf = version ? "&version=" + encodeURIComponent(version.id) : "";
  const read = usePanelRead<PlanItemDetail & { connectionsTotal?: number }>(
    "code-graph/plan-item?item=" + encodeURIComponent(item) + asOf,
    revision,
  );
  if (read.error)
    return (
      <GraphReadError
        error={read.error}
        label={`Retry note ${item}`}
        retry={read.retry}
      />
    );
  const d = read.last;
  if (!d)
    return (
      <p className="muted" aria-busy="true">
        Loading…
      </p>
    );
  return (
    <article aria-busy={!read.data} className="code-graph-planned">
      <strong>{d.title || d.item}</strong>{" "}
      {onOpen && (
        <button className="text-link" onClick={() => onOpen(d.item)}>
          Open record {d.item}
        </button>
      )}{" "}
      <span className="muted">
        {d.kind} · {d.status}
        {outside(d, version)}
      </span>
      <p className={d.note ? "code-graph-note" : "muted"}>
        {d.note || "No planned note."}
      </p>
      {d.acceptance && (
        <p className="code-graph-note">
          <em>Done when:</em> {d.acceptance}
        </p>
      )}
      {d.answeredBy && d.status !== "superseded" && (
        <QuestionAnswer
          answers={d.answeredBy}
          inspect={onOpen ? (id) => onOpen(id.slice(5)) : undefined}
          limit={6}
        />
      )}
      {d.connections.length > 0 && (
        <p className="muted">
          Planned connections:{" "}
          {d.connections
            .slice(0, 6)
            .map(
              (c) =>
                `${c.direction === "out" ? "→" : "←"} ${c.target} (${c.kind})`,
            )
            .join(", ")}
          {(d.connectionsTotal ?? d.connections.length) > 6
            ? ` and ${(d.connectionsTotal ?? d.connections.length) - 6} more`
            : ""}
        </p>
      )}
      {edit && !version?.finished && (
        <PlannedEdit
          item={d.item}
          note={d.note}
          acceptance={d.acceptance}
          items={edit.items}
          onSaved={edit.onSaved}
        />
      )}
    </article>
  );
}

/** Where an item outside the viewed version was last planned, e.g. " · built in v1". */
function outside(detail: PlanItemDetail, version: NoteVersion | undefined) {
  if (!version || detail.versions.some((v) => v.version === version.id))
    return "";
  const last = detail.versions.at(-1);
  return last
    ? ` · ${STATE_LABEL[last.state]} in ${version.titles[last.version] || last.version}`
    : "";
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
  missing: {
    from: string;
    to: string;
    kind: string;
    codeKinds?: string[];
    next?: string;
  }[];
  unconfirmed: {
    from: string;
    to: string;
    kind: string;
    reason: string;
    next?: string;
  }[];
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
  const revision = plan.revision ?? "";
  const [read, setRead] = useState<{ key: string; drift: Drift } | null>(null);
  // Read again after the offered change is applied.
  const [applied, setApplied] = useState(0);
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
  const key = `${revision}\n${applied}`;
  useEffect(() => {
    const abort = new AbortController();
    api("code-graph/drift", undefined, abort.signal)
      .then((d) => setRead({ key, drift: d as Drift }))
      .catch(() => {});
    return () => abort.abort();
  }, [key]);
  const drift = read?.key === key ? read.drift : null;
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
    return left || error ? (
      <section aria-label="Plan and code drift">
        <h3 key="heading">Drift</h3>
        {outcome}
      </section>
    ) : null;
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
        setApplied((n) => n + 1);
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
  const item = (record: string) => (
    <button className="text-link" onClick={() => onSelect(record)}>
      {titles.get(record) ?? record.replace(/^plan:/, "")}
    </button>
  );
  const quiet =
    !drift.unplanned.length &&
    !drift.missing.length &&
    !drift.unconfirmed.length;
  return (
    <section aria-label="Plan and code drift">
      <h3 key="heading">Drift</h3>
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
                {d.codeKinds &&
                  ` (the code shows: ${d.codeKinds.join(", ") || "other links"})`}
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
