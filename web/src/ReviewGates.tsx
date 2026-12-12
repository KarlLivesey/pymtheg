// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "./api";
import { ReviewScores } from "./ReviewScores";
import { ScoreTarget } from "./ScoreTarget";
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
  path: string;
  gateHash: string;
  title: string;
  round: number;
  frozenAt: string;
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
export function ReviewGates({
  reads,
  onOpenRecord,
}: {
  reads: number;
  onOpenRecord: (item: string) => void;
}) {
  const [reviews, setReviews] = useState<Reviews | null>(null);
  const [error, setError] = useState("");
  const [readError, setReadError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const [busy, setBusy] = useState(false);
  // The gate being added (null) or edited, and the gate asked to be removed.
  const [defining, setDefining] = useState<{
    gate: GateDefinition | null;
    expectedGateHash: string | null;
  } | null>(null);
  const [removing, setRemoving] = useState<Pick<
    Gate,
    "id" | "gateHash"
  > | null>(null);
  if (
    removing &&
    !reviews?.gates.some(
      (g) => g.id === removing.id && g.gateHash === removing.gateHash,
    )
  )
    setRemoving(null);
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
            void change(
              {
                op: "define",
                gate: id,
                ...rest,
                expectedGateHash: defining.expectedGateHash,
              },
              () => setDefining(null),
            )
          }
          onCancel={() => setDefining(null)}
        />
      ) : (
        <button
          className="button secondary"
          disabled={busy}
          onClick={() => setDefining({ gate: null, expectedGateHash: null })}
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
          {removing?.id === g.id ? (
            <p role="group" aria-label={"Remove review gate " + g.id}>
              Remove gate {g.id}? Its rounds and scores stay in the design
              history.{" "}
              <button
                disabled={busy}
                onClick={() =>
                  void change(
                    {
                      op: "remove",
                      gate: g.id,
                      expectedGateHash: removing.gateHash,
                    },
                    () => setRemoving(null),
                  )
                }
              >
                Remove
              </button>{" "}
              <button disabled={busy} onClick={() => setRemoving(null)}>
                Keep
              </button>
            </p>
          ) : (
            <p>
              <button
                disabled={busy || !!defining}
                onClick={() =>
                  setDefining({
                    gate: definition(g),
                    expectedGateHash: g.gateHash,
                  })
                }
              >
                Edit gate
              </button>{" "}
              <button
                disabled={busy}
                onClick={() => setRemoving({ id: g.id, gateHash: g.gateHash })}
              >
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
                onClick={() =>
                  void change({
                    op: "freeze",
                    gate: g.id,
                    expectedGateHash: g.gateHash,
                  })
                }
              >
                Freeze a new round
              </button>
            </p>
          )}
          <ul aria-label={"Targets of " + g.id}>
            {g.items.map((t) => (
              <li key={t.target}>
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
                {stateText[t.state]}
                <small>
                  {" "}
                  · needs {t.threshold}
                  {t.reviewersNeeded
                    ? ` · ${t.reviewersNeeded} more reviewer${t.reviewersNeeded === 1 ? "" : "s"}`
                    : ""}
                </small>{" "}
                {t.totals.length > 0 && (
                  <ReviewScores
                    key={reviews.revision}
                    revision={reviews.revision}
                    path={g.path}
                    target={t.target}
                    totals={t.totals}
                    reconciled={t.reconciled}
                    criteria={g.criteria}
                    refresh={() => setRefresh((n) => n + 1)}
                  />
                )}
                <ScoreTarget
                  gate={g}
                  target={t.target}
                  available={t.state !== "missing" && g.inputCurrent}
                  busy={busy}
                  onSave={(score, done) => void change(score, done)}
                />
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
