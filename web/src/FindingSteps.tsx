// SPDX-License-Identifier: MIT
// The way through what was found in the open text: first what is to put right,
// then what is worth a look, and which of them one is at.
import type { Finding } from "../../src/shared/finding";

export function FindingSteps({
  rows,
  selected,
  onStep,
  onAll,
}: {
  /** In the order one goes through them; undefined where the text is another
   * than was checked: then only the marks in it know their places. */
  rows: readonly Finding[] | undefined;
  selected: Finding | undefined;
  onStep: ((backwards: boolean) => void) | undefined;
  /** To a list of all of them. */
  onAll: () => void;
}) {
  const faults = rows?.filter(({ severity }) => severity === "error") ?? [],
    looks = rows?.filter(({ severity }) => severity !== "error") ?? [];
  // To a single one the sentence itself leads.
  if (!onStep || (rows && faults.length < 2 && looks.length < 2)) return null;
  const isFault = selected ? selected.severity === "error" : faults.length > 0,
    own = isFault ? faults : looks,
    at = selected ? own.indexOf(selected) + 1 : 0,
    total = own.length.toLocaleString("en"),
    // Of what is to put right the sentence beside it tells.
    words = isFault ? "" : " worth a look";
  return (
    <span className="finding-steps" role="group" aria-label="What was found">
      <button
        type="button"
        className="line-step"
        aria-label="Previous finding"
        title="Previous finding (Shift F8)"
        onClick={() => onStep(true)}
      >
        ‹
      </button>
      {!rows && "What was found"}
      {rows && (
        <button
          type="button"
          className="text-link"
          title="All of them in a list"
          onClick={onAll}
        >
          {at > 0
            ? `place ${at.toLocaleString("en")} of ${total}${words}`
            : `${total} ${own.length === 1 ? "place" : "places"}${words}`}
        </button>
      )}
      <button
        type="button"
        className="line-step"
        aria-label="Next finding"
        title="Next finding (F8)"
        onClick={() => onStep(false)}
      >
        ›
      </button>
      <kbd>F8</kbd>
    </span>
  );
}
