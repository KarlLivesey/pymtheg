// SPDX-License-Identifier: MIT
// Studio's first screen: the design at a glance. One dense page of tiles,
// each opening the view that holds its detail. Every count comes from one
// bounded read (`GET /api/overview`); the design files and declarations come
// from the workspace and its latest check.
import { useEffect, useState } from "react";
import type { Report } from "../../src/reporting/report";
import type { SymbolView } from "../../src/studio/protocol";
import type {
  StudioOverview,
  StudioOverviewChecks,
} from "../../src/studio/overview-protocol";
import { api } from "./api";
import { reportCounts } from "./app-helpers";
import { shownRecordId } from "./display";

/** Where a tile leads: an Architecture tab (optionally filtered by record
 * kind or state), one record, the code graph, or the design editor. */
export type OverviewTarget =
  | { to: "architecture"; view: string; kind?: string; state?: string }
  | { to: "record"; id: string }
  | { to: "code-graph" }
  /** The design editor, optionally on one of its analysis tabs. */
  | { to: "editor"; tab?: "structure" };

const words = (s: string) => s.replaceAll("_", " ").replaceAll("-", " ");

export function Overview({
  designFiles,
  symbols,
  report,
  changes,
  onOpen,
  onSetup,
  onConnect,
}: {
  /** The project's design (.pym) files. */
  designFiles: number;
  /** Declarations of the latest check. */
  symbols: readonly SymbolView[];
  /** The latest check's report: its design findings and pending checks. */
  report: Report | null;
  /** Counts planning store changes: each reads the overview again. */
  changes: number;
  onOpen: (target: OverviewTarget) => void;
  /** Present when the folder is not a Pymtheg project yet. */
  onSetup?: (() => void) | undefined;
  onConnect: () => void;
}) {
  const [data, setData] = useState<StudioOverview | null>(null);
  // Issues and review checks read every record: asked for beside the rest,
  // so the other tiles show first.
  const [checks, setChecks] = useState<StudioOverviewChecks | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const request = new AbortController();
    const read = <T,>(path: string, show: (value: T) => void) =>
      api(path, undefined, request.signal)
        .then((value) => show(value as T))
        .catch((e: unknown) => {
          if (!request.signal.aborted) setError(String(e));
        });
    void read<StudioOverview>("overview", setData);
    void read<StudioOverviewChecks>("overview/checks", setChecks);
    return () => request.abort();
  }, [changes]);
  const checked = reportCounts(report);
  const declarations = new Map<string, number>();
  for (const s of symbols)
    declarations.set(s.kind, (declarations.get(s.kind) ?? 0) + 1);
  if (error)
    return (
      <section className="overview" aria-label="Overview">
        <p className="message error-message">{error}</p>
      </section>
    );
  if (!data)
    return (
      <section className="overview" aria-label="Overview" aria-busy="true">
        <p role="status">Loading overview…</p>
      </section>
    );
  const record = (id: string, label: string) => (
    <button
      className="overview-link"
      onClick={() => onOpen({ to: "record", id })}
    >
      <code>{shownRecordId(id)}</code> {label}
    </button>
  );
  const failed = (part: string) => {
    const why = data.errors[part] ?? checks?.errors[part];
    return why && <p className="overview-error">Not read: {why}</p>;
  };
  if (!data.available && !designFiles)
    return (
      <section className="overview" aria-label="Overview">
        <div className="overview-tile overview-first-steps">
          <h2>Get started</h2>
          <div className="overview-actions">
            {onSetup && (
              <button className="button primary" onClick={onSetup}>
                Set up this project
              </button>
            )}
            <button className="button secondary" onClick={onConnect}>
              Connect agent
            </button>
            <button
              className="button secondary"
              onClick={() => onOpen({ to: "architecture", view: "records" })}
            >
              Import or add documents
            </button>
            <button
              className="button secondary"
              onClick={() => onOpen({ to: "editor" })}
            >
              New design file
            </button>
          </div>
        </div>
      </section>
    );
  const records = data.design?.records ?? [];
  const recordTotal = records.reduce((n, r) => n + r.count, 0);
  const byKind = new Map<string, { count: number; statuses: string[] }>();
  for (const r of records) {
    const shown = byKind.get(r.kind) ?? { count: 0, statuses: [] };
    shown.count += r.count;
    shown.statuses.push(`${r.count} ${words(r.status)}`);
    byKind.set(r.kind, shown);
  }
  const version = data.version;
  const code = data.code;
  // Records shown as planned, as Records' Planned filter lists them.
  const shownPlanned = records
    .filter((r) => r.status === "planned")
    .reduce((n, r) => n + r.count, 0);
  const drifted = code
    ? code.links.changed + code.links.moved + code.links.ambiguous
    : 0;
  return (
    <section className="overview" aria-label="Overview">
      <article className="overview-tile" aria-label="Design">
        <h2>Design</h2>
        <div className="overview-counts">
          <button onClick={() => onOpen({ to: "editor" })}>
            <strong>{designFiles}</strong> design files
          </button>
          <button
            onClick={() => onOpen({ to: "architecture", view: "documents" })}
          >
            <strong>{data.design?.documents ?? 0}</strong> documents
          </button>
          <button
            onClick={() => onOpen({ to: "architecture", view: "records" })}
          >
            <strong>{recordTotal}</strong> records
          </button>
        </div>
        {byKind.size > 0 && (
          <div className="overview-chips" aria-label="Records by kind">
            {[...byKind].map(([kind, shown]) => (
              <button
                key={kind}
                title={shown.statuses.join(", ")}
                onClick={() =>
                  onOpen({ to: "architecture", view: "records", kind })
                }
              >
                <strong>{shown.count}</strong> {words(kind)}
                <small>{shown.statuses.join(" · ")}</small>
              </button>
            ))}
          </div>
        )}
        {declarations.size > 0 && (
          <div className="overview-chips" aria-label="Declarations checked">
            <span className="overview-sub">Last check</span>
            {[...declarations].map(([kind, count]) => (
              <button
                key={kind}
                title="Where each one sits: its dependencies and consumers"
                onClick={() => onOpen({ to: "editor", tab: "structure" })}
              >
                <strong>{count}</strong> {words(kind)}
              </button>
            ))}
          </div>
        )}
        {failed("architecture")}
      </article>
      <article className="overview-tile" aria-label="Plan version">
        <h2>
          Plan version
          {version && (
            <span className="overview-sub">
              {version.title || version.id} · {version.status}
            </span>
          )}
        </h2>
        {version ? (
          <>
            <div
              className="overview-bar"
              role="img"
              aria-label={`${version.progress.built} built, ${version.progress.accepted} accepted, ${version.progress.planned} planned, ${version.progress.unverified} unverified of ${version.progress.total}`}
            >
              {(["built", "accepted", "unverified", "planned"] as const).map(
                (state) =>
                  version.progress[state] > 0 && (
                    <span
                      key={state}
                      className={`overview-bar-${state}`}
                      style={{ flexGrow: version.progress[state] }}
                    />
                  ),
              )}
            </div>
            <div className="overview-counts">
              {(["built", "accepted", "unverified", "planned"] as const).map(
                (state) => (
                  <button
                    key={state}
                    onClick={() =>
                      onOpen({ to: "architecture", view: "versions" })
                    }
                  >
                    <strong>{version.progress[state]}</strong> {state}
                  </button>
                ),
              )}
            </div>
            {version.toBuild.length > 0 && (
              <ul className="overview-list" aria-label="Next to build">
                {version.toBuild.map((i) => (
                  <li key={i.item}>
                    {record("plan:" + i.item, i.title)}
                    {!i.ready && <small> waits</small>}
                  </li>
                ))}
                {version.toBuildTotal > version.toBuild.length && (
                  <li className="muted">
                    +{version.toBuildTotal - version.toBuild.length} more
                  </li>
                )}
              </ul>
            )}
          </>
        ) : (
          // Plan versions needs a stored plan: without one, a first record.
          <button
            className="overview-link"
            onClick={() =>
              onOpen({
                to: "architecture",
                view: data.available ? "versions" : "records",
              })
            }
          >
            {data.available
              ? "No version yet: start one"
              : "No plan yet: add a planning record"}
          </button>
        )}
        {failed("version")}
      </article>
      <article className="overview-tile" aria-label="Design to code">
        <h2>
          Design to code
          {code && !code.indexed && (
            <span className="overview-sub">code not indexed</span>
          )}
        </h2>
        {code && (
          <>
            <div className="overview-counts">
              {/* Links by state: counts only (each one listed below or in
                  Needs attention). */}
              <span className="overview-count">
                <strong>{code.links.ok}</strong> linked
              </span>
              <span
                className={`overview-count ${drifted ? "overview-warn" : ""}`}
              >
                <strong>{drifted}</strong> drifted
              </span>
              <span
                className={`overview-count ${code.links.missing ? "overview-bad" : ""}`}
              >
                <strong>{code.links.missing}</strong> broken
              </span>
              {/* The records Records shows as planned: its Planned filter. */}
              <button
                onClick={() =>
                  onOpen({
                    to: "architecture",
                    view: "records",
                    state: "planned",
                  })
                }
              >
                <strong>{shownPlanned}</strong> planned, not built
              </button>
            </div>
            {code.worst.length > 0 && (
              <ul className="overview-list" aria-label="Links to check">
                {code.worst.map((w, i) => (
                  <li key={i}>
                    <span className={`overview-state ${w.state}`}>
                      {w.state}
                    </span>{" "}
                    {record("plan:" + w.item, w.title)} <small>{w.path}</small>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {failed("plan")}
      </article>
      <article className="overview-tile" aria-label="Findings and checks">
        <h2>
          Findings and checks
          {!checks && <span className="overview-sub">counting…</span>}
        </h2>
        {report && (
          <div className="overview-counts" aria-label="Last check">
            <button
              className={
                checked.issues
                  ? "overview-bad"
                  : checked.findings
                    ? "overview-warn"
                    : ""
              }
              onClick={() => onOpen({ to: "editor" })}
            >
              <strong>{checked.findings}</strong> design findings
            </button>
            <button
              className={checked.pending ? "overview-warn" : ""}
              onClick={() => onOpen({ to: "editor" })}
            >
              <strong>{checked.pending}</strong> pending checks
            </button>
          </div>
        )}
        <div className="overview-counts">
          <button
            className={checks?.issues?.total ? "overview-warn" : ""}
            onClick={() => onOpen({ to: "architecture", view: "work" })}
          >
            <strong>{checks?.issues?.total ?? 0}</strong> need attention
          </button>
          <button
            className={checks?.checks?.open ? "overview-warn" : ""}
            onClick={() => onOpen({ to: "architecture", view: "versions" })}
          >
            <strong>{checks?.checks?.open ?? 0}</strong> of{" "}
            {checks?.checks?.total ?? 0} review gates open
          </button>
        </div>
        {checks?.issues && checks.issues.total > 0 && (
          <>
            <div
              className="overview-chips"
              aria-label="Needing attention, by kind"
            >
              {/* Counts only: Needs attention lists them all. */}
              {Object.entries(checks.issues.byKind).map(([kind, count]) => (
                <span key={kind} className="overview-count">
                  <strong>{count}</strong> {words(kind)}
                </span>
              ))}
            </div>
            <ul className="overview-list" aria-label="First needing attention">
              {checks.issues.first.map((i, n) => (
                <li key={n}>{record(i.id, i.message)}</li>
              ))}
            </ul>
          </>
        )}
        {failed("issues")}
        {failed("checks")}
      </article>
      <article className="overview-tile" aria-label="Recent changes">
        <h2>
          Recent changes
          {data.history && (
            <span className="overview-sub">{data.history.total} saved</span>
          )}
        </h2>
        <ul className="overview-list">
          {data.history?.items.map((r) => (
            <li key={r.id}>
              <button
                className="overview-link"
                onClick={() => onOpen({ to: "architecture", view: "changes" })}
              >
                {r.label}
              </button>{" "}
              <small>{new Date(r.created).toLocaleString()}</small>
            </li>
          ))}
        </ul>
      </article>
    </section>
  );
}
