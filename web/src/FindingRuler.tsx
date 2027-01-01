// SPDX-License-Identifier: MIT
// Where in a long text something was found: marks at its right edge. It is for
// the eye alone; the counter above the text and F8 lead to each of them.
import { useMemo } from "react";
import type { Finding } from "../../src/shared/finding";

/** A shorter text is seen whole, or nearly. */
const longFrom = 40;

export function FindingRuler({
  rows,
  text,
  onGo,
}: {
  rows: readonly Finding[] | undefined;
  /** The text they are of. */
  text: string;
  onGo: (finding: Finding) => void;
}) {
  const marks = useMemo(() => {
    if (!rows?.length) return [];
    const starts = [0];
    for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1))
      starts.push(at + 1);
    if (starts.length <= longFrom) return [];
    return rows.map((finding) => ({
      finding,
      at:
        (starts.findLastIndex((start) => start <= finding.span.start) + 0.5) /
        starts.length,
    }));
  }, [rows, text]);
  if (!marks.length) return null;
  return (
    <div className="finding-ruler" aria-hidden="true">
      {marks.map(({ finding, at }, i) => (
        <i
          key={i}
          className={finding.severity === "error" ? "fault" : "look"}
          style={{ top: `${at * 100}%` }}
          onClick={() => onGo(finding)}
        />
      ))}
    </div>
  );
}
