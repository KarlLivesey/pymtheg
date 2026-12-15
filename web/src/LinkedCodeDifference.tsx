// SPDX-License-Identifier: MIT
import { useRef, useState } from "react";
import { GraphReadError } from "./GraphReadError";
import { usePanelRead } from "./usePanelRead";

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
export function LinkedCodeDifference({
  link,
  readKey,
}: {
  link: string;
  readKey: string | undefined;
}) {
  const summary = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  // A re-index can change the source without changing the link or its target.
  const {
    data: difference,
    error,
    retry,
  } = usePanelRead<Difference>(
    open && readKey
      ? "architecture/code-link-difference?link=" + encodeURIComponent(link)
      : "",
    readKey ?? "",
  );
  return (
    <details
      onToggle={(e) => {
        setOpen(e.currentTarget.open);
        if (e.currentTarget.open) retry();
      }}
    >
      <summary ref={summary}>What changed since review</summary>
      {error ? (
        <div role="alert">
          <GraphReadError
            error={`Could not read the change: ${error}`}
            label="Retry comparison"
            retry={() => {
              summary.current?.focus();
              retry();
            }}
          />
        </div>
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
