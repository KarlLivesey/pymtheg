// SPDX-License-Identifier: MIT
// What is in a folder of the code, a row for each. The middle of a row says what
// is in it: the records of the plan as slates, else what its comment says, else
// the names that others use.
import { type KeyboardEvent, type ReactNode, type RefObject } from "react";
import type {
  FolderEntry,
  FolderPage,
  FolderRecords,
} from "../../../src/shared/code-folder";
import type { PlanSlate } from "../../../src/shared/plan-list";
import { few } from "../../../src/shared/project-sentence";
import { LookLine, SlateLine } from "../plan/Roof";
import {
  countLooks,
  eachInOneLine,
  lookOf,
  severalOf,
  type IsYours,
} from "../plan/slates";
import type { useRowKeys } from "../ui/useRowKeys";
import { useFoldedCode, usePhone } from "../useCompactArchitecture";
import { nameIn, sizeOf, usedInWords } from "./folder-words";

export function FolderRows({
  page: { dir, noCode, total },
  entries,
  selected,
  goes,
  isYours,
  list,
  keys,
  planned,
  onChoose,
  onInto,
  onOpen,
  onMore,
}: {
  page: FolderPage;
  entries: readonly FolderEntry[];
  selected: string | null;
  /** How one goes with the chosen one. */
  goes: (id: string) => string | undefined;
  isYours: IsYours;
  list: RefObject<HTMLDivElement | null>;
  keys: Pick<ReturnType<typeof useRowKeys>, "onKeyDown" | "onFocus">;
  /** What is planned in this place and has no code yet. */
  planned: ReactNode;
  onChoose: (id: string | null) => void;
  onInto: (entry: FolderEntry) => void;
  /** Opens a record of the plan. */
  onOpen: (record: string) => void;
  onMore: () => void;
}) {
  const isNarrow = useFoldedCode(),
    isPhone = usePhone();
  // One measure for all rows: twice as long is twice as much.
  const most = Math.max(
    1,
    noCode?.total ?? 0,
    ...entries.map(({ records }) => records.total),
  );
  const each = eachInOneLine(most, isPhone),
    longest = Math.ceil(most / each);
  const slates = (records: FolderRecords, of: string) => (
    <Records
      records={records}
      of={of}
      each={each}
      longest={longest}
      isYours={isYours}
      onOpen={onOpen}
    />
  );
  /** Whether a row says this in its middle: then it needs the room. */
  const hasWords = (what: "note" | "names") =>
    entries.some((entry) => !entry.records.total && entry[what]?.length);
  return (
    <>
      <div
        ref={list}
        className="folder-rows"
        data-unused={
          !noCode?.total &&
          entries.every((entry) => !entry.usedByTotal && !goes(entry.id))
            ? ""
            : undefined
        }
        data-narrow={longest > (isPhone ? 10 : 24) || undefined}
        style={
          {
            "--longest": longest,
            "--words": hasWords("note")
              ? "34rem"
              : hasWords("names")
                ? "24rem"
                : "14rem",
          } as React.CSSProperties
        }
        onKeyDown={(event) => {
          if (!alongSlates(event)) return keys.onKeyDown(event);
          event.preventDefault();
          event.stopPropagation();
        }}
        onFocus={keys.onFocus}
      >
        <ul role="list" aria-label="In this folder">
          {entries.map((entry) => {
            const { id, records, note, names, namesTotal } = entry,
              name = nameIn(dir, entry),
              used = usedInWords(dir, entry),
              joined = goes(id),
              rest = (namesTotal ?? names.length) - names.length;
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
                    isNarrow
                      ? onInto(entry)
                      : onChoose(id === selected ? null : id)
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
                <div className="folder-in roof-lines">
                  {records.total ? (
                    slates(records, name)
                  ) : entry.isPartly ? (
                    <p className="folder-look">could not be read whole</p>
                  ) : note ? (
                    <p title={note}>{note}</p>
                  ) : (
                    names.length > 0 && (
                      <p>
                        <code>{names.join(", ")}</code>
                        {rest > 0 && ` and ${rest.toLocaleString("en")} more`}
                      </p>
                    )
                  )}
                </div>
                <small
                  className="folder-used"
                  data-goes={joined ? "" : undefined}
                  title={joined ? undefined : used || undefined}
                >
                  {joined ?? used}
                </small>
              </li>
            );
          })}
          {!!noCode?.total && (
            <li className="folder-no-code">
              {/* It opens nothing itself: the way into its slates. */}
              <span data-row="">No code yet</span>
              <small className="folder-size">
                {noCode.total.toLocaleString("en")}
              </small>
              <div className="folder-in roof-lines">
                {slates(waitingFirst(noCode, isYours), "No code yet")}
              </div>
              <small className="folder-used">
                {waitInWords(noCode, isYours)}
              </small>
            </li>
          )}
        </ul>
        {planned}
      </div>
      {(total > entries.length || each > 1) && (
        <p className="folder-more">
          {total > entries.length && (
            <>
              <button type="button" className="text-link" onClick={onMore}>
                Show {Math.min(80, total - entries.length)} more
              </button>{" "}
              of {(total - entries.length).toLocaleString("en")}
            </>
          )}
          {each > 1 && ` Each slate is ${each.toLocaleString("en")} records.`}
        </p>
      )}
    </>
  );
}

/** Along the slates of a row, and back to its name. */
function alongSlates(event: KeyboardEvent<HTMLElement>): boolean {
  if (event.altKey || event.ctrlKey || event.metaKey) return false;
  const { key } = event,
    target = event.target as HTMLElement,
    row = target.closest("li");
  if (!row) return false;
  const all = [...row.querySelectorAll<HTMLElement>("a.roof-slate")],
    name = row.querySelector<HTMLElement>("[data-row]"),
    at = all.indexOf(target);
  if (at < 0) {
    if (key !== "ArrowRight" || target !== name || !all[0]) return false;
    all[0].focus();
  } else if (key === "ArrowRight") all[at + 1]?.focus();
  else if (key === "ArrowLeft") (all[at - 1] ?? name)?.focus();
  else if (key === "Escape") name?.focus();
  else if (key === "ArrowUp" || key === "ArrowDown") {
    const next =
      key === "ArrowUp" ? row.previousElementSibling : row.nextElementSibling;
    (next?.querySelector<HTMLElement>("[data-row]") ?? name)?.focus();
  } else return false;
  return true;
}

/** Its records in one line, each a slate, or a slate for several. */
function Records({
  records: { total, slates, counts },
  of,
  each,
  longest,
  isYours,
  onOpen,
}: {
  records: FolderRecords;
  of: string;
  each: number;
  longest: number;
  isYours: IsYours;
  onOpen: (record: string) => void;
}) {
  return (
    <div
      role="group"
      aria-label={`${total.toLocaleString("en")} ${total === 1 ? "record" : "records"}`}
    >
      {slates && each === 1 ? (
        <SlateLine
          slates={slates}
          perLine={longest}
          isYours={isYours}
          onOpen={onOpen}
        />
      ) : (
        <LookLine
          looks={severalOf(countLooks(counts, isYours), each)}
          of={of}
        />
      )}
    </div>
  );
}

/** What waits for whoever looks comes before the rest. */
const waitingFirst = (records: FolderRecords, isYours: IsYours) => {
  const waits = (slate: PlanSlate) =>
    Number(lookOf(slate, isYours).look === "waits");
  return {
    ...records,
    ...(records.slates && {
      slates: records.slates.toSorted((a, b) => waits(b) - waits(a)),
    }),
  };
};
function waitInWords({ counts }: FolderRecords, isYours: IsYours): string {
  const { waits } = countLooks(counts, isYours);
  if (!waits) return "";
  const answers = new Set(
    counts.flatMap(
      ({ waitsForAnswers }) => waitsForAnswers?.filter(isYours) ?? [],
    ),
  ).size;
  return `${few(waits, "waits", "wait")} for ${few(answers, "answer", "answers")} from you`;
}
