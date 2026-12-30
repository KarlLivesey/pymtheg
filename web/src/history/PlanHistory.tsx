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
import { changesSentence } from "./change-words";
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
  onTime,
  chosen,
  onChoose,
  onCompare,
}: {
  /** The time its address names; without one, since one was here. */
  time: string;
  round: number;
  /** Whose answers are "you". */
  you: string | null;
  onTime: (time: HistoryTime) => void;
  chosen: string;
  onChoose: (id: string) => void;
  onCompare: () => void;
}) {
  const [again, setAgain] = useState(0),
    today = useToday(),
    page = useRef<HTMLDivElement>(null);
  const time = isTime(asked) ? asked : "visit";
  const since =
    time === "visit"
      ? "visit"
      : time === "all"
        ? undefined
        : from(periodsOf(today, null).find(({ id }) => id === time)!);
  const changes = usePlanChanges(since, round + again),
    { first } = changes;
  const periods = periodsOf(today, first?.visit ?? null),
    period = periods.find(({ id }) => id === time);
  const isEmpty =
    !!first && !first.notKept && !changes.items.length && !changes.hasOlder;
  // Nobody was here before, or nothing changed since: then the last days.
  const isWeekToo = time === "visit" && isEmpty,
    isFirstVisit = time === "visit" && first?.visit === null;
  const retry = () => setAgain((n) => n + 1);
  const week = periodsOf(today, null).find(({ id }) => id === "week")!;
  // Back from the plan as it was: at the line one went from.
  const isRead = !!first;
  useEffect(() => {
    if (isRead && document.activeElement === document.body)
      page.current?.querySelector<HTMLElement>("[aria-current]")?.focus();
  }, [isRead]);
  const close = () => {
    const line = page.current?.querySelector<HTMLElement>("[aria-current]");
    onChoose("");
    // It can be drawn only once nothing lies over it.
    requestAnimationFrame(() => line?.focus());
  };
  return (
    <div ref={page} className={`history-page ${chosen ? "has-side" : ""}`}>
      <section className="plan-history" aria-labelledby="plan-history-title">
        <header>
          <h2 id="plan-history-title">
            {first?.notKept && !isFirstVisit ? (
              <NotKept read={first} said={period?.said} />
            ) : !first || isFirstVisit ? (
              "What changed in the plan"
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
              What changed {first.notKept.keptFrom ? "before that" : "in it"} is
              not known: it came from another checkout, was taken out of the
              history, or is from before changes were kept.
            </p>
          )}
          {changes.hasNewer && (
            <p role="status">
              The plan was changed since.{" "}
              <button
                type="button"
                className="text-link"
                onClick={changes.showNewer}
              >
                Show it
              </button>
            </p>
          )}
        </header>
        {!first ? (
          <NotRead error={changes.error} rows={8} onRetry={retry} />
        ) : isWeekToo ? (
          <LastDays
            week={week}
            round={round + again}
            you={you}
            chosen={chosen}
            onChoose={onChoose}
            onRetry={retry}
          />
        ) : (
          <>
            <ChangeLines
              items={changes.items}
              names={changes.names}
              since={changes.from}
              upTo={first.upTo}
              you={you}
              round={round + again}
              time={time}
              chosen={chosen}
              onChoose={onChoose}
            />
            <Older changes={changes} />
          </>
        )}
        <p>
          <button type="button" className="text-link" onClick={onCompare}>
            Compare two saved versions of the plan
          </button>
        </p>
      </section>
      {chosen && (first || changes.error) && (
        <ChangeSide
          id={chosen}
          time={asked}
          since={isWeekToo ? from(week) : changes.from}
          round={round + again}
          you={you}
          onClose={close}
        />
      )}
    </div>
  );
}
/** The time before a period is none of it. */
const from = ({ before, bounds }: Period) => bounds[before ? 1 : 0]!;

function LastDays({
  week,
  round,
  you,
  chosen,
  onChoose,
  onRetry,
}: {
  week: Period;
  round: number;
  you: string | null;
  chosen: string;
  onChoose: (id: string) => void;
  onRetry: () => void;
}) {
  const changes = usePlanChanges(from(week), round),
    { first } = changes;
  if (!first)
    return <NotRead error={changes.error} rows={8} onRetry={onRetry} />;
  return (
    <>
      <h3 className="history-before">
        {first.notKept ? (
          <NotKept read={first} said={week.said} />
        ) : (
          first.counts && (
            <Sentence parts={changesSentence(first.counts, week.said)} />
          )
        )}
      </h3>
      <ChangeLines
        items={changes.items}
        names={changes.names}
        since={changes.from}
        upTo={first.upTo}
        you={you}
        round={round}
        time=""
        chosen={chosen}
        onChoose={onChoose}
      />
      <Older changes={changes} />
    </>
  );
}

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
  const { hasOlder, more, readOlder } = changes;
  if (!hasOlder) return null;
  return (
    <p>
      <Button aria-disabled={more.isAwaited} onClick={readOlder}>
        {more.isAwaited ? "Reading…" : "Show older"}
      </Button>
      {more.error && <span role="alert"> Not read: {more.error}</span>}
    </p>
  );
}
