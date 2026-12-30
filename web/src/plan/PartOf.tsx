// SPDX-License-Identifier: MIT
// What a record is part of, changed where it stands: a search, and a press on
// what is found keeps it.
import { useRef } from "react";
import { useSavingWaits } from "../SaveButton";
import { RecordField, type Likely } from "../search/RecordField";
import { IconButton } from "../ui/IconButton";
import { pencil } from "./InPlace";
import { toAdd } from "./to-add";

export function PartOf({
  id,
  parent,
  parts,
  likely,
  revision,
  notNow,
  was,
  onOpen,
  onKeep,
  children,
}: {
  /** The record's own: it is no part of itself. */
  id: string;
  /** None while it is part of nothing. */
  parent: string;
  /** Its own parts: it is part of none of them. */
  parts: readonly string[];
  /** What it may well be part of. */
  likely: Likely;
  revision: string;
  /** Why nothing can be kept here now. */
  notNow: string | undefined;
  /** What it was when one began to look for another; null while one does not. */
  was: string | null;
  onOpen: (isOpen: boolean) => void;
  onKeep: (parent: string, was: string) => void;
  /** How the parent reads. */
  children: React.ReactNode;
}) {
  const waits = useSavingWaits() ?? notNow;
  const root = useRef<HTMLDivElement>(null);
  const close = () => {
    onOpen(false);
    // Where it stood, or where it was asked for.
    const record = root.current?.closest(".architecture-detail");
    requestAnimationFrame(() => {
      const change = record?.querySelector<HTMLElement>(
        "[data-field=parent] .icon-button",
      );
      if (change) change.focus();
      else toAdd(record);
    });
  };
  const keep = (next: string) => {
    if (waits) return;
    // Against what one saw: another one since then is not written over.
    if (next !== parent && was !== null) onKeep(next, was);
    close();
  };
  if (was === null)
    return (
      <div className="in-place" data-blocked={waits ? "" : undefined}>
        <div>{children}</div>
        <IconButton
          label="Change what it is part of"
          title={waits ?? "Change what it is part of"}
          aria-disabled={!!waits || undefined}
          onClick={() => {
            if (!waits) onOpen(true);
          }}
        >
          {pencil}
        </IconButton>
      </div>
    );
  return (
    <div
      ref={root}
      className="part-of-open"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <RecordField
        label="What it is part of"
        likely={likely}
        without={[id, ...parts]}
        round={revision}
        onPick={keep}
        onLeave={close}
      />
      {waits && <small>{waits}</small>}
      {parent && (
        <button
          type="button"
          className="text-link"
          aria-disabled={!!waits || undefined}
          onClick={() => keep("")}
        >
          Part of nothing
        </button>
      )}
    </div>
  );
}
