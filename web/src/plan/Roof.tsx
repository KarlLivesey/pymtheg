// SPDX-License-Identifier: MIT
// The open version as a roof: a course for each group, a slate for each
// record. Laid is done, an outline is to build; one look says how far it is
// and where something is wrong. Each slate opens its record; the arrow keys
// go along a course and between courses.
import { useState, type KeyboardEvent } from "react";
import type {
  PlanCourse,
  PlanRoof,
  PlanSlate,
} from "../../../src/shared/plan-list";
import { writeAddress } from "../address";
import { follow } from "../Rail";
import {
  countLooks,
  cutOf,
  layingOf,
  legend,
  lookOf,
  looks,
  severalOf,
  type IsYours,
  type Look,
} from "./slates";
import "./roof.css";

export function Roof({
  roof: { courses, others, counts, builtUnknown },
  name,
  isYours,
  isPhone,
  onOpen,
  onGroup,
}: {
  roof: PlanRoof;
  /** What it is the roof of: names the one course of a plan without groups. */
  name: string;
  isYours: IsYours;
  isPhone: boolean;
  onOpen: (record: string) => void;
  onGroup: (group: string) => void;
}) {
  const laying = layingOf(courses, isPhone),
    { perLine, each } = laying;
  const first = courses[0]?.slates?.[0]?.id;
  // One stop for Tab: the slate one was on.
  const [at, setAt] = useState<string>();
  const stop = courses.some(({ slates }) => slates?.some(({ id }) => id === at))
    ? at
    : first;
  const sums = countLooks(counts, isYours);
  const longest = Math.max(
    ...courses.map(({ total }) => Math.min(perLine, Math.ceil(total / each))),
  );
  return (
    <div
      className="roof"
      data-narrow={perLine > 40 || undefined}
      style={{ "--longest": Math.max(longest, 1) } as React.CSSProperties}
    >
      <div
        className="roof-courses"
        role="group"
        aria-label={`${name}, by its groups`}
        onKeyDown={goBetween}
      >
        {courses.map((course) => (
          <Course
            key={course.name}
            course={course}
            name={course.name || (courses.length > 1 ? "No group" : name)}
            isYours={isYours}
            laying={laying}
            isKnown={!builtUnknown}
            stop={stop}
            onStop={setAt}
            onOpen={onOpen}
            onGroup={onGroup}
          />
        ))}
        {others > 0 && (
          <p className="roof-others">
            {others.toLocaleString("en")} more{" "}
            {others === 1 ? "group" : "groups"}
          </p>
        )}
      </div>
      <ul className="roof-legend" aria-label="How they stand">
        {looks
          .filter((look) => sums[look] > 0)
          .map((look) => (
            <li key={look}>
              <span className={`roof-slate ${look}`} aria-hidden="true" />
              {sums[look].toLocaleString("en")}{" "}
              {look === "waits" && sums[look] === 1
                ? "waits for you"
                : look === "open" && builtUnknown
                  ? "to build or built: not known"
                  : legend[look]}
            </li>
          ))}
        {each > 1 && (
          <li className="roof-each">
            each slate is {each.toLocaleString("en")} records
          </li>
        )}
      </ul>
    </div>
  );
}

function Course({
  course: { name: group, total, done, slates, counts },
  name,
  isYours,
  laying: { perLine, each },
  isKnown,
  stop,
  onStop,
  onOpen,
  onGroup,
}: {
  course: PlanCourse;
  name: string;
  isYours: IsYours;
  laying: { perLine: number; each: number };
  /** Whether it is known what is built. */
  isKnown: boolean;
  stop: string | undefined;
  onStop: (record: string) => void;
  onOpen: (record: string) => void;
  onGroup: (group: string) => void;
}) {
  const all = total.toLocaleString("en"),
    said = isKnown ? `${done.toLocaleString("en")} of ${all}` : all;
  return (
    <div
      className="roof-course"
      role="group"
      aria-label={`${name}, ${said} ${isKnown ? "done" : total === 1 ? "record" : "records"}`}
    >
      <span className="roof-name">
        {group ? (
          <a
            href={writeAddress({ view: "plan", group })}
            onClick={(event) => follow(event, () => onGroup(group))}
          >
            {name}
          </a>
        ) : (
          name
        )}
      </span>
      <span className="roof-done">{said}</span>
      <div className="roof-lines">
        {slates
          ? inLines(slates, perLine).map((line, i) => (
              <SlateLine
                key={i}
                slates={line}
                perLine={perLine}
                isYours={isYours}
                stop={stop}
                onStop={onStop}
                onOpen={onOpen}
              />
            ))
          : inLines(severalOf(countLooks(counts, isYours), each), perLine).map(
              (line, i) => (
                <LookLine key={i} looks={line} of={`${name} ${i}`} />
              ),
            )}
      </div>
    </div>
  );
}

/** Records in one line, each a slate that opens it. */
export function SlateLine({
  slates,
  perLine,
  isYours,
  stop,
  onStop,
  onOpen,
}: {
  slates: readonly PlanSlate[];
  /** How many there can be in a line. */
  perLine: number;
  isYours: IsYours;
  /** The one that Tab comes to. */
  stop?: string | undefined;
  onStop?: ((record: string) => void) | undefined;
  onOpen: (record: string) => void;
}) {
  return (
    <div className="roof-line">
      {slates.map((slate, place) => (
        <Slate
          key={slate.id}
          slate={slate}
          isYours={isYours}
          isLate={place > perLine / 2}
          isStop={slate.id === stop}
          onStop={onStop}
          onOpen={onOpen}
        />
      ))}
    </div>
  );
}
/** One slate for several: how they stand, and not which they are. */
export function LookLine({
  looks,
  of,
}: {
  looks: readonly Look[];
  of: string;
}) {
  return (
    <div className="roof-line" aria-hidden="true">
      {looks.map((look, place) => (
        <span
          key={place}
          className={`roof-slate ${look}`}
          style={cut(`${of} ${place}`)}
        />
      ))}
    </div>
  );
}

function Slate({
  slate,
  isYours,
  isLate,
  isStop,
  onStop,
  onOpen,
}: {
  slate: PlanSlate;
  isYours: IsYours;
  /** In the right half: what it says goes to the left. */
  isLate: boolean;
  isStop: boolean;
  onStop?: ((record: string) => void) | undefined;
  onOpen: (record: string) => void;
}) {
  const { id, title } = slate,
    { look, word } = lookOf(slate, isYours),
    says = `${title}, ${word}`;
  return (
    <a
      href={writeAddress({ view: "plan", record: id })}
      className={`roof-slate ${look}`}
      style={cut(id)}
      tabIndex={isStop ? 0 : -1}
      aria-label={says}
      data-says={says}
      data-late={isLate || undefined}
      onFocus={() => onStop?.(id)}
      onClick={(event) => follow(event, () => onOpen(id))}
    />
  );
}

function cut(id: string): React.CSSProperties {
  const { tone, width } = cutOf(id);
  return {
    "--tone": tone ? `var(--slate-${tone + 1})` : "var(--slate)",
    "--cut": width,
  } as React.CSSProperties;
}

function inLines<T>(all: readonly T[], perLine: number): T[][] {
  const lines: T[][] = [];
  for (let i = 0; i < all.length; i += perLine)
    lines.push(all.slice(i, i + perLine));
  return lines;
}

/** Along the course; up and down to the slate that lies nearest there. */
function goBetween(event: KeyboardEvent<HTMLElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const from = (event.target as HTMLElement).closest("a.roof-slate"),
    line = from?.parentElement;
  if (!from || !line) return;
  const lines = [...event.currentTarget.querySelectorAll(".roof-line")],
    along = [...line.children];
  const middle = (of: Element) => {
    const { left, width } = of.getBoundingClientRect();
    return left + width / 2;
  };
  const nearest = (other: Element | undefined) =>
    [...(other?.children ?? [])].toSorted(
      (a, b) =>
        Math.abs(middle(a) - middle(from)) - Math.abs(middle(b) - middle(from)),
    )[0];
  const place = along.indexOf(from),
    row = lines.indexOf(line);
  const next = {
    ArrowRight: along[place + 1],
    ArrowLeft: along[place - 1],
    Home: along[0],
    End: along.at(-1),
    ArrowDown: nearest(lines[row + 1]),
    ArrowUp: row > 0 ? nearest(lines[row - 1]) : undefined,
  }[event.key];
  if (next === undefined && !event.key.startsWith("Arrow")) return;
  event.preventDefault();
  (next as HTMLElement | undefined)?.focus();
}
