// SPDX-License-Identifier: MIT
import { useEffect, useState, type RefObject } from "react";
import { api, ApiError, readUntilAnswered } from "./api";
import { ReviewTargets, type Gate } from "./ReviewTargets";
import { ReviewGateForm, type GateDefinition } from "./ReviewGateForm";
import { Button } from "./ui/Button";
import { SaveButton } from "./SaveButton";

interface Reviews {
  revision: string;
  gates: Gate[];
}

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
  heading,
  onOpenRecord,
}: {
  reads: number;
  heading: RefObject<HTMLHeadingElement | null>;
  onOpenRecord: (item: string) => void;
}) {
  const [reviews, setReviews] = useState<Reviews | null>(null);
  const [error, setError] = useState("");
  const [readError, setReadError] = useState("");
  const [refresh, setRefresh] = useState(0);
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
    readUntilAnswered("plan-versions/reviews", request.signal)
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
        <SaveButton
          disabled={busy}
          onClick={() => setDefining({ gate: null, expectedGateHash: null })}
        >
          New review gate
        </SaveButton>
      )}
      {reviews?.gates.map((g) => (
        <section key={g.id} aria-label={"Review gate " + g.id}>
          <h4>
            {g.title || g.id}: {g.accepted} of {g.targets} accepted
            <small> · round {g.round}</small>
          </h4>
          {g.inputSources?.includes("changed") && (
            <p className="message notice-message" role="status">
              Original changed since import. Refresh the import or review the
              stored copy of{" "}
              {g.inputs
                .filter((_, i) => g.inputSources?.[i] === "changed")
                .join(", ")}
              .
            </p>
          )}
          {g.inputSources?.includes("unavailable") && (
            <p className="message notice-message">
              Original unavailable on this machine. Reviewing the imported copy
              of{" "}
              {g.inputs
                .filter((_, i) => g.inputSources?.[i] === "unavailable")
                .join(", ")}
              .
            </p>
          )}
          <details>
            <summary>
              {g.targetsFrozen
                ? "Frozen records and documents"
                : "Frozen documents only"}
            </summary>
            {g.targetsFrozen && (
              <p>Each target includes its content, evidence and links.</p>
            )}
            <p>These documents apply to every target.</p>
            <ul>
              {g.inputs.map((path, i) => (
                <li key={i}>
                  <code>{path}</code>
                  {g.inputSources?.[i] === "unchanged" &&
                    " · original matches last import"}
                </li>
              ))}
            </ul>
          </details>
          {removing?.id === g.id ? (
            <p role="group" aria-label={"Remove review gate " + g.id}>
              Remove gate {g.id}? Its rounds and scores stay in the design
              history.{" "}
              <SaveButton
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
              </SaveButton>{" "}
              <Button disabled={busy} onClick={() => setRemoving(null)}>
                Keep
              </Button>
            </p>
          ) : (
            <p>
              <SaveButton
                disabled={busy || !!defining}
                onClick={() =>
                  setDefining({
                    gate: definition(g),
                    expectedGateHash: g.gateHash,
                  })
                }
              >
                Edit gate
              </SaveButton>{" "}
              <SaveButton
                disabled={busy}
                onClick={() => setRemoving({ id: g.id, gateHash: g.gateHash })}
              >
                Remove gate
              </SaveButton>
            </p>
          )}
          {g.missingInputs.length > 0 ? (
            <div role="status" className="message notice-message">
              Restore the missing review documents before continuing. No target
              counts as accepted while a document is missing.
              <ul>
                {[...new Set(g.missingInputs)].map((path) => (
                  <li key={path}>
                    <code>{path}</code>
                  </li>
                ))}
              </ul>
            </div>
          ) : !g.inputCurrent || g.changedTargets > 0 || !g.targetsFrozen ? (
            <p role="status" className="message notice-message">
              {!g.inputCurrent
                ? "A frozen document changed. No target counts as accepted."
                : !g.targetsFrozen
                  ? "This older round checks documents only. Freeze a new round to include the target records."
                  : "Changed records no longer count as accepted. Other targets keep their results."}{" "}
              All targets start a new round without scores.{" "}
              <SaveButton
                bar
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
              </SaveButton>
            </p>
          ) : null}
          <ReviewTargets
            gate={g}
            revision={reviews.revision}
            busy={busy}
            onOpenRecord={onOpenRecord}
            refresh={() => setRefresh((n) => n + 1)}
            change={change}
          />
        </section>
      ))}
    </section>
  );
}
