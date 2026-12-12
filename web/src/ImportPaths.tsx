// SPDX-License-Identifier: MIT
import { useMemo, useRef, useState } from "react";
import { useAnalysisPage } from "./AnalysisList";

const pageSize = 25;

export function ImportPaths({
  title,
  paths,
}: {
  title: string;
  paths: readonly string[];
}) {
  const group = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle
      ? paths.filter((path) => path.toLowerCase().includes(needle))
      : paths;
  }, [paths, query]);
  const { pager, page } = useAnalysisPage({
    label: `${title} document pages`,
    rows: matches,
    pageSize,
    onMove: () => group.current?.scrollIntoView({ block: "start" }),
  });
  return (
    <details
      ref={group}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        {title} ({paths.length})
      </summary>
      {open && (
        <>
          {paths.length > pageSize && (
            <input
              type="search"
              className="search"
              aria-label={`Search paths in ${title}`}
              placeholder="Search document paths…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          )}
          {pager}
          {page.length ? (
            <ul>
              {page.map((path) => (
                <li key={path}>{path}</li>
              ))}
            </ul>
          ) : (
            <p role="status">No matching paths.</p>
          )}
        </>
      )}
    </details>
  );
}
