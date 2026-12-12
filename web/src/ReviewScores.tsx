// SPDX-License-Identifier: MIT
import { useState } from "react";
import type { GateDefinition } from "./ReviewGateForm";
import { usePanelRead } from "./usePanelRead";

type Detail =
  | { changed: true }
  | { points: Record<string, number>; evidence: string };

export function ReviewScores({
  revision,
  path,
  target,
  totals,
  criteria,
  refresh,
}: {
  revision: string;
  path: string;
  target: string;
  totals: { reviewer: string; total: number }[];
  criteria: GateDefinition["criteria"];
  refresh: () => void;
}) {
  const [selected, setSelected] = useState<number | null>(null);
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
      {selected !== null && (
        <div
          role="group"
          aria-label={`Review by ${totals[selected]!.reviewer}`}
        >
          {error ? (
            <p role="alert">
              {error} <button onClick={retry}>Retry score details</button>
            </p>
          ) : !data ? (
            <span role="status">Reading score…</span>
          ) : "changed" in data ? (
            <p role="alert">
              The design changed.{" "}
              <button onClick={refresh}>Refresh review gates</button>
            </p>
          ) : (
            <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
              {criteria
                .map((c) => `${c.title} ${data.points[c.id] ?? "–"}/${c.max}`)
                .join(", ")}
              {" · "}
              {data.evidence || "No evidence recorded"}
            </p>
          )}
        </div>
      )}
    </>
  );
}
