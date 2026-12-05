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
import { plannedNode, STATE_LABEL, type PlanStatus } from "./code-graph-plan";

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
  const waiting = version.items.filter((i) => i.state === "planned");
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
          <h4>Still planned</h4>
          <ul className="code-graph-plan-items">
            {waiting.slice(0, 12).map((item) => (
              <li key={item.item}>
                {item.links.length === 0 ? (
                  <button
                    className="text-link"
                    onClick={() => onSelect(plannedNode(item))}
                  >
                    {item.title || item.item}
                  </button>
                ) : (
                  item.title || item.item
                )}
              </li>
            ))}
            {waiting.length > 12 && <li>… {waiting.length - 12} more</li>}
          </ul>
        </>
      )}
    </section>
  );
}

/** The planned notes of up to three items, read one by one. */
export function PlannedNotes({
  items,
  revision,
  edit,
}: {
  items: string[];
  /** The plan revision read: a new one reads the notes again. */
  revision: string;
  /** Editing, where offered: the version's items and what to do once saved. */
  edit?: { items: PlanVersionItem[]; onSaved: () => void };
}) {
  const key = items.length ? revision + " " + items.slice(0, 3).join(" ") : "";
  const [read, setRead] = useState<{
    key: string;
    details: PlanItemDetail[];
    error?: string;
  }>({ key: "", details: [] });
  useEffect(() => {
    if (!key) return;
    const abort = new AbortController();
    Promise.all(
      key
        .split(" ")
        .slice(1)
        .map((item) =>
          api(
            "code-graph/plan-item?item=" + encodeURIComponent(item),
            undefined,
            abort.signal,
          ),
        ),
    )
      .then((details) => setRead({ key, details: details as PlanItemDetail[] }))
      .catch((e) => {
        if (!abort.signal.aborted)
          setRead({ key, details: [], error: String(e) });
      });
    return () => abort.abort();
  }, [key]);
  const current = read.key === key ? read : null;
  return (
    <section aria-label="Planned">
      <h4>Planned</h4>
      {!items.length && (
        <p className="muted">No planned item links to this code.</p>
      )}
      {items.length > 0 && !current && <p className="muted">Loading…</p>}
      {current?.error && (
        <p className="message error-message">{current.error}</p>
      )}
      {current?.details.map((d) => (
        <article key={d.item} className="code-graph-planned">
          <strong>{d.title || d.item}</strong>{" "}
          <span className="muted">
            {d.kind} · {d.status}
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
      {items.length > 3 && (
        <p className="muted">and {items.length - 3} more planned items.</p>
      )}
    </section>
  );
}

export const itemStates = (items: PlanVersionItem[]) =>
  items.map((i) => `${i.title || i.item} (${STATE_LABEL[i.state]})`).join("; ");
