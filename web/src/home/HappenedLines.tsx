// SPDX-License-Identifier: MIT
// The newest things that happened, under their days, each leading to what it
// is.
import type { ReactNode } from "react";
import type { Happened } from "../../../src/architecture/happened";
import { writeAddress } from "../address";
import { QuestionSign } from "../questions/QuestionSign";
import { answerVerb } from "../questions/question-words";
import { follow } from "../Rail";
import { StateMark } from "../ui/StateMark";
import { shownState } from "../ui/state";
import type { Count } from "./happened-words";
import { clock, dayName } from "./moment";
import type { Period } from "./periods";
import { RecordLink } from "./RecordLink";

interface Line {
  key: string;
  at: string;
  line: ReactNode;
}
export function HappenedLines({
  found: { built, changes, answered },
  period,
  counts,
  most,
  you,
  onRecord,
  onQuestion,
}: {
  found: Happened;
  period: Period;
  /** The numbers whose things are listed. */
  counts: readonly Count[];
  most: number;
  you: string | null;
  onRecord: (id: string) => void;
  onQuestion: (id: string) => void;
}) {
  const from = period.bounds[period.before ? 1 : 0]!;
  const isListed = (kind: Count["kind"]) =>
    counts.some((one) => one.kind === kind);
  const total = counts.reduce((n, { now }) => n + now, 0);
  const all: Line[] = [
    ...("latest" in built && isListed("built") ? built.latest : []).map(
      ({ record, title, at }) => ({
        key: `built ${record}`,
        at,
        line: (
          <RecordLink
            id={`plan:${record}`}
            className="happened-line happened-short"
            onOpen={onRecord}
          >
            <StateMark state={shownState("built")}>
              <span className="sr-only">built</span>
            </StateMark>
            <strong>{title}</strong>
            <small>{clock(new Date(at))}</small>
          </RecordLink>
        ),
      }),
    ),
    ...("latest" in changes && isListed("changes") ? changes.latest : []).map(
      ({ title, at, isMerge, number }, i) => ({
        key: `change ${at} ${i}`,
        at,
        line: (
          <p className="happened-line">
            <strong>{title}</strong>
            <small>
              {isMerge ? "merged" : "changed"}
              {number && ` as ${number}`}, {clock(new Date(at))}
            </small>
          </p>
        ),
      }),
    ),
    ...(isListed("answered") ? answered.latest : []).map(
      ({ question, title, answer, by, at, isTold }) => ({
        key: `answer ${question}`,
        at,
        line: (
          <a
            className="happened-line"
            href={writeAddress({ view: "plan", show: "questions", question })}
            onClick={(event) => follow(event, () => onQuestion(question))}
          >
            <QuestionSign look="answered" />
            <strong>{title}</strong>
            <small>
              “{answer}”
              {by
                ? `, ${by === you ? "you" : by} ${answerVerb({ isTold })}`
                : ", decided"}
            </small>
          </a>
        ),
      }),
    ),
  ]
    .filter(({ at }) => at >= from)
    .toSorted((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
    .slice(0, most);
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
