// SPDX-License-Identifier: MIT
import { isComposing } from "./search-keys";
import { useMemo, useState } from "react";
import { useChanged } from "./useChanged";
import { IconButton } from "./ui/IconButton";

const pageSize = 12;

/** Find an owner locally. Only choosing one changes the record query. */
export function RecordOwners({
  owners,
  owner,
  query,
  setQuery,
  choose,
}: {
  owners: [string, number][];
  owner: string;
  query: string;
  setQuery: (query: string) => void;
  choose: (name: string) => void;
}) {
  const [offset, setOffset] = useState(0);
  if (useChanged([query, owners])) setOffset(0);
  const matches = useMemo(() => {
    const term = query.trim().toLowerCase();
    return term
      ? owners.filter(([name]) => name.toLowerCase().includes(term))
      : owners;
  }, [query, owners]);
  const shown = matches.slice(offset, offset + pageSize);
  const end = offset + shown.length;
  const range =
    matches.length > pageSize
      ? `${offset + 1}–${end} of ${matches.length}`
      : matches.length === 0
        ? "No matching owners"
        : matches.length === 1
          ? "1 match · Enter to select"
          : `${matches.length} matches`;
  // Keep the active filter visible even on another page or during a read.
  const pinned = owner && !shown.some(([name]) => name === owner);
  const finder = (owners.length > pageSize || query) && (
    <div className="owner-finder">
      <input
        type="search"
        className="text-input"
        aria-label="Find an owner"
        placeholder="Find owner…"
        value={query}
        onChange={(event) => setQuery(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (
            event.key === "Enter" &&
            !isComposing(event) &&
            matches.length === 1
          )
            choose(matches[0]![0]);
        }}
      />
      <div className="owner-range">
        {matches.length > pageSize && (
          <IconButton
            label="Previous owners"
            disabled={!offset}
            onClick={() => setOffset(offset - pageSize)}
          >
            ‹
          </IconButton>
        )}
        <span role="status">{range}</span>
        {matches.length > pageSize && (
          <IconButton
            label="Next owners"
            disabled={end === matches.length}
            onClick={() => setOffset(end)}
          >
            ›
          </IconButton>
        )}
      </div>
    </div>
  );
  return (
    <div className="owner-picker">
      {finder}
      <select
        aria-label="Record owner"
        value={owner}
        onChange={(event) => choose(event.currentTarget.value)}
      >
        <option value="">All owners</option>
        {pinned && <option value={owner}>{owner}</option>}
        {shown.map(([name, count]) => (
          <option key={name} value={name}>
            {name} ({count})
          </option>
        ))}
      </select>
    </div>
  );
}
