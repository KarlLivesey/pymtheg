// SPDX-License-Identifier: MIT
// What changed in the plan in the last days, in one sentence, with the first
// few by name. It comes last and Home does not wait for it: nothing stands
// below it that would move, and nothing is said while it is not known.
import type { PlanChange } from "../../../src/shared/plan-changes";
import type { PlanChangesRead } from "../../../src/studio/server-plan-changes";
import { writeAddress } from "../address";
import { changesSentence } from "../history/change-words";
import { changesPath } from "../history/usePlanChanges";
import { moment } from "./moment";
import type { Period } from "./periods";
import { useRead } from "./useRead";

const named = 3;

export function PlanChanged({
  period,
  round,
  isDue,
}: {
  period: Period;
  round: number;
  /** What else is on Home is there. */
  isDue: boolean;
}) {
  const { value, error } = useRead<PlanChangesRead>(
    isDue
      ? changesPath({
          since: period.bounds[period.before ? 1 : 0],
          lines: named,
        })
      : null,
    round,
    "plan-changes",
  );
  // Its way there comes with it, or alone where it cannot be read.
  if (!value && !error) return null;
  return (
    <div className="plan-changed">
      {value && <Said of={value} time={period.id} />}
      <p>
        <a
          className="text-link"
          href={writeAddress({
            ...{ view: "plan", show: "history", time: period.id },
          })}
        >
          What changed in the plan
        </a>
      </p>
    </div>
  );
}

function Said({
  of: { counts, notKept, items },
  time,
}: {
  of: PlanChangesRead;
  time: string;
}) {
  if (notKept && !notKept.keptFrom)
    return <p>What changed in the plan in these days is not known.</p>;
  if (!counts) return null;
  const { isMore, ...kinds } = counts,
    all = Object.values(kinds).reduce((sum, n) => sum + n, 0),
    names = items.flatMap(recordsOf).slice(0, named),
    left = all - names.length;
  return (
    <>
      <p>
        {!all && !notKept
          ? "No record of the plan changed."
          : changesSentence(
              counts,
              notKept?.keptFrom
                ? `since ${moment(notKept.keptFrom)}`
                : "in the plan",
            ).join(" ")}
      </p>
      {names.length > 0 && (
        <p>
          {names.map(({ id, title }, i) => (
            <span key={id}>
              {i > 0 && ", "}
              <a
                className="text-link"
                href={writeAddress({
                  ...{ view: "plan", show: "history", time },
                  changed: id,
                })}
              >
                {title}
              </a>
            </span>
          ))}
          {isMore
            ? " and more"
            : left > 0 && ` and ${left.toLocaleString("en")} more`}
        </p>
      )}
    </>
  );
}
const recordsOf = (one: PlanChange): { id: string; title: string }[] =>
  one.is === "record"
    ? [{ id: one.id, title: one.title }]
    : one.is === "many"
      ? one.first
      : [];
