// SPDX-License-Identifier: MIT
// The records that belong to a row of a list, as slates in one line.
import type { KeyboardEvent } from "react";
import type { FolderRecords } from "../../../src/shared/code-folder";
import { LookLine, SlateLine } from "./Roof";
import { countLooks, severalOf, type IsYours } from "./slates";

/** Its records in one line, each a slate, or a slate for several. */
export function RecordSlates({
  records: { total, slates, counts },
  of,
  where,
  each,
  longest,
  isYours,
  onOpen,
}: {
  records: FolderRecords;
  of: string;
  /** Said after how many they are, where their row does not tell it. */
  where?: string;
  each: number;
  longest: number;
  isYours: IsYours;
  onOpen: (record: string) => void;
}) {
  return (
    <div
      role="group"
      aria-label={`${total.toLocaleString("en")} ${total === 1 ? "record" : "records"}${where ? ` ${where}` : ""}`}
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

/** Along the slates of a row, and back to its name. */
export function alongSlates(event: KeyboardEvent<HTMLElement>): boolean {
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
