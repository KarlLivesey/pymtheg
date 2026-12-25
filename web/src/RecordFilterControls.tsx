// SPDX-License-Identifier: MIT
import { planKinds } from "../../src/architecture/schema";
import { status } from "./ArchitectureViewData";
import type { RecordFilters } from "./useRecordsPage";
import { shownState } from "./ui/state";
import { Popover } from "./ui/Popover";

export function RecordFilterControls({
  filters: { owner, kind, state, conflicts },
  compact,
  ownerPicker,
  statuses,
  kindCounts,
  setKind,
  setStateFilter,
}: {
  filters: RecordFilters;
  /** No room for the choices in the row: they are behind a button. */
  compact: boolean;
  ownerPicker: React.ReactNode;
  statuses: string[];
  kindCounts: Record<string, number>;
  setKind: (kind: string) => void;
  setStateFilter: (state: string) => void;
}) {
  const active = [
    owner,
    status(kind),
    status(state),
    conflicts && "Conflicts",
  ].filter(Boolean);
  const counted = (name: string, kind: string) =>
    kindCounts[kind] ? `${name} (${kindCounts[kind]})` : name;
  const choices = (
    <>
      <select
        aria-label="Record type"
        value={kind}
        onChange={(e) => setKind(e.target.value)}
      >
        <option value="">All kinds</option>
        <option value="function">{counted("Functions", "function")}</option>
        <option value="type">{counted("Types", "type")}</option>
        <option value="document">Documents</option>
        <option value="heading">
          {counted("Document sections", "heading")}
        </option>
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
              {counted(k, k)}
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
          <option value={state}>{shownState(state).word}</option>
        )}
        {[...statuses].sort().map((value) => (
          <option key={value} value={value}>
            {shownState(value).word}
          </option>
        ))}
      </select>
    </>
  );
  if (!compact)
    return (
      <>
        {choices}
        <Popover name="Owner" label={owner ? `Owner: ${owner}` : "All owners"}>
          {ownerPicker}
        </Popover>
      </>
    );
  return (
    <Popover
      name="Filters"
      label={active.length ? `Filters (${active.length})` : "Filters"}
    >
      {choices}
      {ownerPicker}
    </Popover>
  );
}
