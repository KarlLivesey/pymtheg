// SPDX-License-Identifier: MIT
import { useLayoutEffect, useRef, useState } from "react";
import { useAnalysisPage } from "./AnalysisList";
import type { z } from "zod";
import type {
  importConflictSchema,
  importResolutionSchema,
} from "../../src/architecture/schema";
import { Button } from "./ui/Button";
type Conflict = z.infer<typeof importConflictSchema>;
type Resolution = z.infer<typeof importResolutionSchema>;
function Version({
  text,
  side,
}: {
  text: string | null;
  side: "current" | "incoming";
}) {
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        {side === "current" ? "Your current version" : "Incoming version"}
      </summary>
      {open && <VersionText text={text} side={side} />}
    </details>
  );
}
function VersionText({ text, side }: { text: string | null; side: string }) {
  return (
    <>
      <pre>
        {text === null ? "Document absent or removed" : text.slice(0, 32768)}
      </pre>
      {text !== null && text.length > 32768 && (
        <p>
          Preview shows the first 32,768 characters. Download the complete
          version to review it.
        </p>
      )}
      {text !== null && (
        <Button
          type="button"
          onClick={() => {
            const url = URL.createObjectURL(
              new Blob([text], { type: "text/plain" }),
            );
            const link = document.createElement("a");
            link.href = url;
            link.download = `conflict-${side}.txt`;
            link.click();
            URL.revokeObjectURL(url);
          }}
        >
          Download full {side} version
        </Button>
      )}
    </>
  );
}
export function ImportConflicts({
  conflicts,
  busy,
  onReview,
}: {
  conflicts: Conflict[];
  busy: boolean;
  onReview: (choices: Resolution[]) => void;
}) {
  const [choices, setChoices] = useState<Record<string, Resolution["choice"]>>(
    {},
  );
  const list = useRef<HTMLElement>(null);
  const { page, pager, showRow } = useAnalysisPage({
    label: "Conflicting documents",
    rows: conflicts,
    pageSize: 10,
    onMove: () => list.current?.scrollIntoView({ block: "start" }),
  });
  const remaining = conflicts.filter((c) => !choices[c.path]);
  const first = useRef<HTMLSelectElement>(null);
  const [jump, setJump] = useState(0);
  useLayoutEffect(() => {
    if (jump) first.current?.focus();
  }, [jump]);
  return (
    <section ref={list} aria-label="Resolve import conflicts">
      <h3>Review {conflicts.length} conflicting documents</h3>
      <p>
        Nothing has been saved. Choose what to keep for each document, then
        review the updated import.
      </p>
      {conflicts.length > 1 && (
        <p>
          <span role="status">
            {remaining.length} of {conflicts.length} still to decide
          </span>{" "}
          {remaining.length > 0 && (
            <button
              type="button"
              className="text-link"
              onClick={() => {
                showRow(conflicts.indexOf(remaining[0]!));
                setJump((n) => n + 1);
              }}
            >
              Go to first undecided document
            </button>
          )}
        </p>
      )}
      {pager}
      {page.map((conflict) => (
        <article key={conflict.path}>
          <h4>{conflict.path}</h4>
          <p>{conflict.reason}</p>
          <Version text={conflict.local} side="current" />
          <Version text={conflict.incoming} side="incoming" />
          <label>
            Keep which version of {conflict.path}?
            <select
              disabled={busy}
              ref={conflict === remaining[0] ? first : null}
              value={choices[conflict.path] ?? ""}
              onChange={(e) =>
                setChoices({
                  ...choices,
                  [conflict.path]: e.target.value as Resolution["choice"],
                })
              }
            >
              <option value="">Choose after reviewing</option>
              {conflict.choices.map((choice) => (
                <option key={choice} value={choice}>
                  {
                    {
                      "keep-local": "Keep my current version",
                      "take-incoming":
                        "Use incoming version (or remove if deleted)",
                      "keep-both": "Keep both as separate documents",
                    }[choice]
                  }
                </option>
              ))}
            </select>
          </label>
          {choices[conflict.path] === "keep-both" && (
            <p>
              Your current document stays as a local fork. Later source
              refreshes update the separate incoming copy. Existing plan links
              stay on your local copy. Needs attention will flag upstream
              changes for those plans until you review them.
            </p>
          )}
        </article>
      ))}
      <button
        className="button primary"
        disabled={busy || remaining.length > 0}
        onClick={() =>
          onReview(
            conflicts.map((c) => ({
              path: c.path,
              localHash: c.localHash,
              incomingHash: c.incomingHash,
              choice: choices[c.path]!,
            })),
          )
        }
      >
        Review resolved import
      </button>
    </section>
  );
}
