// SPDX-License-Identifier: MIT
import { memo, useDeferredValue } from "react";
import type { FolderRecords } from "../../../src/shared/code-folder";
import { few } from "../../../src/shared/project-sentence";
import { alongSlates, RecordSlates } from "../plan/RecordSlates";
import { eachInOneLine, type IsYours } from "../plan/slates";
import { isOpeningRead, openingOf, wordsIn } from "../markdown-words";
import { usePhone } from "../useCompactArchitecture";
import { saysMore, type ListedDocument } from "./documents-of";
import "../plan/roof.css";
import "./document-rows.css";

export interface DocumentRow extends ListedDocument {
  /** Where its text has the words that were looked for: cut out as it is
   * written, or the line of prose. */
  found?: { snippet: string; line?: string | undefined };
}
/** The records that rest on each document. */
export type InPlan = Readonly<Record<string, FolderRecords>>;
/** For how many of them it changed since; those of none are left out. */
export type ChangedUnder = Readonly<Record<string, number>>;

/** So many are in view at first: what these say is read at once. */
const inView = 25;

/** Documents by their titles, each with what it says first and the records of
 * the plan that rest on it: under the names of their folders, or, as found, each
 * with its whole path. */
export function DocumentRows({
  rows,
  beginnings,
  query,
  inPlan,
  changedUnder,
  isFound,
  counts,
  selected,
  local,
  isYours,
  onOpen,
  onOpenRecord,
}: {
  rows: readonly DocumentRow[];
  /** How each begins, by its path. */
  beginnings: Readonly<Record<string, string>>;
  /** What was looked for. */
  query: string;
  /** Empty while it is not known. */
  inPlan: InPlan;
  /** Empty while it is not known. */
  changedUnder: ChangedUnder;
  isFound: boolean;
  /** How many each folder has, also of those that are not shown yet. */
  counts: ReadonlyMap<string, number>;
  selected: string | undefined;
  /** Documents of private sources: kept on this machine, never committed. */
  local: ReadonlySet<string>;
  isYours: IsYours;
  onOpen: (path: string, row: HTMLButtonElement) => void;
  onOpenRecord: (record: string) => void;
}) {
  const beginningOf = (path: string) =>
    Object.hasOwn(beginnings, path) ? beginnings[path]! : "";
  const isPhone = usePhone(),
    // The others are read in steps between which the page answers, and stand
    // here once they are: with their last height, so that nothing moves.
    ready = useDeferredValue(rows, []),
    end = rows.findIndex(
      ({ path }, i) =>
        i >= inView &&
        ready[i]?.path !== path &&
        !isOpeningRead(beginningOf(path)),
    ),
    shown = end < 0 ? rows : rows.slice(0, end),
    planOf = (path: string) =>
      Object.hasOwn(inPlan, path) ? inPlan[path] : undefined;
  // One measure for all rows: twice as long is twice as much.
  const most = Math.max(1, ...rows.map(({ path }) => planOf(path)?.total ?? 0)),
    each = eachInOneLine(most, isPhone),
    longest = Math.ceil(most / each);
  return shown.map(({ path, title, folder, file, found }, i) => {
    const plan = planOf(path),
      changed = Object.hasOwn(changedUnder, path) ? changedUnder[path]! : 0;
    return (
      <li
        key={path}
        style={{ "--longest": longest } as React.CSSProperties}
        onKeyDown={(event) => {
          if (!alongSlates(event)) return;
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        {!isFound && folder !== rows[i - 1]?.folder && (
          <h2 className="document-folder">
            {folder || "The project’s folder"}{" "}
            <small>{counts.get(folder)}</small>
          </h2>
        )}
        <div className="document-line">
          <button
            className="architecture-row document-row"
            data-row={path}
            aria-current={selected === path ? "true" : undefined}
            title={path}
            onClick={(event) => onOpen(path, event.currentTarget)}
          >
            <strong>{title}</strong>
            {/* Heard whole, wherever it stands. */}
            {path !== title && <span className="sr-only">{path}</span>}
            {(isFound ? path !== title : saysMore(file, title)) && (
              <code aria-hidden="true">{isFound ? path : file}</code>
            )}
            {local.has(path) && (
              <span
                className="badge local-marker"
                title="From a private source: kept on this machine, never committed or exported"
              >
                local
              </span>
            )}
            {found && found.line !== title ? (
              <Found {...found} query={query} />
            ) : (
              <Opening beginning={beginningOf(path)} />
            )}
          </button>
          {plan && (
            <div className="document-in-plan">
              <div className="roof-lines">
                <RecordSlates
                  records={plan}
                  of={title}
                  where="in the plan"
                  each={each}
                  longest={longest}
                  isYours={isYours}
                  onOpen={onOpenRecord}
                />
              </div>
              {changed > 0 && (
                <small title="A section that a record is connected with has changed since. Attention, in the plan, says which.">
                  {few(
                    changed,
                    "rests on an older text",
                    "rest on an older text",
                  )}
                </small>
              )}
            </div>
          )}
        </div>
      </li>
    );
  });
}

/** What a document says first. */
const Opening = memo(function Opening({ beginning }: { beginning: string }) {
  const says = openingOf(beginning);
  return says ? <span className="document-says">{says}</span> : null;
});
/** The words that were looked for, in their line where that has them to read,
 * and not in the address of a link. */
const Found = memo(function Found({
  snippet,
  line,
  query,
}: NonNullable<DocumentRow["found"]> & { query: string }) {
  const says = line === undefined ? "" : wordsIn(line),
    has = says.toLowerCase().includes(query.trim().toLowerCase());
  return <span className="document-says">{has && says ? says : snippet}</span>;
});
