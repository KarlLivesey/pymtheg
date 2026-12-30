// SPDX-License-Identifier: MIT
// Every change of one record, the newest first: beside the history and on the
// record's own page.
import type {
  RecordChange,
  RecordHistory,
  RecordStep,
} from "../../../src/shared/plan-changes";
import { capital } from "../../../src/shared/project-sentence";
import { writeAddress } from "../address";
import { moment } from "../home/moment";
import { Button } from "../ui/Button";
import { usePages } from "../ui/usePages";
import { Says } from "./ChangeLines";
import { changeSaid, differencesOf, often, savedByWords } from "./change-words";
import "./plan-history.css";

export const recordPath = (ask: Record<string, string | number | undefined>) =>
  `plan-changes/record?${new URLSearchParams(
    Object.entries(ask).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, String(value)]],
    ),
  ).toString()}`;

/** The record in the plan as a save left it; with a time also the way back to
 * the history. */
export const asItWas = (id: string, revision: string, time?: string) =>
  writeAddress({
    ...{ view: "plan", record: `plan:${id}`, rev: revision },
    ...(time === undefined ? {} : { changed: id, time }),
  });

/** The plan as a change left it, but where that is the one that is shown. */
export function PlanThen({
  step: { id, change, revision },
  time,
  active,
}: {
  step: RecordStep;
  /** The time of the history that one comes back to; none from the record. */
  time?: string | undefined;
  active: string;
}) {
  if (revision === active) return null;
  return (
    <a
      className="text-link"
      href={
        change === "gone"
          ? // It is not there any more: the list is.
            writeAddress({
              ...{ view: "plan", show: "list", rev: revision },
              ...(time === undefined ? {} : { changed: id, time }),
            })
          : asItWas(id, revision, time)
      }
    >
      The plan as it was then
    </a>
  );
}

/** Every change of it, also of before the time. */
export function Steps({
  id,
  time,
  first,
  you,
  active,
  upToVersion,
}: {
  id: string;
  time?: string | undefined;
  first: RecordHistory;
  you: string | null;
  /** The version that is shown: nothing leads there as "then". */
  active: string;
  /** The older ones are asked for like the first. */
  upToVersion?: string | undefined;
}) {
  const { pages, hasMore, isAwaited, error, readOn } = usePages(
      first,
      ({ next }) =>
        next === undefined
          ? undefined
          : recordPath({ id, upToVersion, before: next }),
    ),
    steps = pages.flatMap((page) => page.steps);
  const names = Object.assign({}, ...pages.map((page) => page.names)) as Record<
    string,
    string
  >;
  return (
    <section className="change-steps">
      <h3>
        {hasMore
          ? "Every change of it"
          : steps.at(-1)?.change === "new"
            ? `Changed ${often(steps.length - 1)} since it was written down`
            : // What came before the oldest was not kept, or came from another
              // checkout: they are not all there were.
              "The changes of it that are known"}
      </h3>
      <ol>
        {steps.map((step) => (
          <Step
            key={step.revision}
            step={step}
            time={time}
            names={names}
            you={you}
            active={active}
          />
        ))}
      </ol>
      {hasMore && (
        <Button aria-disabled={isAwaited} onClick={readOn}>
          {isAwaited ? "Reading…" : "Show older"}
        </Button>
      )}
      {error && <p role="alert">Not read: {error}</p>}
    </section>
  );
}

function Step({
  step,
  time,
  names,
  you,
  active,
}: {
  step: RecordStep;
  time: string | undefined;
  names: Record<string, string>;
  you: string | null;
  active: string;
}) {
  const who = savedByWords(step.by),
    isWhole =
      step.change === "changed" &&
      !step.answer &&
      step.was !== undefined &&
      step.now !== undefined;
  return (
    <li>
      <p className="history-quiet">
        <time dateTime={step.at}>{capital(moment(step.at))}</time>
        {who && `, ${who}`}
      </p>
      {isWhole ? (
        // One looks closely here: all of it is said.
        <AllDifferent change={step} names={names} />
      ) : (
        <p>
          {step.change === "new"
            ? "Written down. "
            : step.change === "gone"
              ? "Taken out. "
              : ""}
          <Says {...changeSaid(step, names, you)} />
        </p>
      )}
      <PlanThen step={step} time={time} active={active} />
    </li>
  );
}

/** Every difference in a sentence of its own. */
function AllDifferent({
  change,
  names,
}: {
  change: RecordChange;
  names: Record<string, string>;
}) {
  const { told, isMore } = differencesOf(change, names);
  return (
    <>
      {told.map((one, i) => (
        <p key={i}>
          {"says" in one ? (
            <Says says={one.says} {...(one.now ? { now: one.now } : {})} />
          ) : (
            `${one.of} has other words now.`
          )}
        </p>
      ))}
      {(isMore || !told.length) && <p>How it is stored is different.</p>}
    </>
  );
}
