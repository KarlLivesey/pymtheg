// SPDX-License-Identifier: MIT
import { useState } from "react";
import { api } from "./api";

interface Difference {
  available: boolean;
  reason: string;
  complete: boolean;
  rows: {
    kind: "context" | "removed" | "added";
    text: string;
    beforeLine: number | null;
    afterLine: number | null;
  }[];
}

/** What changed in a linked symbol since its link was made or last refreshed. */
export function LinkedCodeDifference({ link }: { link: string }) {
  const [difference, setDifference] = useState<Difference | null>(null),
    [error, setError] = useState("");
  return (
    <details
      onToggle={(e) => {
        if (!e.currentTarget.open || difference) return;
        api(
          "architecture/code-link-difference?link=" + encodeURIComponent(link),
        )
          .then((value) => setDifference(value as Difference))
          .catch((err: unknown) =>
            setError(err instanceof Error ? err.message : String(err)),
          );
      }}
    >
      <summary>What changed since review</summary>
      {error ? (
        <p role="alert">{error}</p>
      ) : !difference ? (
        <p role="status">Reading the change…</p>
      ) : !difference.available ? (
        <p className="muted">{difference.reason}</p>
      ) : (
        <>
          <pre className="code-difference" aria-label="Change since review">
            {difference.rows.map((row, i) => (
              <div key={i} className={"diff-" + row.kind}>
                {row.kind === "added"
                  ? "+ "
                  : row.kind === "removed"
                    ? "- "
                    : "  "}
                {row.text}
              </div>
            ))}
          </pre>
          {!difference.complete && (
            <p className="muted">The change is longer than shown here.</p>
          )}
        </>
      )}
    </details>
  );
}
