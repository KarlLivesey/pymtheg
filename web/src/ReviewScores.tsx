// SPDX-License-Identifier: MIT
import { useState } from "react";
import type { GateDefinition } from "./ReviewGateForm";
import { usePanelRead } from "./usePanelRead";
import { Button } from "./ui/Button";

type Detail =
  | { changed: true }
  | { by: string; reason: string }
  | { points: Record<string, number>; evidence: string };

export function ReviewScores({
  revision,
  path,
  target,
  totals,
  reconciled,
  criteria,
  refresh,
}: {
  revision: string;
  path: string;
  target: string;
  totals: { reviewer: string; total: number }[];
  reconciled: number | undefined;
  criteria: GateDefinition["criteria"];
  refresh: () => void;
}) {
  const [selected, setSelected] = useState<number | "decision" | null>(null);
  const query =
    selected === null
      ? ""
      : "plan-versions/review-score?" +
        new URLSearchParams({
          revision,
          path,
          target,
          index: String(selected),
        }).toString();
  const { data, error, retry } = usePanelRead<Detail>(query, revision);
  return (
    <>
      {totals.map(({ reviewer, total }, index) => (
        <span key={reviewer}>
          {index > 0 && ", "}
          <button
            type="button"
            className="text-link"
            aria-expanded={selected === index}
            onClick={() => setSelected(selected === index ? null : index)}
          >
            {reviewer} {total}
          </button>
        </span>
      ))}{" "}
      {reconciled !== undefined && (
        <button
          type="button"
          className="text-link"
          aria-expanded={selected === "decision"}
          onClick={() =>
            setSelected(selected === "decision" ? null : "decision")
          }
        >
          Reconciled {reconciled}
        </button>
      )}{" "}
      {selected !== null && (
        <div
          role="group"
          aria-label={
            selected === "decision"
              ? `Reconciliation for ${target}`
              : `Review by ${totals[selected]!.reviewer}`
          }
        >
          {error ? (
            <p role="alert">
              {error} <Button onClick={retry}>Retry score details</Button>
            </p>
          ) : !data ? (
            <span role="status">Reading score…</span>
          ) : "changed" in data ? (
            <p role="alert">
              The design changed.{" "}
              <Button onClick={refresh}>Refresh review gates</Button>
            </p>
          ) : (
            <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
              {"by" in data ? (
                <>
                  Reconciled by {data.by} ·{" "}
                  {data.reason || "No reason recorded"}
                </>
              ) : (
                <>
                  {criteria
                    .map(
                      (c) => `${c.title} ${data.points[c.id] ?? "–"}/${c.max}`,
                    )
                    .join(", ")}
                  {" · "}
                  {data.evidence || "No evidence recorded"}
                </>
              )}
            </p>
          )}
        </div>
      )}
    </>
  );
}
