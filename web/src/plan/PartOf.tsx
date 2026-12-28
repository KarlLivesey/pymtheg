// SPDX-License-Identifier: MIT
// What a record is part of, changed where it stands: a search, and a press on
// what is found keeps it.
import { useRef } from "react";
import { useSavingWaits } from "../SaveButton";
import { RecordPicker } from "../RecordPicker";
import { IconButton } from "../ui/IconButton";
import { pencil } from "./InPlace";
import { toAdd } from "./to-add";

export function PartOf({
  id,
  parent,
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
      <RecordPicker
        autoFocus
        label="What it is part of"
        scope="planning"
        revision={revision}
        exclude={[id]}
        placeholder="Search by name or ID"
        onPick={(record) => keep(record.id)}
      />
      {waits && <small>{waits}</small>}
      <p>
        {parent && (
          <button
            type="button"
            className="text-link"
            aria-disabled={!!waits || undefined}
            onClick={() => keep("")}
          >
            Part of nothing
          </button>
        )}{" "}
        <button type="button" className="text-link" onClick={close}>
          Leave it as it is
        </button>
      </p>
    </div>
  );
}
