// SPDX-License-Identifier: MIT
// What is in a folder of the code, a row for each: beside its name what it is,
// or what others use of it, and who does; then what the plan has there.
import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import type { FolderEntry, FolderPage } from "../../../src/shared/code-folder";
import { Awaited } from "../ui/Awaited";
import type { useRowKeys } from "../ui/useRowKeys";
import { useFoldedCode } from "../useCompactArchitecture";
import { differing, nameIn, sizeOf, usedInWords } from "./folder-words";
import { counted } from "./tie-words";

export interface Inside {
  of: FolderEntry;
  entries: readonly FolderEntry[];
  /** How many there are besides. */
  more: number;
  /** They are not of the state that the rest of the page shows. */
  isDue: boolean;
  /** Why that could not be read. */
  error: string;
  retry: () => void;
}

export function FolderRows({
  page: { dir, total },
  entries,
  selected,
  goes,
  list,
  keys,
  planned,
  inside,
  onChoose,
  onInto,
  onDiffers,
  onMore,
}: {
  page: FolderPage;
  entries: readonly FolderEntry[];
  selected: string | null;
  /** How one goes with the chosen one. */
  goes: (id: string) => string | undefined;
  list: RefObject<HTMLDivElement | null>;
  keys: Pick<ReturnType<typeof useRowKeys>, "onKeyDown" | "onFocus">;
  /** What is planned in this place and has no code yet. */
  planned: ReactNode;
  /** What is in the largest, below them, where they are few. */
  inside: Inside | null;
  onChoose: (id: string | null) => void;
  onInto: (entry: FolderEntry) => void;
  /** To those records of an entry that differ from their code. */
  onDiffers: (id: string) => void;
  onMore: () => void;
}) {
  const isNarrow = useFoldedCode();
  // The last "Show more" goes with its press: on to the first that it brought.
  const before = useRef(0);
  useLayoutEffect(() => {
    if (!before.current || entries.length <= before.current) return;
    if (document.activeElement === document.body)
      list.current
        ?.querySelectorAll<HTMLElement>("[data-row]")
        [before.current]?.focus();
    before.current = 0;
  }, [entries, list]);
  const row = (dir: string) => (entry: FolderEntry) => {
    const { id, records } = entry,
      name = nameIn(dir, entry),
      used = usedInWords(dir, entry),
      joined = goes(id),
      differ = differing(records);
    return (
      <li key={id}>
        <button
          type="button"
          data-row={id}
          title={name}
          aria-current={id === selected || undefined}
          aria-description={[sizeOf(entry), joined ?? used]
            .filter(Boolean)
            .join(", ")}
          onClick={() =>
            isNarrow ? onInto(entry) : onChoose(id === selected ? null : id)
          }
          onDoubleClick={() => onInto(entry)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            onInto(entry);
          }}
        >
          {name}
        </button>
        <small className="folder-size">{sizeOf(entry)}</small>
        <What entry={entry} />
        <small
          className="folder-used"
          data-goes={joined ? "" : undefined}
          title={joined ? undefined : used || undefined}
        >
          {joined ?? used}
        </small>
        {records.total > 0 && (
          <small className="folder-built">
            {counted(records.total, "record")}
            {differ > 0 && (
              <button
                type="button"
                className="text-link"
                aria-label={`${differ.toLocaleString("en")} of ${name} ${differ === 1 ? "differs" : "differ"}`}
                onClick={() => onDiffers(id)}
              >
                {differ.toLocaleString("en")}{" "}
                {differ === 1 ? "differs" : "differ"}
              </button>
            )}
          </small>
        )}
      </li>
    );
  };
  return (
    <div>
      <div
        ref={list}
        className="folder-rows"
        onKeyDown={keys.onKeyDown}
        onFocus={keys.onFocus}
      >
        <ul role="list" className="folder-list" aria-label="In this folder">
          {entries.map(row(dir))}
        </ul>
        {total > entries.length && (
          <p className="folder-more">
            <button
              type="button"
              className="text-link"
              onClick={() => {
                before.current = entries.length;
                onMore();
              }}
            >
              Show {Math.min(80, total - entries.length)} more
            </button>{" "}
            of {(total - entries.length).toLocaleString("en")}
          </p>
        )}
        {inside && (
          <section aria-labelledby="folder-inside" aria-busy={inside.isDue}>
            <h3 id="folder-inside">In {nameIn(dir, inside.of)}</h3>
            {inside.isDue && (inside.error || !inside.entries.length) ? (
              <Awaited
                what={`what is in ${nameIn(dir, inside.of)}`}
                rows={Math.min(6, inside.of.files)}
                error={inside.error}
                onRetry={inside.retry}
              />
            ) : (
              <>
                <ul role="list" className="folder-list">
                  {inside.entries.map(row(inside.of.path))}
                </ul>
                {inside.more > 0 && (
                  <p className="folder-more">
                    <button
                      type="button"
                      className="text-link"
                      onClick={() => onInto(inside.of)}
                    >
                      All of {nameIn(dir, inside.of)}
                    </button>
                  </p>
                )}
              </>
            )}
          </section>
        )}
        {planned}
      </div>
    </div>
  );
}

/** What it says of itself, else the names in it that others use. */
function What({
  entry: { isPartly, note, names, namesTotal },
}: {
  entry: FolderEntry;
}) {
  if (isPartly)
    return <p className="folder-holds folder-look">could not be read whole</p>;
  if (note)
    return (
      <p className="folder-holds" title={note}>
        {note}
      </p>
    );
  if (!names.length) return null;
  const rest = (namesTotal ?? names.length) - names.length;
  return (
    <p className="folder-holds">
      <code>{names.join(", ")}</code>
      {rest > 0 && ` and ${rest.toLocaleString("en")} more`}
    </p>
  );
}
