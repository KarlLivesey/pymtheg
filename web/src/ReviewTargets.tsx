// SPDX-License-Identifier: MIT
import { memo, useState } from "react";
import { ReviewScores } from "./ReviewScores";
import { ScoreTarget } from "./ScoreTarget";
import { ReconcileScores } from "./ReconcileScores";

type OriginalState = "changed" | "unavailable" | "unchanged";
type State =
  | "missing"
  | "pending"
  | "accepted"
  | "rejected"
  | "disputed"
  | "reconciled"
  | "stale";
export interface Gate {
  id: string;
  path: string;
  gateHash: string;
  title: string;
  round: number;
  frozenAt: string;
  inputCurrent: boolean;
  inputSources?: (OriginalState | null)[];
  targetsFrozen: boolean;
  changedTargets: number;
  missingInputs: string[];
  criteria: { id: string; title: string; max: number }[];
  threshold: number;
  targetThresholds?: Record<string, number>;
  reviewers: number;
  inputs: string[];
  targets: number;
  accepted: number;
  items: {
    target: string;
    state: State;
    targetChanged?: true;
    sourceState?: OriginalState;
    threshold: number;
    totals: { reviewer: string; total: number }[];
    reconciled?: number;
    reviewersNeeded: number;
  }[];
  next: string;
}

const stateText: Record<State, string> = {
  missing: "missing from the shared plan",
  pending: "waiting for reviewers",
  accepted: "accepted",
  rejected: "not accepted",
  disputed: "reviewers disagree",
  reconciled: "accepted after reconciliation",
  stale: "previous scores no longer count",
};

interface TargetProps {
  gate: Gate;
  revision: string;
  busy: boolean;
  onOpenRecord: (item: string) => void;
  refresh: () => void;
  change: (data: unknown, done: () => void) => Promise<void>;
}

export function ReviewTargets(props: TargetProps) {
  const { items, id } = props.gate;
  const changedInput = props.gate.inputSources?.includes("changed");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  // Editing a gate down to one target removes its filter controls.
  if (items.length < 2 && (query || status)) {
    setQuery("");
    setStatus("");
  }
  const search = query.trim().toLowerCase();
  const visible = items.map(
    (t) =>
      (!status || t.state === status) &&
      (!search || t.target.toLowerCase().includes(search)),
  );
  const count = visible.filter(Boolean).length;
  return (
    <>
      {items.length > 1 && (
        <div className="version-picker">
          <label>
            Target ID{" "}
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <label>
            Target status{" "}
            <select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All statuses</option>
              <option value="pending">Waiting for reviewers</option>
              <option value="disputed">Disputed</option>
              <option value="accepted">Accepted by reviewers</option>
              <option value="reconciled">Accepted after reconciliation</option>
              <option value="rejected">Rejected</option>
              <option value="stale">Stale</option>
              <option value="missing">Missing</option>
            </select>
          </label>
          <span role="status">
            {count
              ? `${count} of ${items.length} targets`
              : "No matching targets"}
          </span>
        </div>
      )}
      {/* Keep each target mounted so filtering preserves unfinished scores and decisions. */}
      <ul aria-label={"Targets of " + id} hidden={!count}>
        {items.map((t, i) => (
          <li key={t.target} hidden={!visible[i]}>
            <Target
              {...props}
              item={t}
              sourceChanged={!!changedInput || t.sourceState === "changed"}
            />
          </li>
        ))}
      </ul>
    </>
  );
}

// Typing in a filter only changes row visibility.
const Target = memo(function Target({
  gate: g,
  item: t,
  sourceChanged,
  revision,
  busy,
  onOpenRecord,
  refresh,
  change,
}: TargetProps & { item: Gate["items"][number]; sourceChanged: boolean }) {
  return (
    <>
      {t.state === "missing" ? (
        <strong>{t.target}</strong>
      ) : (
        <button
          type="button"
          className="text-link"
          aria-label={"Open record " + t.target}
          onClick={() => onOpenRecord(t.target)}
        >
          {t.target}
        </button>
      )}{" "}
      {t.targetChanged && t.state !== "missing"
        ? "record changed since review freeze"
        : stateText[t.state]}
      <small>
        {" "}
        · needs {t.threshold}
        {t.reviewersNeeded
          ? ` · ${t.reviewersNeeded} more reviewer${t.reviewersNeeded === 1 ? "" : "s"}`
          : ""}
      </small>{" "}
      {t.totals.length > 0 && (
        <ReviewScores
          key={revision}
          revision={revision}
          path={g.path}
          target={t.target}
          totals={t.totals}
          reconciled={t.reconciled}
          criteria={g.criteria}
          refresh={refresh}
        />
      )}
      {t.sourceState === "changed" && (
        <strong>The original plan changed since import. </strong>
      )}
      {t.sourceState === "unavailable" && (
        <small>Original plan unavailable. Reviewing the imported copy. </small>
      )}
      <ScoreTarget
        sourceChanged={sourceChanged}
        gate={g}
        target={t.target}
        available={t.state !== "missing" && !t.targetChanged && g.inputCurrent}
        busy={busy}
        onSave={(score, done) => void change(score, done)}
      />
      {t.state === "disputed" && g.inputCurrent && (
        <ReconcileScores
          sourceChanged={sourceChanged}
          target={t.target}
          revision={revision}
          max={g.criteria.reduce((sum, c) => sum + c.max, 0)}
          busy={busy}
          onSave={(decision, done) =>
            void change(
              {
                op: "reconcile",
                gate: g.id,
                target: t.target,
                ...decision,
              },
              done,
            )
          }
        />
      )}
    </>
  );
});
