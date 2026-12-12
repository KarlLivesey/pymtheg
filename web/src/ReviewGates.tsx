// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, ApiError } from "./api";
import { ReconcileScores } from "./ReconcileScores";
import { ReviewGateForm, type GateDefinition } from "./ReviewGateForm";

type State =
  | "missing"
  | "pending"
  | "accepted"
  | "rejected"
  | "disputed"
  | "reconciled"
  | "stale";
interface Gate {
  id: string;
  title: string;
  round: number;
  inputCurrent: boolean;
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
    threshold: number;
    totals: { reviewer: string; total: number }[];
    reconciled?: number;
    reviewersNeeded: number;
  }[];
  next: string;
}

interface Reviews {
  revision: string;
  gates: Gate[];
}

const stateText: Record<State, string> = {
  missing: "no longer a planning record",
  pending: "waiting for reviewers",
  accepted: "accepted",
  rejected: "not accepted",
  disputed: "reviewers disagree",
  reconciled: "accepted after reconciliation",
  stale: "scored on a design that has changed since; freeze a new round",
};

/**
 * The design review gates (plan_versions review): per gate, how many of its
 * targets are accepted by independent review of the frozen design, and
 * each target's state. A reviewer scores a target on the gate's criteria,
 * and a gate whose design changed since its freeze starts a new round. A
 * gate is added, edited (while its round has no scores) and removed here as
 * over MCP; each is a design document, so it travels with the design. Read
 * again whenever the panel reads (`reads`) and after each change here.
 */
export function ReviewGates({ reads }: { reads: number }) {
  const [reviews, setReviews] = useState<Reviews | null>(null);
  const [error, setError] = useState("");
  const [readError, setReadError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const [busy, setBusy] = useState(false);
  // The gate being added (null) or edited, and the gate asked to be removed.
  const [defining, setDefining] = useState<{
    gate: GateDefinition | null;
  } | null>(null);
  const [removing, setRemoving] = useState("");
  // The target being scored: its gate, and the form's values.
  const [scoring, setScoring] = useState<{
    gate: string;
    target: string;
    round: number;
    reviewer: string;
    points: Record<string, string>;
    evidence: string;
  } | null>(null);
  useEffect(() => {
    const request = new AbortController();
    api("plan-versions/reviews", undefined, request.signal)
      .then((value) => {
        if (request.signal.aborted) return;
        setReviews(value as Reviews);
        setReadError("");
      })
      .catch((e: unknown) => {
        if (!request.signal.aborted) setReadError(String(e));
      });
    return () => request.abort();
  }, [reads, refresh]);
  const change = async (data: unknown, done?: () => void) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await api("plan-versions/reviews", data);
      done?.();
      setRefresh((n) => n + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      if (e instanceof ApiError && e.status === 409) setRefresh((n) => n + 1);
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
        // The round shown when scoring began: a round frozen since refuses it.
        round: scoring.round,
      },
      () => setScoring(null),
    );
  };
  const definition = (g: Gate): GateDefinition => ({
    id: g.id,
    title: g.title,
    targets: g.items.map((t) => t.target),
    criteria: g.criteria,
    threshold: g.threshold,
    ...(g.targetThresholds ? { targetThresholds: g.targetThresholds } : {}),
    reviewers: g.reviewers,
    inputs: g.inputs,
  });
  return (
    <section aria-labelledby="review-gates-heading">
      <h3 id="review-gates-heading" ref={heading} tabIndex={-1}>
        Review gates
      </h3>
      {readError && (
        <p role="alert">
          {readError}{" "}
          <button
            type="button"
            className="text-link"
            onClick={() => {
              heading.current?.focus();
              setReadError("");
              setRefresh((n) => n + 1);
            }}
          >
            Retry review gates
          </button>
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {!reviews ? (
        !readError && <p role="status">Reading review gates…</p>
      ) : defining ? (
        <ReviewGateForm
          gate={defining.gate}
          busy={busy}
          onSave={({ id, ...rest }) =>
            void change({ op: "define", gate: id, ...rest }, () =>
              setDefining(null),
            )
          }
          onCancel={() => setDefining(null)}
        />
      ) : (
        <button
          className="button secondary"
          disabled={busy}
          onClick={() => setDefining({ gate: null })}
        >
          New review gate
        </button>
      )}
      {reviews?.gates.map((g) => (
        <section key={g.id} aria-label={"Review gate " + g.id}>
          <h4>
            {g.title || g.id}: {g.accepted} of {g.targets} accepted
            <small> · round {g.round}</small>
          </h4>
          {removing === g.id ? (
            <p role="group" aria-label={"Remove review gate " + g.id}>
              Remove gate {g.id}? Its rounds and scores stay in the design
              history.{" "}
              <button
                disabled={busy}
                onClick={() =>
                  void change({ op: "remove", gate: g.id }, () =>
                    setRemoving(""),
                  )
                }
              >
                Remove
              </button>{" "}
              <button disabled={busy} onClick={() => setRemoving("")}>
                Keep
              </button>
            </p>
          ) : (
            <p>
              <button
                disabled={busy || !!defining}
                onClick={() => setDefining({ gate: definition(g) })}
              >
                Edit gate
              </button>{" "}
              <button disabled={busy} onClick={() => setRemoving(g.id)}>
                Remove gate
              </button>
            </p>
          )}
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
                        disabled={busy}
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
                          disabled={busy}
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
                        disabled={busy}
                        value={scoring.evidence}
                        onChange={(e) =>
                          setScoring({ ...scoring, evidence: e.target.value })
                        }
                      />
                    </label>{" "}
                    <button type="submit" disabled={busy}>
                      Save scores
                    </button>{" "}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setScoring(null)}
                    >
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
                        round: g.round,
                        reviewer: scoring?.reviewer ?? "",
                        points: {},
                        evidence: "",
                      })
                    }
                  >
                    Score
                  </button>
                ) : null}
                {t.state === "disputed" && g.inputCurrent && (
                  <ReconcileScores
                    target={t.target}
                    revision={reviews.revision}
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
              </li>
            ))}
          </ul>
        </section>
      ))}
    </section>
  );
}
