// SPDX-License-Identifier: MIT
// What stands beside the rows of a folder: what is chosen in it, or what one
// asked for. Where there is no room beside them, in their place.
import { useState, type ReactNode, type Ref } from "react";
import {
  recordsListed,
  type FolderEntry,
  type RecordsAt,
} from "../../../src/shared/code-folder";
import type { Level } from "../code-graph-draw";
import { GraphReadError } from "../GraphReadError";
import { RecordLink } from "../home/RecordLink";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { drifted, shownItemState } from "../ui/state";
import { StateMark } from "../ui/StateMark";
import { usePanelRead } from "../usePanelRead";
import { EntryTies } from "./EntryTies";
import { nameIn, sizeOf } from "./folder-words";

export function FolderSide({
  ref,
  name,
  back,
  onClose,
  children,
}: {
  ref: Ref<HTMLElement>;
  name: string;
  /** What one comes back to. */
  back: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <aside
      ref={ref}
      tabIndex={-1}
      aria-label={name}
      onKeyDown={(event) => {
        // A form in it, or a menu, closes first.
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        onClose();
      }}
    >
      <button type="button" className="text-link folder-back" onClick={onClose}>
        ← {back}
      </button>
      <IconButton className="folder-close" label="Close it" onClick={onClose}>
        ×
      </IconButton>
      {children}
    </aside>
  );
}

/** A folder or a file: what it says of itself, what it is built for, and what
 * goes with it. */
export function AboutEntry({
  dir,
  entry,
  round,
  codeChanges,
  onInto,
  onGo,
  onOpen,
}: {
  dir: string;
  entry: FolderEntry;
  round: string;
  codeChanges: number;
  onInto: () => void;
  onGo: (level: Level) => void;
  onOpen: (record: string) => void;
}) {
  const { type, path, note } = entry,
    isFolder = type === "dir";
  return (
    <>
      <p className="folder-what">
        {isFolder ? "Folder" : "File"}
        {dir && ` in ${dir.slice(dir.lastIndexOf("/") + 1)}`}, {sizeOf(entry)}
      </p>
      <h2 className="folder-called">{nameIn(dir, entry)}</h2>
      {note && <p>{note}</p>}
      <BuiltFor key={path} path={path} round={round} onOpen={onOpen} />
      <EntryTies
        type={type}
        path={path}
        onGo={onGo}
        codeChanges={codeChanges}
      />
      <Button className="folder-into" onClick={onInto}>
        Open the {isFolder ? "folder" : "file"}
      </Button>
    </>
  );
}

/** The records with code in it, or in one declaration of it (`id`), a row for
 * each. */
export function BuiltFor({
  path,
  id,
  isBrief = false,
  round,
  onOpen,
}: {
  path: string;
  id?: string;
  /** What each says is told elsewhere. */
  isBrief?: boolean;
  round: string;
  onOpen: (record: string) => void;
}) {
  const [asked, setAsked] = useState(0);
  const { last, error, retry } = usePanelRead<RecordsAt>(
    `code-graph/folder-records?path=${encodeURIComponent(path)}&offset=${asked}${id ? `&id=${encodeURIComponent(id)}` : ""}`,
    round,
    "",
    id ?? path,
  );
  if (error)
    return (
      <GraphReadError
        error={error}
        label="Read its records again"
        retry={retry}
      />
    );
  if (!last?.total) return null;
  // What stands there, while the next page is read as well.
  const { total, offset, items } = last,
    end = offset + items.length;
  return (
    <section aria-label="Built for">
      <h3>Built for</h3>
      <ul role="list" className="folder-records">
        {items.map(({ id, title, state, kind, drift, gist }) => {
          const shown = shownItemState(state, kind);
          return (
            <li key={id}>
              <StateMark state={drift ? drifted(shown) : shown}>
                <RecordLink
                  id={id}
                  className="folder-record"
                  onOpen={onOpen}
                  label={`${title}, ${(drift ? drifted(shown) : shown).word}`}
                >
                  {title}
                </RecordLink>
              </StateMark>
              {gist && !isBrief && <small title={gist}>{gist}</small>}
            </li>
          );
        })}
      </ul>
      {total > recordsListed && (
        <p className="muted">
          {(offset + 1).toLocaleString("en")} to {end.toLocaleString("en")} of{" "}
          {total.toLocaleString("en")}{" "}
          {offset > 0 && (
            <button
              type="button"
              className="text-link"
              onClick={() => setAsked(offset - recordsListed)}
            >
              Before
            </button>
          )}{" "}
          {end < total && (
            <button
              type="button"
              className="text-link"
              onClick={() => setAsked(offset + recordsListed)}
            >
              Next
            </button>
          )}
        </p>
      )}
    </section>
  );
}

/** The records whose code and plan have come apart, but for those `told`. */
export function Differing({
  entries,
  told,
  onOpen,
}: {
  entries: readonly FolderEntry[];
  told: ReadonlySet<string>;
  onOpen: (record: string) => void;
}) {
  const all = new Map(
    entries
      .flatMap(({ records }) => records.slates ?? records.differing ?? [])
      .filter(({ id, drift }) => drift && !told.has(id))
      .map((slate) => [slate.id, slate]),
  );
  // Where there are too many to be named, how many there are stands above.
  if (!all.size) return null;
  return (
    <ul role="list" className="folder-differs">
      {[...all.values()].map(({ id, title, state, kind }) => (
        <li key={id}>
          <StateMark state={drifted(shownItemState(state, kind))}>
            <RecordLink id={id} className="text-link" onOpen={onOpen}>
              {title}
            </RecordLink>
          </StateMark>
        </li>
      ))}
    </ul>
  );
}
