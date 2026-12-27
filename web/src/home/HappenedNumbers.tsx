// SPDX-License-Identifier: MIT
// What happened in a time, in numbers: each that is known, what is not, and
// one of them over its days.
import type { Happened } from "../../../src/architecture/happened";
import { beforeWords, type Count, type Kind } from "./happened-words";
import { dayName } from "./moment";
import type { Period } from "./periods";
import "./happened.css";

export function Counts({
  label,
  counts,
  pressed,
  period,
  onPress,
}: {
  label: string;
  counts: readonly Count[];
  pressed: Kind | undefined;
  period: Period;
  onPress: (kind: Kind) => void;
}) {
  return (
    <div className="happened-counts" role="group" aria-label={label}>
      {counts.map((count) => (
        <button
          key={count.kind}
          type="button"
          aria-pressed={count.kind === pressed}
          onClick={() => onPress(count.kind)}
        >
          <strong>{count.now.toLocaleString("en")}</strong>{" "}
          <span>{count.name}</span> <small>{beforeWords(count, period)}</small>
        </button>
      ))}
    </div>
  );
}

/** What is not known is said, and does not stand there as none. */
export function Unknown({
  found: { built, changes },
  only,
}: {
  found: Happened;
  /** What was asked for alone: then of that it is said in any case. */
  only?: Kind | undefined;
}) {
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
    "unknown" in changes &&
      changes.unknown === "no-git" &&
      only === "changes" &&
      "What reached the main branch is not known: this project has no Git.",
  ].filter((one) => typeof one === "string");
  return says.map((one) => (
    <p key={one} className="home-quiet">
      {one}
    </p>
  ));
}

export function Days({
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
