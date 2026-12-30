// SPDX-License-Identifier: MIT
// The changes of the plan under their days: each record leads to its page, and
// what one save changed at once opens in its place.
import { useRef, useState } from "react";
import type {
  ManyChanges,
  OtherSaves,
  PlanChange,
  RecordChange,
} from "../../../src/shared/plan-changes";
import type { PlanChangesRead } from "../../../src/studio/server-plan-changes";
import type { ShownState } from "../../../src/architecture/plan-shown-state";
import { writeAddress } from "../address";
import { readUntilAnswered } from "../api";
import { follow } from "../Rail";
import { clock, dayName } from "../home/moment";
import { useRead } from "../home/useRead";
import { Button } from "../ui/Button";
import { StateMark } from "../ui/StateMark";
import { shownItemState, shownState } from "../ui/state";
import { object } from "../../../src/shared/guards";
import {
  changeSaid,
  savedByWords,
  tags,
  whyNotKnown,
  type Said,
} from "./change-words";
import { changesPath } from "./usePlanChanges";

interface Shared {
  names: Record<string, string>;
  since: string | undefined;
  /** The newest save that is told of. */
  upTo: number;
  you: string | null;
  round: number;
  /** The time of the page, for the address of a line. */
  time: string;
  /** The record whose changes stand beside them. */
  chosen: string;
  onChoose: (id: string) => void;
}
export function ChangeLines({
  items,
  ...shared
}: Shared & { items: readonly PlanChange[] }) {
  const days = new Map<string, PlanChange[]>();
  // As they were saved, unless a clock was wrong or a history came later.
  for (const one of items.toSorted((a, b) =>
    a.at < b.at ? 1 : a.at > b.at ? -1 : 0,
  )) {
    const name = dayName(new Date(one.at), new Date());
    days.set(name, [...(days.get(name) ?? []), one]);
  }
  return [...days].map(([name, changes]) => (
    <section key={name} className="history-day">
      <h3>{name.charAt(0).toUpperCase() + name.slice(1)}</h3>
      <Lines items={changes} {...shared} />
    </section>
  ));
}

function Lines({ items, ...shared }: Shared & { items: PlanChange[] }) {
  const ids = items.flatMap((one) => (one.is === "record" ? one.id : []));
  // How they stand now, as everywhere else.
  const states = useRead<Record<string, ShownState>>(
    ids.length
      ? `architecture/code-status?${new URLSearchParams(ids.map((id) => ["id", id])).toString()}`
      : null,
    shared.round,
  ).value;
  return (
    <ul>
      {items.map((one) => (
        <li key={one.is === "record" ? one.id : `${one.is} ${one.save}`}>
          {one.is === "record" ? (
            <RecordLine
              {...shared}
              change={one}
              state={states?.[one.id]?.state}
            />
          ) : one.is === "many" ? (
            <ManyLine {...shared} change={one} />
          ) : (
            <OtherLine change={one} />
          )}
        </li>
      ))}
    </ul>
  );
}

const When = ({ change: { at, by } }: { change: PlanChange }) => (
  <small className="history-when">
    {by && `${savedByWords(by)}, `}
    <time dateTime={at}>{clock(new Date(at))}</time>
  </small>
);

function RecordLine({
  change,
  state,
  names,
  since,
  you,
  time,
  chosen,
  onChoose,
}: Shared & { change: RecordChange; state: string | undefined }) {
  const { id, title, now } = change,
    said = changeSaid(change, names, you),
    // Of all there ever was, each record is new.
    tag =
      since === undefined && change.change === "new"
        ? undefined
        : tags[change.change],
    isGone = change.change === "gone" || change.change === "passed",
    kind = object(now) && typeof now.kind === "string" ? now.kind : undefined;
  const line = (
    <>
      {/* Until it is known how it stands, the room for it. */}
      <span className="history-mark">
        {isGone ? (
          <StateMark state={shownState("dropped")}>{""}</StateMark>
        ) : (
          state && (
            <StateMark state={shownItemState(state, kind)}>
              <span className="sr-only">
                {shownItemState(state, kind).word}
              </span>
            </StateMark>
          )
        )}
      </span>
      <span className="history-name">
        {isGone ? <s>{title}</s> : <strong>{title}</strong>}
        {tag && (
          <span className={`history-tag is-${change.change}`}>{tag}</span>
        )}
      </span>
      <When change={change} />
      <Says {...said} />
    </>
  );
  const isChosen = chosen === id;
  return (
    <a
      className={`history-line ${isGone ? "is-gone" : ""}`}
      href={writeAddress({
        ...{ view: "plan", show: "history", time },
        changed: id,
      })}
      aria-current={isChosen || undefined}
      onClick={(event) => follow(event, () => onChoose(id))}
    >
      {line}
    </a>
  );
}

/** What it is now stands out: one looks for that. */
export function Says({ says, now, more }: Said) {
  if (!says && !more) return null;
  const at = now === undefined ? -1 : says.lastIndexOf(`“${now}”`),
    end = at + (now?.length ?? 0) + 2;
  return (
    <span className="history-says">
      {at < 0 ? (
        says
      ) : (
        <>
          {says.slice(0, at)}
          <b>{says.slice(at, end)}</b>
          {says.slice(end)}
        </>
      )}{" "}
      {more}
    </span>
  );
}

function ManyLine({ change, ...shared }: Shared & { change: ManyChanges }) {
  const { save, count, isMore, titles } = change;
  const [isOpen, setOpen] = useState(false);
  const left = count - titles.length;
  return (
    <>
      <button
        type="button"
        className="history-line"
        aria-expanded={isOpen}
        onClick={() => setOpen(!isOpen)}
      >
        <span className="history-mark" aria-hidden="true">
          {isOpen ? "▾" : "▸"}
        </span>
        <strong className="history-name">
          {isMore ? "More than " : ""}
          {count.toLocaleString("en")} records at once
        </strong>
        <When change={change} />
        {!isOpen && (
          <span className="history-says">
            {titles.join(", ")} and {left.toLocaleString("en")} more
          </span>
        )}
      </button>
      {isOpen && (
        <SaveLines
          key={`${shared.since} ${shared.upTo}`}
          {...shared}
          save={save}
        />
      )}
    </>
  );
}

/** The records of one save, a page at a time. */
function SaveLines({ save, ...shared }: Shared & { save: number }) {
  const { since, upTo } = shared;
  const first = useRead<PlanChangesRead>(changesPath({ since, upTo, save }), 0);
  const isUnderWay = useRef(false);
  const [older, setOlder] = useState<PlanChangesRead[]>([]),
    [error, setError] = useState("");
  const pages = first.value ? [first.value, ...older] : [];
  const last = pages.at(-1),
    next = last?.next;
  if (!first.value)
    return (
      <p className="history-inside" role={first.error ? "alert" : "status"}>
        {first.error ? `Not read: ${first.error}` : "Reading…"}
      </p>
    );
  return (
    <div className="history-inside">
      <Lines
        {...shared}
        names={
          Object.assign({}, ...pages.map(({ names }) => names)) as Record<
            string,
            string
          >
        }
        items={pages.flatMap(({ items }) => items)}
      />
      {last?.notKept && !last.items.length && (
        <p className="history-quiet">What changed in it {whyNotKnown}</p>
      )}
      {next !== undefined && (
        <Button
          onClick={() => {
            // Pressed twice, it comes once.
            if (isUnderWay.current) return;
            isUnderWay.current = true;
            setError("");
            readUntilAnswered(
              changesPath({ since, upTo, save, after: next }),
              new AbortController().signal,
            )
              .then((page) =>
                setOlder((old) => [...old, page as PlanChangesRead]),
              )
              .catch((reason: unknown) => setError(String(reason)))
              .finally(() => (isUnderWay.current = false));
          }}
        >
          Show more
        </Button>
      )}
      {error && <p role="alert">Not read: {error}</p>}
    </div>
  );
}

function OtherLine({ change }: { change: OtherSaves }) {
  const { count, labels } = change;
  return (
    <p className="history-line is-other">
      <span className="history-mark" />
      <span className="history-name">
        Saved: {labels.join(", ")}
        {count > labels.length && ` and ${count - labels.length} more`}
      </span>
      <When change={change} />
    </p>
  );
}
