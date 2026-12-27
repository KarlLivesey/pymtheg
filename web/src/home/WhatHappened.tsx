// SPDX-License-Identifier: MIT
// What happened in a time: the numbers that are known, one of them over its
// days, and the newest things themselves, each leading to what it is.
import { useState, type ReactNode } from "react";
import type { Happened } from "../../../src/architecture/happened";
import { writeAddress } from "../address";
import { QuestionSign } from "../questions/QuestionSign";
import { follow } from "../Rail";
import { Segmented } from "../ui/Segmented";
import { StateMark } from "../ui/StateMark";
import { shownState } from "../ui/state";
import { beforeWords, countsOf, type Count, type Kind } from "./happened-words";
import { clock, dayName } from "./moment";
import { NotRead } from "./NotRead";
import type { Period, PeriodId } from "./periods";
import { RecordLink } from "./RecordLink";
import type { Read } from "./useRead";
import "./happened.css";

const linesShown = 6;

export function WhatHappened({
  read,
  periods,
  period,
  told,
  onPeriod,
  you,
  onRecord,
  onQuestion,
  onHistory,
  onRetry,
}: {
  read: Read<Happened>;
  periods: readonly Period[];
  period: Period;
  /** The one that was read: another, for a moment, after a press. */
  told: Period;
  onPeriod: (period: PeriodId) => void;
  /** Whose answers are "you". */
  you: string | null;
  onRecord: (id: string) => void;
  onQuestion: (id: string) => void;
  onHistory: () => void;
  onRetry: () => void;
}) {
  const [chosen, setChosen] = useState<Kind>();
  const found = read.value,
    counts = found ? countsOf(found, told) : [];
  const shown =
    counts.find(({ kind }) => kind === chosen) ??
    counts.find(({ now }) => now > 0) ??
    counts[0];
  return (
    <section
      className="home-happened"
      aria-labelledby="home-happened-title"
      tabIndex={-1}
    >
      <header>
        <h2 id="home-happened-title">What happened</h2>
      </header>
      <Segmented
        label="In which time"
        options={periods.map(({ id, name }) => [id, name] as const)}
        value={period.id}
        onChange={onPeriod}
      />
      {!found || !shown ? (
        <NotRead error={read.error} rows={8} onRetry={onRetry} />
      ) : (
        <>
          <div
            className="happened-counts"
            role="group"
            aria-label="Shown by the day"
          >
            {counts.map((count) => (
              <button
                key={count.kind}
                type="button"
                aria-pressed={count.kind === shown.kind}
                onClick={() => setChosen(count.kind)}
              >
                <strong>{count.now.toLocaleString("en")}</strong>{" "}
                <span>{count.name}</span>{" "}
                <small>{beforeWords(count, told)}</small>
              </button>
            ))}
          </div>
          <Unknown found={found} />
          <Days count={shown} period={told} />
          <Lines
            found={found}
            period={told}
            total={counts.reduce((n, { now }) => n + now, 0)}
            you={you}
            onRecord={onRecord}
            onQuestion={onQuestion}
          />
        </>
      )}
      {(found || read.error) && (
        <button type="button" className="text-link" onClick={onHistory}>
          Who saved what in the plan
        </button>
      )}
    </section>
  );
}

/** What is not known is said, and does not stand there as none. */
function Unknown({ found: { built, changes } }: { found: Happened }) {
  const says = [
    "unknown" in built &&
      "Which records got their code is not known: the code has not been read.",
    "hasUndated" in built &&
      built.hasUndated &&
      "A record built by changing older code is not counted: the day is not known.",
    "unknown" in changes &&
      changes.unknown === "not-trusted" &&
      "What reached the main branch is not known: this project is not trusted, so Git is not asked.",
    "unknown" in changes &&
      changes.unknown === "not-read" &&
      "What reached the main branch is not known: Git gave no answer.",
  ].filter((one) => typeof one === "string");
  return says.map((one) => (
    <p key={one} className="home-quiet">
      {one}
    </p>
  ));
}

function Days({
  count: { days, name },
  period,
}: {
  count: Count;
  period: Period;
}) {
  if (days.length < 2) return null;
  const most = Math.max(...days.map((n = 0) => n), 1),
    begins = period.bounds.slice(period.before ? 1 : 0),
    isLong = days.length > 10;
  const dayOf = (i: number) => new Date(begins[i]!);
  return (
    <figure className="happened-days" data-long={isLong || undefined}>
      <figcaption>
        {name.charAt(0).toUpperCase() + name.slice(1)}, by the day
      </figcaption>
      <ol>
        {days.map((n, i) => {
          const isToday = i === days.length - 1,
            // Of many only what stands out has its number and its day.
            isTold = !isLong || isToday || (most > 1 && n === most);
          return (
            <li key={begins[i]} data-today={isToday || undefined}>
              <span className="sr-only">
                {dayName(dayOf(i), new Date())}: {n ?? "not known"}
              </span>
              <b aria-hidden="true">{n && isTold ? n : ""}</b>
              <i
                data-unknown={n === undefined || undefined}
                style={{ height: `${((n ?? 0) / most) * 48}px` }}
              />
              <small aria-hidden="true">
                {isLong
                  ? (days.length - 1 - i) % 7 === 0
                    ? dayOf(i).getDate()
                    : ""
                  : dayOf(i).toLocaleDateString("en", { weekday: "short" })}
              </small>
            </li>
          );
        })}
      </ol>
    </figure>
  );
}

interface Line {
  key: string;
  at: string;
  line: ReactNode;
}
function Lines({
  found: { built, changes, answered },
  period,
  total,
  you,
  onRecord,
  onQuestion,
}: {
  found: Happened;
  period: Period;
  total: number;
  you: string | null;
  onRecord: (id: string) => void;
  onQuestion: (id: string) => void;
}) {
  const from = period.bounds[period.before ? 1 : 0]!;
  const all: Line[] = [
    ...("latest" in built ? built.latest : []).map(({ record, title, at }) => ({
      key: `built ${record}`,
      at,
      line: (
        <RecordLink
          id={`plan:${record}`}
          className="happened-line"
          onOpen={onRecord}
        >
          <span>{title}</span>
          <small>
            <StateMark state={shownState("built")} />
          </small>
        </RecordLink>
      ),
    })),
    ...("latest" in changes ? changes.latest : []).map(
      ({ title, at, isMerge, number }, i) => ({
        key: `change ${at} ${i}`,
        at,
        line: (
          <p className="happened-line">
            <span>{title}</span>
            <small>
              {[isMerge && "merged", number].filter(Boolean).join(" · ") ||
                clock(new Date(at))}
            </small>
          </p>
        ),
      }),
    ),
    ...answered.latest.map(({ question, title, answer, by, at }) => ({
      key: `answer ${question}`,
      at,
      line: (
        <a
          className="happened-line"
          href={writeAddress({ view: "plan", show: "questions", question })}
          onClick={(event) => follow(event, () => onQuestion(question))}
        >
          <span>
            {title} <strong>{answer}</strong>
          </span>
          <small>
            <QuestionSign look="answered" />
            {by ? `${by === you ? "you" : by} decided` : "decided"}
          </small>
        </a>
      ),
    })),
  ]
    .filter(({ at }) => at >= from)
    .toSorted((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
    .slice(0, linesShown);
  // It speaks of what is counted alone: other things can have no day.
  if (!all.length)
    return (
      <p className="home-quiet">Nothing counted here happened {period.said}.</p>
    );
  const days = new Map<string, Line[]>();
  for (const one of all) {
    const name = dayName(new Date(one.at), new Date());
    days.set(name, [...(days.get(name) ?? []), one]);
  }
  return (
    <>
      {[...days].map(([name, lines]) => (
        <section key={name} className="happened-day">
          <h3>{name.charAt(0).toUpperCase() + name.slice(1)}</h3>
          <ul>
            {lines.map(({ key, line }) => (
              <li key={key}>{line}</li>
            ))}
          </ul>
        </section>
      ))}
      {total > all.length && (
        <p className="home-quiet">
          and {(total - all.length).toLocaleString("en")} more
        </p>
      )}
    </>
  );
}
