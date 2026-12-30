// SPDX-License-Identifier: MIT
// What changed in the plan since one was here, or in another time: one
// sentence for all of it, then a line for each record, under its day.
import { Fragment, useEffect, useRef, useState } from "react";
import { periodsOf, useToday, type Period } from "../home/periods";
import { NotRead } from "../home/NotRead";
import type { PlanChangesRead } from "../../../src/studio/server-plan-changes";
import { moment } from "../home/moment";
import { Button } from "../ui/Button";
import { Segmented } from "../ui/Segmented";
import { changesSentence, whyNotKnown } from "./change-words";
import { useUnreadHere } from "../plan-unread";
import { ChangeLines } from "./ChangeLines";
import { ChangeSide } from "./ChangeSide";
import { usePlanChanges } from "./usePlanChanges";
import "./plan-history.css";

export type HistoryTime = Period["id"] | "all";
const isTime = (time: string): time is HistoryTime =>
  ["visit", "today", "week", "month", "all"].includes(time);

export function PlanHistory({
  time: asked,
  round,
  you,
  active,
  onTime,
  chosen,
  onChoose,
  taken,
}: {
  /** The time its address names; without one, since one was here. */
  time: string;
  round: number;
  /** Whose answers are "you". */
  you: string | null;
  /** The version that is the plan of today. */
  active: string;
  onTime: (time: HistoryTime) => void;
  chosen: string;
  onChoose: (id: string) => void;
  /** How often the plan was taken from another version: this is what one sees
   * then. */
  taken: number;
}) {
  const [again, setAgain] = useState(0),
    today = useToday(),
    page = useRef<HTMLDivElement>(null),
    title = useRef<HTMLHeadingElement>(null);
  const time = isTime(asked) ? asked : "visit";
  const since =
    time === "visit"
      ? "visit"
      : time === "all"
        ? undefined
        : from(periodsOf(today, null).find(({ id }) => id === time)!);
  const newest = round + again,
    [shown, setShown] = useState(newest);
  const changes = usePlanChanges(since, shown),
    { first } = changes;
  const periods = periodsOf(today, first?.visit ?? null),
    period = periods.find(({ id }) => id === time);
  const isEmpty =
    !!first && !first.notKept && !changes.items.length && !changes.hasOlder;
  // Nobody was here before, or nothing changed since: then the last days.
  const isWeekToo = time === "visit" && isEmpty,
    isFirstVisit = time === "visit" && first?.visit === null;
  const week = periodsOf(today, null).find(({ id }) => id === "week")!,
    lastDays = usePlanChanges(isWeekToo ? from(week) : null, shown),
    listed = isWeekToo ? lastDays : changes;
  const unread = useUnreadHere(!listed.first && !!listed.error),
    retry = () => {
      setAgain((n) => n + 1);
      unread?.again();
    };
  // Something newer is read at once, whichever of the two is listed. Who has
  // read on is told of it, and nothing moves.
  const hasReadOn = changes.hasReadOn || lastDays.hasReadOn,
    hasNewer = shown !== newest && hasReadOn;
  if (shown !== newest && !hasReadOn) setShown(newest);
  // Back from the plan as it was: at the line one went from.
  const isRead = !!first;
  useEffect(() => {
    if (isRead && document.activeElement === document.body)
      (
        page.current?.querySelector<HTMLElement>("[aria-current]") ??
        (taken ? title.current : null)
      )?.focus();
  }, [isRead, taken]);
  const close = () => {
    const line = page.current?.querySelector<HTMLElement>("[aria-current]");
    onChoose("");
    // It can be drawn only once nothing lies over it.
    requestAnimationFrame(() => line?.focus());
  };
  const inLastDays =
    isWeekToo &&
    lastDays.first &&
    (lastDays.first.notKept ? (
      <NotKept read={lastDays.first} said={week.said} />
    ) : (
      lastDays.first.counts && (
        <Sentence parts={changesSentence(lastDays.first.counts, week.said)} />
      )
    ));
  return (
    <div ref={page} className={`history-page ${chosen ? "has-side" : ""}`}>
      <section className="plan-history" aria-labelledby="plan-history-title">
        <header>
          <h2 ref={title} id="plan-history-title" tabIndex={-1}>
            {first?.notKept && !isFirstVisit ? (
              <NotKept read={first} said={period?.said} />
            ) : !first || isFirstVisit ? (
              // On a first visit the last days are all there is to say.
              inLastDays || "What changed in the plan"
            ) : first.counts && period ? (
              <Sentence parts={changesSentence(first.counts, period.said)} />
            ) : (
              "All that changed in the plan"
            )}
          </h2>
          <Segmented
            label="In which time"
            options={[
              ...periods.map(({ id, name }) => [id, name] as const),
              ["all", "All"] as const,
            ]}
            value={isFirstVisit ? "week" : time}
            onChange={onTime}
          />
          {first?.notKept && (
            <p className="history-quiet">
              What changed {first.notKept.keptFrom ? "before that" : "in it"}{" "}
              {whyNotKnown}
            </p>
          )}
          {hasNewer && (
            <p role="status">
              The plan was changed since.{" "}
              <button
                type="button"
                className="text-link"
                onClick={() => setShown(newest)}
              >
                Show it
              </button>
            </p>
          )}
        </header>
        {inLastDays && !isFirstVisit && (
          <h3 className="history-before">{inLastDays}</h3>
        )}
        {!listed.first ? (
          <NotRead error={listed.error} rows={8} onRetry={retry} />
        ) : (
          <>
            <ChangeLines
              items={listed.items}
              names={listed.names}
              since={listed.from}
              upTo={listed.first.upTo}
              you={you}
              round={newest}
              time={time}
              chosen={chosen}
              active={active}
              onChoose={onChoose}
            />
            <Older changes={listed} />
          </>
        )}
      </section>
      {chosen && (first || changes.error) && (
        <ChangeSide
          id={chosen}
          time={asked}
          since={listed.from}
          round={newest}
          you={you}
          active={active}
          onClose={close}
        />
      )}
    </div>
  );
}
/** The time before a period is none of it. */
const from = ({ before, bounds }: Period) => bounds[before ? 1 : 0]!;

/** Known to be nothing and not known are two things: it speaks of the time from
 * which it is known, or says that nothing is. */
function NotKept({
  read: { notKept, counts },
  said,
}: {
  read: PlanChangesRead;
  /** The time; none is all of it. */
  said: string | undefined;
}) {
  if (!notKept?.keptFrom)
    return `What changed in the plan${said ? ` ${said}` : ""} is not known`;
  const known = `since ${moment(notKept.keptFrom)}`;
  return counts ? (
    <Sentence parts={changesSentence(counts, known)} />
  ) : (
    `What changed in the plan ${known}`
  );
}

/** A narrow page breaks it between its parts, not within one. */
const Sentence = ({ parts }: { parts: string[] }) =>
  parts.map((part, i) => (
    <Fragment key={i}>
      {i > 0 && " "}
      <span>{part}</span>
    </Fragment>
  ));

function Older({ changes }: { changes: ReturnType<typeof usePlanChanges> }) {
  const { hasOlder, more, readOlder, lostSince } = changes;
  return (
    <>
      {/* Taken out while one read on. */}
      {lostSince && (
        <p className="history-quiet" role="status">
          What changed before{" "}
          {lostSince.keptFrom ? moment(lostSince.keptFrom) : "this"}{" "}
          {whyNotKnown}
        </p>
      )}
      {hasOlder && (
        <p>
          <Button aria-disabled={more.isAwaited} onClick={readOlder}>
            {more.isAwaited ? "Reading…" : "Show older"}
          </Button>
          {more.error && <span role="alert"> Not read: {more.error}</span>}
        </p>
      )}
    </>
  );
}
