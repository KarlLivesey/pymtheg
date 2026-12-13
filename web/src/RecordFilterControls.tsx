// SPDX-License-Identifier: MIT
import { useState, useSyncExternalStore } from "react";
import { planKinds } from "../../src/architecture/schema";
import { status } from "./ArchitectureViewData";
import type { RecordFilters } from "./useRecordsPage";

// Match the single-column record layout. Render just one owner list, even
// when a large catalogue has hundreds of teams.
const narrow = window.matchMedia("(max-width: 700px)");
function subscribe(notify: () => void) {
  narrow.addEventListener("change", notify);
  return () => narrow.removeEventListener("change", notify);
}

export function useCompactRecords() {
  return useSyncExternalStore(subscribe, () => narrow.matches);
}

export function RecordFilterControls({
  filters: { owner, kind, state, conflicts },
  ownerPicker,
  statuses,
  kindCounts,
  setKind,
  setStateFilter,
}: {
  filters: RecordFilters;
  /** On larger screens the sidebar already offers every owner. */
  ownerPicker: React.ReactNode;
  statuses: string[];
  kindCounts: Record<string, number>;
  setKind: (kind: string) => void;
  setStateFilter: (state: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const active = [
    owner,
    status(kind),
    status(state),
    conflicts && "Conflicts",
  ].filter(Boolean);
  const choices = (
    <>
      <select
        aria-label="Record type"
        value={kind}
        onChange={(e) => setKind(e.target.value)}
      >
        <option value="">All design records</option>
        <option value="function">Functions</option>
        <option value="type">Types</option>
        <option value="document">Documents</option>
        <option value="heading">Document sections</option>
        {/* Imported catalogue kinds, offered only when the design has some. */}
        {["route", "command", "review", "profile", "release"]
          .filter((kind) => kindCounts[kind])
          .map((kind) => (
            <option key={kind} value={kind}>
              {kind}
            </option>
          ))}
        {planKinds
          .filter((k) => k !== "function" && k !== "type")
          .map((k) => (
            <option key={k} value={k}>
              {k}
            </option>
          ))}
      </select>
      <select
        aria-label="Record status"
        value={state}
        onChange={(e) => setStateFilter(e.target.value)}
      >
        <option value="">All statuses</option>
        {state && !statuses.includes(state) && (
          <option value={state}>{status(state)}</option>
        )}
        {[...statuses].sort().map((value) => (
          <option key={value} value={value}>
            {status(value)}
          </option>
        ))}
      </select>
    </>
  );
  if (!ownerPicker) return choices;
  return (
    <>
      <button
        className="button secondary record-filter-toggle"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        Filters{active.length > 0 && ` (${active.length})`}
      </button>
      {open ? (
        <div className="record-filter-options">
          {ownerPicker}
          {choices}
        </div>
      ) : (
        active.length > 0 && (
          <span className="record-filter-summary">{active.join(" · ")}</span>
        )
      )}
    </>
  );
}
