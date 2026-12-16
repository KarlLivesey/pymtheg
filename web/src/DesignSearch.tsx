// SPDX-License-Identifier: MIT
import { useState, type KeyboardEvent } from "react";
import { RecordPicker, type MatchAction } from "./RecordPicker";
import { useChanged } from "./useChanged";

export function DesignSearch({
  follow,
  planningChanges,
}: {
  follow: (id: string) => void;
  planningChanges: number;
}) {
  const [query, setQuery] = useState("");
  const [action, setAction] = useState<MatchAction>(null);
  // A pending Enter must not open a different record after a plan edit.
  if (useChanged([planningChanges]) && action) setAction(null);
  function change(text: string) {
    setAction(null);
    setQuery(text);
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    const { key, target, currentTarget } = event;
    if (
      event.nativeEvent.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      !(target instanceof HTMLElement)
    )
      return;
    // Moving focus must not let the same held key open a match or clear the query.
    if (event.repeat && (key === "Enter" || key === "Escape")) {
      event.preventDefault();
      return;
    }
    if (target instanceof HTMLInputElement) {
      if (key === "Escape") change("");
      else if (key === "Enter" || key === "ArrowDown")
        setAction(key === "Enter" ? "open-single" : "first");
      else return;
      event.preventDefault();
      return;
    }

    const input = currentTarget.querySelector("input");
    const row = target.closest("li");
    let next: Element | null | undefined;
    if (key === "Escape") next = input;
    else if (key === "Home") next = currentTarget.querySelector("li button");
    else if (key === "End")
      next = currentTarget.querySelector("li:last-child button");
    else if (key === "ArrowUp")
      next = row
        ? (row.previousElementSibling?.querySelector("button") ?? input)
        : (currentTarget.querySelector("li:last-child button") ?? input);
    else if (key === "ArrowDown" && row)
      next =
        row.nextElementSibling?.querySelector("button") ??
        currentTarget.querySelector("ul + button:enabled");
    if (!(next instanceof HTMLElement)) return;
    event.preventDefault();
    next.focus();
  }

  return (
    <div
      className="design-search"
      onKeyDown={navigate}
      onBlur={(e) => {
        setAction(null);
        if (!e.currentTarget.contains(e.relatedTarget)) setQuery("");
      }}
    >
      <RecordPicker
        requireQuery
        planningChanges={planningChanges}
        action={action}
        label="Search the design graph"
        scope="planning"
        placeholder="Find a function, module or type…"
        value={query}
        onChange={change}
        onPick={(record) => {
          change("");
          follow(record.id);
        }}
      />
    </div>
  );
}
