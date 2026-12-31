// SPDX-License-Identifier: MIT
// What changed in the documents since somebody was here before, by what
// Pymtheg has: each opens to what is different in it. Nothing is said where
// none did: a file on the disk may be newer than what was taken in.
import { useLayoutEffect, useRef, useState } from "react";
import type { DocumentChange } from "../../../src/shared/plan-compared";
import type { DocumentsSinceVisit } from "../../../src/studio/server-plan-changes";
import { focusPage } from "../free-focus";
import { moment } from "../home/moment";
import { useRead } from "../home/useRead";
import { ChangedLines } from "../plan/ChangedLines";
import { listed } from "./documents-of";
import type { Titles } from "./useDocumentTitles";

/** So many stand there at once. */
const atOnce = 4;

export function ChangedSince({
  round,
  titles,
  onOpen,
}: {
  /** Another whenever the plan changed. */
  round: number;
  titles: Titles;
  onOpen: (path: string, from: HTMLButtonElement) => void;
}) {
  const [again, setAgain] = useState(0),
    [isAll, setAll] = useState(false),
    list = useRef<HTMLUListElement>(null);
  // The button goes with its press: on to the first that it brought.
  useLayoutEffect(() => {
    if (!isAll) return;
    const next = list.current?.children[atOnce];
    (next?.querySelector("summary") ?? list.current)?.focus();
  }, [isAll]);
  const { last, error } = useRead<DocumentsSinceVisit>(
    "plan-changes/documents",
    `${round} ${again}`,
  );
  // What was read before stays.
  const failure = error && (
      <p role="alert">
        What changed in them since you were here could not be read
        {last && " again"}. {error}{" "}
        <button
          type="button"
          className="text-link"
          onClick={(event) => {
            focusPage(event.currentTarget);
            setAgain(again + 1);
          }}
        >
          Try again
        </button>
      </p>
    ),
    alone = failure ? <div className="changed-since">{failure}</div> : null;
  const { visit, documents } = last ?? {};
  if (!visit || !documents) return alone;
  const { count, first, removed } = documents,
    all = count + removed.count;
  if (!all) return alone;
  const lines = [
    ...first.map((change) => (
      <Changed
        key={change.path}
        change={change}
        title={listed(change.path, titles).title}
        onOpen={onOpen}
      />
    )),
    ...removed.first.map((path) => (
      <li key={path}>
        {path} <small>taken out</small>
      </li>
    )),
  ];
  const rest = all - lines.length;
  return (
    <section className="changed-since" aria-labelledby="changed-since">
      <h2 id="changed-since">
        Changed since you were here <small>{moment(visit)}</small>
      </h2>
      {failure}
      <ul role="list" ref={list} tabIndex={-1}>
        {isAll ? lines : lines.slice(0, atOnce)}
      </ul>
      {!isAll && lines.length > atOnce && (
        <button
          type="button"
          className="text-link"
          onClick={() => setAll(true)}
        >
          Show {lines.length.toLocaleString("en")}
          {rest > 0 && ` of ${all.toLocaleString("en")}`}
        </button>
      )}
      {isAll && rest > 0 && (
        <p>and {rest.toLocaleString("en")} more, which are not named here.</p>
      )}
    </section>
  );
}

/** Its lines are worked out once they are looked at. */
function Changed({
  change: { path, isNew, before, after, truncated },
  title,
  onOpen,
}: {
  change: DocumentChange;
  title: string;
  onOpen: (path: string, from: HTMLButtonElement) => void;
}) {
  const [isOpen, setOpen] = useState(false);
  return (
    <li>
      <details onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary title={path}>
          {title} {isNew && <small>new</small>}
        </summary>
        {isOpen && (
          <>
            {!isNew && <ChangedLines was={before} now={after} />}
            {!isNew && truncated && <small>Only the beginning is shown.</small>}
            <button
              type="button"
              className="text-link"
              onClick={(event) => onOpen(path, event.currentTarget)}
            >
              Read it
            </button>
          </>
        )}
      </details>
    </li>
  );
}
