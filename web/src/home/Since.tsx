// SPDX-License-Identifier: MIT
// What an agent, the project's files or oneself changed since one was last
// here; on a first visit, the last changes there were.
import { Fragment } from "react";
import type { StudioOverview } from "../../../src/studio/overview-protocol";
import { shownRecordId } from "../display";
import {
  changesSince,
  moment,
  named,
  shortMoment,
  type Change,
  type Clause,
} from "./since-sentence";
import "./since.css";

/** As many lines as are read at a glance; the rest is in History. */
const shown = 6;

export function Since({
  history,
  onOpen,
  onHistory,
}: {
  history: NonNullable<StudioOverview["history"]>;
  onOpen: (record: string) => void;
  onHistory: () => void;
}) {
  const { items, since, total } = history;
  const changes = changesSince(items, since);
  // Beyond what is shown, or beyond what was read and is still new.
  const earlier =
    changes.length > shown ||
    (total > items.length &&
      (since === null || (items.at(-1)?.created ?? "") > since));
  return (
    <section className="since" aria-labelledby="since-title">
      <h2 id="since-title">
        {since === null ? "Last changes" : `Since ${moment(since)}`}
      </h2>
      {changes.length ? (
        <ul>
          {changes.slice(0, shown).map((change) => (
            <li key={change.id}>
              <time dateTime={change.created}>
                {shortMoment(change.created)}
              </time>
              <Said change={change} onOpen={onOpen} />
            </li>
          ))}
        </ul>
      ) : (
        <p>Nothing changed.</p>
      )}
      {earlier && (
        <button type="button" className="text-link" onClick={onHistory}>
          and earlier
        </button>
      )}
    </section>
  );
}

function Said({
  change: { who, what, labels },
  onOpen,
}: {
  change: Change;
  onOpen: (record: string) => void;
}) {
  // Which document or link it was is not kept beside a save: only what the
  // save called itself.
  if (!what.length || !who) {
    const more = labels.length - named;
    return (
      <span className="since-label" title={labels.join(", ")}>
        {who ? `${who} saved: ` : "Saved: "}
        {labels.slice(0, named).join(", ")}
        {more > 0 && ` and ${more.toLocaleString("en")} more`}
      </span>
    );
  }
  return (
    <span>
      {who}
      {what.map((clause, i) => (
        <Fragment key={clause.verb}>
          {i ? (i === what.length - 1 ? " and " : ", ") : " "}
          <Named clause={clause} onOpen={onOpen} />
        </Fragment>
      ))}
    </span>
  );
}

function Named({
  clause: { verb, records, more },
  onOpen,
}: {
  clause: Clause;
  onOpen: (record: string) => void;
}) {
  return (
    <>
      {verb}{" "}
      {records.map(({ id, title }, i) => (
        <Fragment key={id}>
          {i ? (more || i < records.length - 1 ? ", " : " and ") : ""}
          {title === null ? (
            <strong>{shownRecordId("plan:" + id)}</strong>
          ) : (
            <button
              type="button"
              className="text-link"
              onClick={() => onOpen("plan:" + id)}
            >
              {title || id}
            </button>
          )}
        </Fragment>
      ))}
      {more > 0 && ` and ${more.toLocaleString("en")} more`}
    </>
  );
}
