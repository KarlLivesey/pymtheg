// SPDX-License-Identifier: MIT
// Studio's first screen: the design at a glance. Cards of compact rows, each
// opening the view that holds its detail, with colour only where something
// needs attention. Three parts are read together and shown as each arrives
// (overview-protocol.ts); rows still to come show as placeholders, and a
// part that could not be read says why. The design files and
// declarations come from the workspace and its latest check.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { Report } from "../../src/reporting/report";
import type { SymbolView } from "../../src/studio/protocol";
import type {
  StudioOverview,
  StudioOverviewChecks,
  StudioOverviewProgress,
} from "../../src/studio/overview-protocol";
import { api } from "./api";
import type { RunContext } from "./run-context";
import { reportCounts } from "./app-helpers";
import { shownRecordId } from "./display";

/** Where a row leads: an Architecture tab (optionally filtered by record
 * kind or state), one record, the code or design graph, or the design
 * editor. */
export type OverviewTarget =
  | { to: "architecture"; view: string; kind?: string; state?: string }
  | { to: "record"; id: string }
  | { to: "code-graph" }
  | { to: "design-graph" }
  | { to: "editor"; view?: "findings" | "evidence" };

const words = (s: string) => s.replaceAll("_", " ").replaceAll("-", " ");
/** Declaration kinds as a sentence names them. */
const kindWords: Record<string, string> = { op: "operation" };
/** "1 flow", "4 flows", "2 processes". */
export function counted(count: number, kind: string) {
  const word = kindWords[kind] ?? words(kind);
  if (count === 1) return `${count} ${word}`;
  return `${count} ${/(s|x|ch|sh)$/.test(word) ? word + "es" : word + "s"}`;
}
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** "2 min ago", "yesterday", from an ISO time. */
export function ago(iso: string, now = Date.now()) {
  const seconds = Math.round((new Date(iso).getTime() - now) / 1000);
  const say = new Intl.RelativeTimeFormat(undefined, {
    numeric: "auto",
    style: "short",
  });
  for (const [unit, size] of [
    ["day", 86400],
    ["hour", 3600],
    ["minute", 60],
  ] as const)
    if (Math.abs(seconds) >= size)
      return say.format(Math.round(seconds / size), unit);
  return say.format(seconds, "second");
}

/** Reads one part once `ready`, again on each planning change: its
 * answer, or why it could not be read, and the change (`round`) that
 * answer belongs to, so parts read together are shown only together. */
function usePart<T>(path: string, changes: number, ready = true) {
  const [part, setPart] = useState<{
    value: T | null;
    error: string;
    round: number;
  }>({ value: null, error: "", round: -1 });
  const [notice, setNotice] = useState<{ round: number; message: string }>();
  useEffect(() => {
    if (!ready) return;
    const request = new AbortController();
    api(
      path,
      undefined,
      request.signal,
      path === "overview/checks"
        ? (message) => {
            if (!request.signal.aborted) setNotice({ round: changes, message });
          }
        : undefined,
    )
      .then((answer) => {
        if (!request.signal.aborted)
          setPart({ value: answer as T, error: "", round: changes });
      })
      .catch((e: unknown) => {
        if (request.signal.aborted) return;
        // A failed read leaves no older answer on show.
        setPart({ value: null, error: String(e), round: changes });
      });
    return () => request.abort();
  }, [path, changes, ready]);
  return {
    ...part,
    pending: part.round !== changes,
    message: notice?.round === changes ? notice.message : undefined,
  };
}

/** One row: a label, an optional note, and its number on the right. */
function Row({
  label,
  note,
  value,
  tone,
  onClick,
}: {
  label: ReactNode;
  note?: ReactNode;
  value: ReactNode;
  tone?: "warn" | "bad" | "" | undefined;
  /** Opens the view listing exactly what the row counts; without it the
   * row is a count only. */
  onClick?: (() => void) | undefined;
}) {
  const content = (
    <>
      <span>
        {label}
        {note && <small>{note}</small>}
      </span>
      <strong>{value}</strong>
    </>
  );
  return (
    <li>
      {onClick ? (
        <button className={`overview-row ${tone ?? ""}`} onClick={onClick}>
          {content}
        </button>
      ) : (
        <div className={`overview-row ${tone ?? ""}`}>{content}</div>
      )}
    </li>
  );
}
/** Placeholder rows while a part is read; why it was not, when it failed
 * (nothing older is shown in its place). */
const Pending = ({ rows = 3, error }: { rows?: number; error: string }) =>
  error ? (
    <p className="overview-error">Not read: {error}</p>
  ) : (
    <ul className="overview-rows" aria-hidden="true">
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} className="overview-skeleton" />
      ))}
    </ul>
  );

export function Overview({
  designFiles,
  symbols,
  report,
  evidence,
  onCheck,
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
  evidence: RunContext;
  onCheck: (() => void) | undefined;
  /** Counts planning store changes: each reads the overview again. */
  changes: number;
  onOpen: (target: OverviewTarget) => void;
  /** Present when the folder is not a Pymtheg project yet. */
  onSetup?: (() => void) | undefined;
  onConnect: () => void;
}) {
  const [retry, setRetry] = useState(0);
  const round = changes + retry;
  const overview = usePart<StudioOverview>("overview", round);
  const data = overview.value;
  const recordTotal = (data?.kinds ?? []).reduce((n, k) => n + k.count, 0);
  // The parts that read every record (statuses from code, version
  // progress, issues) are asked for as soon as the counts have answered,
  // whatever the design's size: the server reads one at a time, so the
  // counts paint first, and each card fills when its own part answers.
  const countsRead = !!data || !!overview.error;
  const progressRead = usePart<StudioOverviewProgress>(
    "overview/progress",
    round,
    countsRead,
  );
  // Statuses and version progress go with the counts of the same planning
  // change: while one has answered for a newer change than the other,
  // they wait as placeholders rather than show old beside new.
  const progress =
    progressRead.round === overview.round
      ? progressRead
      : { value: null, error: "", round: overview.round };
  const checks = usePart<StudioOverviewChecks>(
    "overview/checks",
    round,
    countsRead,
  );
  // Planning cards arrive separately from the selected design run.
  const checked = useMemo(() => reportCounts(report), [report]);
  const declarations = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { kind } of symbols)
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
    return [...counts].map(([kind, count]) => counted(count, kind)).join(", ");
  }, [symbols]);
  const failed = (part: string) => {
    const why =
      data?.errors[part] ??
      progress.value?.errors[part] ??
      checks.value?.errors[part];
    return why && <p className="overview-error">Not read: {why}</p>;
  };
  const record = (id: string, label: string, note?: string) => (
    <li>
      <button
        className="overview-link"
        onClick={() => onOpen({ to: "record", id })}
      >
        <code>{shownRecordId(id)}</code> {label}
      </button>
      {note && <small> {note}</small>}
    </li>
  );
  if (
    data &&
    !data.available &&
    !designFiles &&
    !Object.keys(data.errors).length
  )
    return (
      <section className="overview overview-empty" aria-label="Overview">
        <article className="overview-card" aria-label="Get started">
          <h1 className="overview-title">Get started</h1>
          <p>
            Pymtheg needs a project to keep the design in, an agent to work with
            it, and a design to check.
          </p>
          <ol className="overview-steps">
            <li>
              {onSetup ? (
                <button className="button primary" onClick={onSetup}>
                  Set up this project
                </button>
              ) : (
                <span>Project set up</span>
              )}
            </li>
            <li>
              <button className="button secondary" onClick={onConnect}>
                Connect agent
              </button>
            </li>
            <li>
              <button
                className="button secondary"
                onClick={() => onOpen({ to: "architecture", view: "records" })}
              >
                Import documents
              </button>{" "}
              or{" "}
              <button
                className="button secondary"
                onClick={() => onOpen({ to: "editor" })}
              >
                write a design
              </button>
            </li>
          </ol>
        </article>
      </section>
    );
  // Each kind's count, and its statuses as Records shows them once read.
  const records = progress.value?.records ?? null;
  const byKind = new Map<string, { count: number; statuses: string[] }>(
    (data?.kinds ?? []).map((k) => [k.kind, { count: k.count, statuses: [] }]),
  );
  for (const r of records ?? [])
    byKind.get(r.kind)?.statuses.push(`${r.count} ${words(r.status)}`);
  const version = progress.value?.version ?? null;
  const done = version ? version.progress.built + version.progress.accepted : 0;
  const code = data?.code ?? null;
  // Records shown with `state`, as Records' filter for it lists them.
  const shownStatus = (state: string) =>
    (records ?? [])
      .filter((r) => r.status === state)
      .reduce((n, r) => n + r.count, 0);
  const drifted = code
    ? code.links.changed + code.links.moved + code.links.ambiguous
    : 0;
  const status =
    checks.pending && checks.message
      ? checks.message
      : overview.pending
        ? "Reading design records and recent saves…"
        : checks.pending
          ? "Checking planning gaps…"
          : progressRead.pending
            ? "Checking plan progress and documents…"
            : "";
  const hasError = [overview, progressRead, checks].some(
    (part) => part.error || Object.keys(part.value?.errors ?? {}).length > 0,
  );
  const gates = checks.value?.checks;
  const issues = checks.value?.issues;
  return (
    <section className="overview" aria-label="Overview">
      <h1 className="view-title overview-title">Overview</h1>
      {status && (
        <p className="message notice-message" role="status">
          {status}
        </p>
      )}
      {hasError && (
        <div className="message">
          <button className="button" onClick={() => setRetry((n) => n + 1)}>
            Retry overview checks
          </button>
        </div>
      )}
      <article className="overview-card" aria-label="Design">
        <h2>Design</h2>
        {data && !data.errors.plan ? (
          // What the design holds, each figure opening where it is listed.
          <p className="overview-headline design-counts">
            <button
              className="overview-link"
              onClick={() => onOpen({ to: "architecture", view: "records" })}
            >
              <strong>{recordTotal}</strong> records
            </button>
            <button
              className="overview-link"
              onClick={() => onOpen({ to: "editor" })}
            >
              <strong>{designFiles}</strong>{" "}
              {designFiles === 1 ? "design file" : "design files"}
            </button>
            {!progress.error && !progress.value?.errors.documents && (
              <button
                className="overview-link"
                onClick={() =>
                  onOpen({ to: "architecture", view: "documents" })
                }
              >
                <strong>{progress.value?.design?.documents ?? "…"}</strong>{" "}
                {progress.value?.design?.documents === 1
                  ? "document"
                  : "documents"}
              </button>
            )}
          </p>
        ) : (
          !data &&
          !overview.error && (
            <div className="overview-skeleton overview-headline" />
          )
        )}
        <ul className="overview-rows">
          {[...byKind].map(([kind, shown]) => (
            <Row
              key={kind}
              label={capital(counted(shown.count, kind).replace(/^\d+ /, ""))}
              note={shown.statuses.join(" · ")}
              value={shown.count}
              onClick={() =>
                onOpen({ to: "architecture", view: "records", kind })
              }
            />
          ))}
        </ul>
        {!data && <Pending error={overview.error} />}
        {declarations && (
          <p className="overview-line">
            {evidence?.warning ? "Previous run" : "Selected run"} ·{" "}
            {declarations}
          </p>
        )}
        {failed("plan")}
        {failed("documents")}
        {failed("statuses")}
      </article>
      <article className="overview-card" aria-label="Plan version">
        <h2>
          Plan version
          {version && (
            <span className="overview-sub">
              {version.title || version.id} · {version.status}
            </span>
          )}
        </h2>
        {!progress.value ? (
          <Pending error={progress.error} />
        ) : version ? (
          <>
            <p className="overview-headline">
              <strong>
                {done} of {version.progress.total}
              </strong>{" "}
              done
            </p>
            <div
              className="overview-bar"
              role="img"
              aria-label={`${version.progress.built} built, ${version.progress.accepted} accepted, ${version.progress.unverified} unverified, ${version.progress.planned} planned`}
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
            <ul className="overview-rows">
              {(["built", "accepted", "unverified", "planned"] as const).map(
                (state) => (
                  <Row
                    key={state}
                    label={capital(state)}
                    value={version.progress[state]}
                    tone={
                      state === "unverified" && version.progress[state]
                        ? "warn"
                        : ""
                    }
                    onClick={() =>
                      onOpen({ to: "architecture", view: "versions" })
                    }
                  />
                ),
              )}
            </ul>
            <button
              className="button primary"
              onClick={() => onOpen({ to: "architecture", view: "versions" })}
            >
              Open plan versions
            </button>
            {version.toBuild.length > 0 && (
              <>
                <h3>Next to build</h3>
                <ul className="overview-list" aria-label="Next to build">
                  {version.toBuild.map((i) =>
                    record("plan:" + i.item, i.title, i.ready ? "" : "waits"),
                  )}
                  {version.toBuildTotal > version.toBuild.length && (
                    <li className="muted">
                      and {version.toBuildTotal - version.toBuild.length} more
                    </li>
                  )}
                </ul>
              </>
            )}
          </>
        ) : (
          // Plan versions needs a stored plan: without one, a first record.
          // When the version or the counts could not be read, only why.
          data &&
          !progress.value.errors.version && (
            <button
              className="button primary"
              onClick={() =>
                onOpen({
                  to: "architecture",
                  view: data?.available ? "versions" : "records",
                })
              }
            >
              {data?.available
                ? "No version yet: start one"
                : "No plan yet: add a planning record"}
            </button>
          )
        )}
        {failed("version")}
      </article>
      <article className="overview-card" aria-label="Design to code">
        <h2>
          Design to code
          {code && !code.indexed && (
            <span className="overview-sub">code not indexed</span>
          )}
        </h2>
        {!data ? (
          <Pending error={overview.error} />
        ) : (
          code && (
            <>
              <p className="overview-headline">
                <strong>
                  {code.codeItems.linked} of {code.codeItems.total}
                </strong>{" "}
                code records linked ·{" "}
                <span className={drifted ? "overview-warn" : ""}>
                  {drifted} drifted
                </span>{" "}
                ·{" "}
                <span className={code.links.missing ? "overview-bad" : ""}>
                  {code.links.missing} broken
                </span>{" "}
                links
              </p>
              <ul className="overview-rows">
                {/* Records by the status Records shows: each opens that
                    filter. Links by state are counts only. */}
                {records &&
                  (["built", "unverified", "planned"] as const).map((state) => (
                    <Row
                      key={state}
                      label={
                        state === "planned"
                          ? "Planned, not built"
                          : capital(state)
                      }
                      value={shownStatus(state)}
                      tone={
                        state === "unverified" && shownStatus(state)
                          ? "warn"
                          : ""
                      }
                      onClick={() =>
                        onOpen({ to: "architecture", view: "records", state })
                      }
                    />
                  ))}
                <Row label="Links that hold" value={code.links.ok} />
                <Row
                  label="Links whose code changed"
                  value={drifted}
                  tone={drifted ? "warn" : ""}
                />
                <Row
                  label="Links whose code is missing"
                  value={code.links.missing}
                  tone={code.links.missing ? "bad" : ""}
                />
              </ul>
              {code.worst.length > 0 && (
                <ul className="overview-list" aria-label="Links to check">
                  {code.worst.map((w) =>
                    record("plan:" + w.item, w.title, `${w.state} · ${w.path}`),
                  )}
                </ul>
              )}
            </>
          )
        )}
      </article>
      <article className="overview-card" aria-label="Findings and checks">
        <h2>Findings and checks</h2>
        {issues ? (
          <p className="overview-headline">
            <strong className={issues.total ? "overview-warn" : ""}>
              {issues.total}
            </strong>{" "}
            need attention
          </p>
        ) : (
          !checks.value &&
          !checks.error && (
            <div className="overview-skeleton overview-headline" />
          )
        )}
        {evidence && (
          <div className="overview-line run-scope">
            {evidence.warning && (
              <p className="overview-warn">
                <strong>{evidence.warning}</strong> {evidence.detail}{" "}
                {onCheck && (
                  <button className="overview-link" onClick={onCheck}>
                    Check current source
                  </button>
                )}
              </p>
            )}
            {evidence.scope}
            <br />
            <button
              className="overview-link"
              onClick={() => onOpen({ to: "editor", view: "findings" })}
            >
              <span
                className={
                  checked.issues
                    ? "overview-bad"
                    : checked.findings
                      ? "overview-warn"
                      : ""
                }
              >
                {checked.findings} design{" "}
                {checked.findings === 1 ? "finding" : "findings"}
              </span>
            </button>{" "}
            ·{" "}
            <button
              className="overview-link"
              onClick={() => onOpen({ to: "editor", view: "evidence" })}
            >
              <span className={checked.pending ? "overview-warn" : ""}>
                {checked.pending} pending{" "}
                {checked.pending === 1 ? "check" : "checks"}
              </span>
            </button>
          </div>
        )}
        <ul className="overview-rows">
          {issues &&
            Object.entries(issues.byKind).map(([kind, count]) => (
              <Row key={kind} label={capital(words(kind))} value={count} />
            ))}
          {!!gates?.total && (
            <Row
              label={`Review gates not yet accepted (of ${gates.total})`}
              value={gates.open}
              tone={gates.open ? "warn" : ""}
              onClick={() => onOpen({ to: "architecture", view: "versions" })}
            />
          )}
        </ul>
        {!checks.value && <Pending rows={2} error={checks.error} />}
        {issues && issues.first.length > 0 && (
          <ul className="overview-list" aria-label="First needing attention">
            {issues.first.map((i) => record(i.id, i.message))}
          </ul>
        )}
        {failed("issues")}
        {failed("checks")}
      </article>
      <article className="overview-card" aria-label="Recent changes">
        <h2>
          Recent changes
          {data?.history && (
            <span className="overview-sub">{data.history.total} saved</span>
          )}
        </h2>
        {!data ? (
          <Pending error={overview.error} />
        ) : (
          <ul className="overview-list">
            {data.history?.items.map((r) => (
              <li key={r.id}>
                <button
                  className="overview-link"
                  onClick={() =>
                    onOpen({ to: "architecture", view: "changes" })
                  }
                >
                  {r.label}
                </button>
                <small>
                  {" "}
                  {r.source} · {ago(r.created)}
                </small>
              </li>
            ))}
          </ul>
        )}
        {failed("history")}
      </article>
      <article className="overview-card" aria-label="Components">
        <h2>
          Where components sit
          {data && data.components.total > data.components.items.length && (
            <span className="overview-sub">
              {data.components.items.length} of {data.components.total}
            </span>
          )}
        </h2>
        {!data ? (
          <Pending error={overview.error} />
        ) : (
          <ul className="overview-rows">
            {data.components.items.map((c) => (
              <Row
                key={c.item}
                label={c.title || c.item}
                note={[
                  c.dependsOn.length
                    ? "depends on " + c.dependsOn.join(", ")
                    : "depends on nothing planned",
                  c.parts ? counted(c.parts, "part") : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
                value={c.usedBy ? `used by ${c.usedBy}` : ""}
                onClick={() => onOpen({ to: "record", id: "plan:" + c.item })}
              />
            ))}
          </ul>
        )}
        <button
          className="overview-link"
          onClick={() => onOpen({ to: "design-graph" })}
        >
          Open the design graph
        </button>
      </article>
    </section>
  );
}
