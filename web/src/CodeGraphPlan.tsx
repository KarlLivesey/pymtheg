// SPDX-License-Identifier: MIT
// The plan in the code graph's panel: a version's progress, and the planned
// note of each item a node holds (what the design says it is for), shown
// beside the code's own note.
import { useEffect, useState } from "react";
import type {
  PlanItemDetail,
  PlanVersionItem,
} from "../../src/architecture/plan-versions-store";
import { api } from "./api";
import { PlannedEdit } from "./CodeGraphPlanForms";
import { STATE_LABEL, type PlanStatus } from "./code-graph-plan";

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
      <h3>
        Plan {version.title || version.id}
        {version.status === "finished" ? " (finished)" : ""}
      </h3>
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
          <h4>Still to build</h4>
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

/** The planned notes of up to three items, read one by one. */
export function PlannedNotes({
  items,
  onOpen,
  total = items.length,
  pending = false,
  version,
  revision,
  edit,
}: {
  items: string[];
  /** Opens an item's planning record, where offered. */
  onOpen?: ((item: string) => void) | undefined;
  /** How many there are, when `items` is a first page. */
  total?: number;
  /** More items may yet be found: no "nothing links here" until then. */
  pending?: boolean;
  /** The version viewed and the versions' titles: an item outside it says
   * which version last held it. */
  version?: { id: string; titles: Record<string, string> } | undefined;
  /** The plan revision read: a new one reads the notes again. */
  revision: string;
  /** Editing, where offered: the version's items and what to do once saved. */
  edit?: { items: PlanVersionItem[]; onSaved: () => void };
}) {
  // Notes as the viewed version shaped them.
  const asOf = version ? "&version=" + encodeURIComponent(version.id) : "";
  const shown = items.slice(0, 3).join(" ");
  const key = items.length ? revision + asOf + " " + shown : "";
  const [read, setRead] = useState<{
    key: string;
    /** The items read, so a re-read of the same ones keeps them on screen. */
    shown: string;
    details: (PlanItemDetail & { connectionsTotal?: number })[];
    error?: string;
  }>({ key: "", shown: "", details: [] });
  useEffect(() => {
    if (!key) return;
    const abort = new AbortController();
    Promise.all(
      key
        .split(" ")
        .slice(1)
        .map((item) =>
          api(
            "code-graph/plan-item?item=" + encodeURIComponent(item) + asOf,
            undefined,
            abort.signal,
          ),
        ),
    )
      .then((details) =>
        setRead({
          key,
          shown,
          details: details as (PlanItemDetail & {
            connectionsTotal?: number;
          })[],
        }),
      )
      .catch((e) => {
        if (!abort.signal.aborted)
          setRead({ key, shown, details: [], error: String(e) });
      });
    return () => abort.abort();
  }, [key, asOf, shown]);
  // A new revision reads the same items again: their notes stay on screen
  // meanwhile instead of giving way to "Loading…".
  const current =
    read.key === key || (read.shown === shown && !read.error) ? read : null;
  return (
    <section aria-label="Planned" aria-busy={!!key && read.key !== key}>
      <h4>Planned</h4>
      {!items.length && !pending && (
        <p className="muted">No planned item links to this code.</p>
      )}
      {((items.length > 0 && !current) || (!items.length && pending)) && (
        <p className="muted">Loading…</p>
      )}
      {current?.error && (
        <p className="message error-message">{current.error}</p>
      )}
      {current?.details.map((d) => (
        <article key={d.item} className="code-graph-planned">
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
          {edit && (
            <PlannedEdit
              key={revision}
              item={d.item}
              note={d.note}
              items={edit.items}
              onSaved={edit.onSaved}
            />
          )}
        </article>
      ))}
      {total > 3 && (
        <p className="muted">and {total - 3} more planned items.</p>
      )}
    </section>
  );
}

/** Where an item outside the viewed version was last planned, e.g. " · built in v1". */
function outside(
  detail: PlanItemDetail,
  version: { id: string; titles: Record<string, string> } | undefined,
) {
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
    /** The planned connection kinds the code shows (none: general links). */
    kinds: string[];
    via: { path: string; kind: string }[];
  }[];
  missing: { from: string; to: string; kind: string; codeKinds?: string[] }[];
  unconfirmed: { from: string; to: string; kind: string; reason: string }[];
  /** The listed records' titles, by record ID. */
  titles?: Record<string, string>;
}

/** Where the code and the plan disagree about what connects to what. */
export function PlanDrift({
  plan,
  onSelect,
  onChanged,
}: {
  plan: PlanStatus;
  onSelect: (id: string) => void;
  /** After a drift row is taken into or out of the plan. */
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  // Bring the plan in line with the code: adopt a connection the code has,
  // or retire one it does not (an edit of the record the row starts from).
  const change = (body: Record<string, unknown>) => {
    setBusy(true);
    setFailed("");
    api("code-graph/plan-edit", body)
      .then(onChanged)
      .catch((e: unknown) => setFailed(String(e)))
      .finally(() => setBusy(false));
  };
  const revision = plan.revision ?? "";
  const [read, setRead] = useState<{ revision: string; drift: Drift } | null>(
    null,
  );
  useEffect(() => {
    const abort = new AbortController();
    api("code-graph/drift", undefined, abort.signal)
      .then((d) => setRead({ revision, drift: d as Drift }))
      .catch(() => {});
    return () => abort.abort();
  }, [revision]);
  const drift = read?.revision === revision ? read.drift : null;
  if (!drift) return null;
  // Titles from the drift itself, then of the items this level shows.
  const titles = new Map<string, string>([
    ...Object.entries(drift.titles ?? {}),
    ...plan.toBuild.map((i) => ["plan:" + i.item, i.title] as const),
    ...plan.planned.map((i) => [i.record, i.title || i.item] as const),
    ...Object.values(plan.nodes).flatMap((n) =>
      n.list.map((i) => [i.record, i.title || i.item] as const),
    ),
  ]);
  const name = (record: string) =>
    titles.get(record) ?? record.replace(/^plan:/, "");
  const bare = (record: string) => record.replace(/^plan:/, "");
  const item = (record: string) => (
    <button className="text-link" onClick={() => onSelect(record)}>
      {name(record)}
    </button>
  );
  const quiet =
    !drift.unplanned.length &&
    !drift.missing.length &&
    !drift.unconfirmed.length;
  return (
    <section aria-label="Plan and code drift">
      <h4>Drift</h4>
      {failed && (
        <p className="message error-message" role="alert">
          {failed}
        </p>
      )}
      {quiet && (
        <p className="muted">
          {drift.compared
            ? `The code matches the ${drift.compared} planned connections between built items.`
            : "No planned connection between built items to compare yet."}
        </p>
      )}
      {drift.unplanned.length > 0 && (
        <>
          <p>In the code, not in the plan:</p>
          <ul className="code-graph-plan-items">
            {drift.unplanned.map((d, i) => (
              <li key={i}>
                {item(d.from)} → {item(d.to)}{" "}
                <span className="muted">
                  {d.via.map((v) => `${v.kind} in ${v.path}`).join("; ")}
                </span>{" "}
                {(d.kinds.length ? d.kinds : ["depends-on"]).map((kind) => (
                  <button
                    key={kind}
                    className="button secondary"
                    disabled={busy}
                    aria-label={`Plan ${name(d.from)} ${kind} ${name(d.to)}`}
                    onClick={() =>
                      change({
                        item: bare(d.from),
                        connect: { kind, to: bare(d.to) },
                      })
                    }
                  >
                    Add to the plan ({kind})
                  </button>
                ))}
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
                  ` (the code shows: ${d.codeKinds.join(", ") || "other links"})`}{" "}
                <button
                  className="button secondary"
                  disabled={busy}
                  aria-label={`Take ${name(d.from)} ${d.kind} ${name(d.to)} out of the plan`}
                  onClick={() =>
                    change({
                      item: bare(d.from),
                      disconnect: { kind: d.kind, to: bare(d.to) },
                    })
                  }
                >
                  Remove from the plan
                </button>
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
