// SPDX-License-Identifier: MIT
// What changed in the plan since one was here, or in another time: one
// sentence for all of it, then a line for each record, under its day.
import { Fragment, useState } from "react";
import { periodsOf, useToday, type Period } from "../home/periods";
import { NotRead } from "../home/NotRead";
import { dayName } from "../home/moment";
import { Button } from "../ui/Button";
import { Segmented } from "../ui/Segmented";
import { changesSentence } from "./change-words";
import { ChangeLines } from "./ChangeLines";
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
  onRecord,
  onQuestion,
  onCompare,
}: {
  /** The time its address names; without one, since one was here. */
  time: string;
  round: number;
  /** Whose answers are "you". */
  you: string | null;
  onTime: (time: HistoryTime) => void;
  onRecord: (id: string) => void;
  onQuestion: (id: string) => void;
  onCompare: () => void;
}) {
  const [again, setAgain] = useState(0),
    today = useToday();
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
  const isEmpty = !!first && !changes.items.length && !changes.hasOlder;
  // Nobody was here before, or nothing changed since: then the last days.
  const isWeekToo = time === "visit" && isEmpty,
    isFirstVisit = time === "visit" && first?.visit === null;
  const retry = () => setAgain((n) => n + 1);
  return (
    <section className="plan-history" aria-labelledby="plan-history-title">
      <header>
        <h2 id="plan-history-title">
          {!first || isFirstVisit ? (
            "What changed in the plan"
          ) : first.counts && period ? (
            <Sentence parts={changesSentence(first.counts, period.said)} />
          ) : first.keptFrom ? (
            `What changed in the plan since ${dayName(new Date(first.keptFrom), new Date())}`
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
        {first?.keptFrom && (
          <p className="history-quiet">
            What changed before {dayName(new Date(first.keptFrom), new Date())}{" "}
            was not kept for each record.
          </p>
        )}
      </header>
      {!first ? (
        <NotRead error={changes.error} rows={8} onRetry={retry} />
      ) : isWeekToo ? (
        <LastDays
          today={today}
          round={round + again}
          you={you}
          onRecord={onRecord}
          onQuestion={onQuestion}
          onRetry={retry}
        />
      ) : (
        <>
          <ChangeLines
            items={changes.items}
            names={changes.names}
            since={changes.from}
            you={you}
            round={round + again}
            onRecord={onRecord}
            onQuestion={onQuestion}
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
  );
}
/** The time before a period is none of it. */
const from = ({ before, bounds }: Period) => bounds[before ? 1 : 0]!;

function LastDays({
  today,
  round,
  you,
  onRecord,
  onQuestion,
  onRetry,
}: {
  today: number;
  round: number;
  you: string | null;
  onRecord: (id: string) => void;
  onQuestion: (id: string) => void;
  onRetry: () => void;
}) {
  const week = periodsOf(today, null).find(({ id }) => id === "week")!;
  const changes = usePlanChanges(from(week), round),
    { first } = changes;
  if (!first)
    return <NotRead error={changes.error} rows={8} onRetry={onRetry} />;
  return (
    <>
      {first.counts && (
        <h3 className="history-before">
          <Sentence parts={changesSentence(first.counts, week.said)} />
        </h3>
      )}
      <ChangeLines
        items={changes.items}
        names={changes.names}
        since={changes.from}
        you={you}
        round={round}
        onRecord={onRecord}
        onQuestion={onQuestion}
      />
      <Older changes={changes} />
    </>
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
