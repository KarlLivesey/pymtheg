// SPDX-License-Identifier: MIT
// Every change of one record, the newest first: beside the history and on the
// record's own page.
import { useEffect, useRef } from "react";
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

/** The record in the plan as a save left it, under the ID it had there; with a
 * time also the way back to the history. Where it has another ID by now (`of`)
 * one always comes back to that: its old one can be of another record. */
export const asItWas = (id: string, revision: string, time?: string, of = id) =>
  writeAddress({
    ...{ view: "plan", record: `plan:${id}`, rev: revision },
    ...backTo(id, time, of),
  });
const backTo = (id: string, time: string | undefined, of: string) =>
  time !== undefined || of !== id ? { changed: of, time: time ?? "all" } : {};

/** The plan as a change left it, but where that is the one that is shown. */
export function PlanThen({
  step: { id, change, revision },
  of = id,
  time,
  active,
}: {
  step: RecordStep;
  /** Its ID today, which the way back goes to. */
  of?: string;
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
              ...backTo(id, time, of),
            })
          : asItWas(id, revision, time, of)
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
  const oldest = steps.at(-1),
    onPress = useFocusOnOlder(hasMore, pages.length);
  const names = Object.assign({}, ...pages.map((page) => page.names)) as Record<
    string,
    string
  >;
  return (
    <section className="change-steps">
      <h3>
        {hasMore
          ? "Every change of it"
          : oldest?.change === "new" && !oldest.hadId
            ? steps.length === 1
              ? "Not changed since it was written down"
              : `Changed ${often(steps.length - 1)} since it was written down`
            : // What came before the oldest was not kept, or came from another
              // checkout, or stands under another ID: they are not all there
              // were.
              "The changes of it that are known"}
      </h3>
      <ol>
        {steps.map((step) => (
          <Step
            key={step.revision}
            step={step}
            of={first.idNow ?? id}
            time={time}
            names={names}
            you={you}
            active={active}
          />
        ))}
      </ol>
      {hasMore && (
        <Button
          aria-disabled={isAwaited}
          onClick={(event) => {
            onPress(event.currentTarget);
            readOn();
          }}
        >
          {isAwaited ? "Reading…" : "Show older"}
        </Button>
      )}
      {error && <p role="alert">Not read: {error}</p>}
    </section>
  );
}

/** Where the button goes with the last page, the focus goes on to the first of
 * the lines that came. */
function useFocusOnOlder(hasMore: boolean, pages: number) {
  const next = useRef<{ list: Element; from: number }>(undefined);
  useEffect(() => {
    const { list, from } = next.current ?? {};
    if (hasMore) return;
    next.current = undefined;
    const line = list?.querySelectorAll("li")[from!];
    // Somebody may have gone on to another place meanwhile.
    if (!line || document.activeElement !== document.body) return;
    line.tabIndex = -1;
    line.focus();
  }, [hasMore, pages]);
  return (button: Element) => {
    const list = button.closest("section");
    if (list) next.current = { list, from: list.querySelectorAll("li").length };
  };
}

function Step({
  step,
  of,
  time,
  names,
  you,
  active,
}: {
  step: RecordStep;
  of: string;
  time: string | undefined;
  names: Record<string, string>;
  you: string | null;
  active: string;
}) {
  const who = savedByWords(step),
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
      ) : step.change === "new" && step.hadId ? (
        <p>
          {hadWords(step.hadId)} What was changed under that ID is not known
          here.
        </p>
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
      <PlanThen step={step} of={of} time={time} active={active} />
    </li>
  );
}

export const hadWords = (id: string) => `Its ID was ${id} before.`;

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
      {change.hadId && <p>{hadWords(change.hadId)}</p>}
      {told.map((one, i) => (
        <p key={i}>
          {"says" in one ? (
            <Says says={one.says} {...(one.now ? { now: one.now } : {})} />
          ) : (
            `${one.of} has other words now.`
          )}
        </p>
      ))}
      {(isMore || !(told.length || change.hadId)) && (
        <p>How it is stored is different.</p>
      )}
    </>
  );
}
