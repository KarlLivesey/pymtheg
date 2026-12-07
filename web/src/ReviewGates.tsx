// SPDX-License-Identifier: MIT
import { useEffect, useState, type FormEvent } from "react";
import { api } from "./api";

type State =
  | "missing"
  | "pending"
  | "accepted"
  | "rejected"
  | "disputed"
  | "reconciled";
interface Gate {
  id: string;
  title: string;
  round: number;
  inputCurrent: boolean;
  missingInputs: string[];
  criteria: { id: string; title: string; max: number }[];
  targets: number;
  accepted: number;
  items: {
    target: string;
    state: State;
    threshold: number;
    totals: { reviewer: string; total: number }[];
    reconciled?: number;
    reviewersNeeded: number;
  }[];
  next: string;
}

const stateText: Record<State, string> = {
  missing: "no longer a planning record",
  pending: "waiting for reviewers",
  accepted: "accepted",
  rejected: "not accepted",
  disputed: "reviewers disagree",
  reconciled: "accepted after reconciliation",
};

/**
 * The design review gates (plan_versions review): per gate, how many of its
 * targets are accepted by independent review of the frozen design, and
 * each target's state. A reviewer scores a target on the gate's criteria,
 * and a gate whose design changed since its freeze starts a new round. Read
 * again whenever the panel reads (`reads`) and after each change here.
 */
export function ReviewGates({ reads }: { reads: number }) {
  const [gates, setGates] = useState<Gate[] | null>(null);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(0);
  const [busy, setBusy] = useState(false);
  // The target being scored: its gate, and the form's values.
  const [scoring, setScoring] = useState<{
    gate: string;
    target: string;
    reviewer: string;
    points: Record<string, string>;
    evidence: string;
  } | null>(null);
  useEffect(() => {
    const request = new AbortController();
    api("plan-versions/reviews", undefined, request.signal)
      .then((value) => setGates((value as { gates: Gate[] }).gates))
      .catch((e: unknown) => {
        if (!(e instanceof Error && e.name === "AbortError"))
          setError(String(e));
      });
    return () => request.abort();
  }, [reads, saved]);
  const change = async (data: unknown, done?: () => void) => {
    setBusy(true);
    setError("");
    try {
      await api("plan-versions/reviews", data);
      done?.();
      setSaved((n) => n + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const score = (e: FormEvent, gate: Gate) => {
    e.preventDefault();
    if (!scoring) return;
    void change(
      {
        op: "score",
        gate: gate.id,
        target: scoring.target,
        reviewer: scoring.reviewer.trim(),
        points: Object.fromEntries(
          gate.criteria.map((c) => [c.id, Number(scoring.points[c.id] || 0)]),
        ),
        ...(scoring.evidence.trim()
          ? { evidence: scoring.evidence.trim() }
          : {}),
      },
      () => setScoring(null),
    );
  };
  if (!gates?.length) return error ? <p role="alert">{error}</p> : null;
  return (
    <section aria-labelledby="review-gates-heading">
      <h3 id="review-gates-heading">Review gates</h3>
      {error && <p role="alert">{error}</p>}
      {gates.map((g) => (
        <section key={g.id} aria-label={"Review gate " + g.id}>
          <h4>
            {g.title || g.id}: {g.accepted} of {g.targets} accepted
            <small> · round {g.round}</small>
          </h4>
          {!g.inputCurrent && (
            <p role="status" className="message notice-message">
              The design under review changed since this round was frozen, so
              nothing in it counts as accepted until a new round is frozen and
              reviewed.{" "}
              <button
                disabled={busy}
                onClick={() => void change({ op: "freeze", gate: g.id })}
              >
                Freeze a new round
              </button>
            </p>
          )}
          <ul aria-label={"Targets of " + g.id}>
            {g.items.map((t) => (
              <li key={t.target}>
                <strong>{t.target}</strong> {stateText[t.state]}
                <small>
                  {" "}
                  · needs {t.threshold}
                  {t.totals.length
                    ? " · " +
                      t.totals.map((x) => `${x.reviewer} ${x.total}`).join(", ")
                    : ""}
                  {t.reconciled !== undefined
                    ? ` · reconciled ${t.reconciled}`
                    : ""}
                  {t.reviewersNeeded
                    ? ` · ${t.reviewersNeeded} more reviewer${t.reviewersNeeded === 1 ? "" : "s"}`
                    : ""}
                </small>{" "}
                {scoring?.gate === g.id && scoring.target === t.target ? (
                  <form
                    aria-label={`Score ${t.target}`}
                    onSubmit={(e) => score(e, g)}
                  >
                    <label>
                      Reviewer{" "}
                      <input
                        required
                        maxLength={120}
                        autoFocus
                        value={scoring.reviewer}
                        onChange={(e) =>
                          setScoring({ ...scoring, reviewer: e.target.value })
                        }
                      />
                    </label>
                    {g.criteria.map((c) => (
                      <label key={c.id}>
                        {" "}
                        {c.title} (0–{c.max}){" "}
                        <input
                          type="number"
                          min={0}
                          max={c.max}
                          step={1}
                          required
                          value={scoring.points[c.id] ?? ""}
                          onChange={(e) =>
                            setScoring({
                              ...scoring,
                              points: {
                                ...scoring.points,
                                [c.id]: e.target.value,
                              },
                            })
                          }
                        />
                      </label>
                    ))}{" "}
                    <label>
                      Evidence{" "}
                      <input
                        maxLength={10000}
                        value={scoring.evidence}
                        onChange={(e) =>
                          setScoring({ ...scoring, evidence: e.target.value })
                        }
                      />
                    </label>{" "}
                    <button type="submit" disabled={busy}>
                      Save scores
                    </button>{" "}
                    <button type="button" onClick={() => setScoring(null)}>
                      Cancel
                    </button>
                  </form>
                ) : t.state !== "missing" && g.inputCurrent ? (
                  <button
                    disabled={busy}
                    onClick={() =>
                      setScoring({
                        gate: g.id,
                        target: t.target,
                        reviewer: scoring?.reviewer ?? "",
                        points: {},
                        evidence: "",
                      })
                    }
                  >
                    Score
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </section>
  );
}
