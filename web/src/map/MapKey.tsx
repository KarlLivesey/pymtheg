// SPDX-License-Identifier: MIT
// What explains the map: how its records stand, or, with one chosen, the
// lines from it.
import type { MapTies, PlanMap } from "../../../src/shared/plan-map";
import {
  countLooks,
  legend,
  looks,
  type IsYours,
  type Look,
} from "../plan/slates";
import { StateMark } from "../ui/StateMark";
import { shownState, waitsForYou, type ShownState } from "../ui/state";

/** The mark a look has on a slate with its name. */
const marks: Record<Look, ShownState> = {
  laid: shownState("built"),
  slipped: shownState("changed"),
  half: shownState("unverified"),
  waits: waitsForYou,
  undecided: shownState("undecided"),
  open: shownState("planned"),
  unplanned: shownState("unplanned"),
  out: shownState("dropped"),
};

/** The looks that there are on this map, each with its word. */
export function LooksKey({
  plan,
  isYours,
}: {
  plan: PlanMap;
  isYours: IsYours;
}) {
  const sums = countLooks(
    plan.courses.flatMap(({ counts }) => counts),
    isYours,
  );
  const there = looks.filter((look) => sums[look] > 0);
  return (
    there.length > 0 && (
      <ul className="map-about" aria-label="How they stand">
        {there.map((look) => (
          <li key={look}>
            <StateMark state={marks[look]}>
              {look === "waits"
                ? waitsForYou.word
                : look === "open" && plan.builtUnknown
                  ? "to build or done: not known"
                  : legend[look]}
            </StateMark>
          </li>
        ))}
      </ul>
    )
  );
}

/** What the lines say, and how many there are of each kind. */
export function LinesKey({ ties: { title, counts, ties } }: { ties: MapTies }) {
  const kinds = (
    [
      ["needs", "needs"],
      ["neededBy", "needed by"],
      ["linked", "connected with"],
    ] as const
  ).filter(([how]) => counts[how] > 0);
  return (
    <>
      <span>
        {kinds.length ? "What goes with" : "Nothing is connected with"}{" "}
        <strong>{title}</strong>
      </span>
      {kinds.map(([how, word]) => {
        const drawn = ties.filter((tie) => tie.how === how).length;
        return (
          <span key={how} className="map-key">
            <svg className="map-lines" width="22" height="6" aria-hidden="true">
              <g className={how}>
                <path d="M0 3H18" />
                <circle cx="18" cy="3" r="3" />
              </g>
            </svg>
            {word} {counts[how].toLocaleString("en")}
            {drawn < counts[how] && `, ${drawn} of them shown`}
          </span>
        );
      })}
    </>
  );
}
