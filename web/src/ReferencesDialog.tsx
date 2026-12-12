// SPDX-License-Identifier: MIT
import { useMemo, useState } from "react";
import type { Report } from "../../src/reporting/report";
import type { Span } from "../../src/shared/identity";
import type { SymbolView } from "../../src/studio/protocol";
import { AnalysisList } from "./AnalysisList";
import { relativePath } from "./app-helpers";

function referenceLocations(
  report: Report | null,
  references: Span[],
  root: string | undefined,
) {
  const files = new Set(references.map((span) => span.file));
  const lineIndex = new Map<string, number[]>();
  for (const { file, text } of report?.snapshot.files ?? []) {
    if (!files.has(file) || !text) continue;
    const starts = [0];
    for (let i = 0; i < text.length; i++)
      if (text[i] === "\n") starts.push(i + 1);
    lineIndex.set(file, starts);
  }
  return (span: Span) => {
    const file = relativePath(root, span.file);
    const starts = lineIndex.get(span.file);
    if (!starts) return `${file} · offset ${span.start} (source omitted)`;
    let lo = 0,
      hi = starts.length;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (starts[mid]! <= span.start) lo = mid;
      else hi = mid;
    }
    return `${file}:${lo + 1}:${span.start - starts[lo]! + 1}`;
  };
}

export function ReferencesDialog({
  symbol,
  report,
  root,
  onJump,
  onClose,
}: {
  symbol: SymbolView;
  report: Report | null;
  root: string | undefined;
  onJump: (span: Span) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const references = symbol.references;
  const location = useMemo(
    () => referenceLocations(report, references ?? [], root),
    [report, references, root],
  );
  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!references) return [];
    return needle
      ? references.filter((span) =>
          location(span).toLowerCase().includes(needle),
        )
      : references;
  }, [references, query, location]);
  return (
    <div className="modal-backdrop">
      <section
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="references-title"
      >
        <h2 id="references-title">References to {symbol.name}</h2>
        <p>{symbol.signature}</p>
        {references && references.length > 1 && (
          <input
            type="search"
            className="search"
            aria-label="Search references by file or line"
            placeholder="Search by file or line…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        )}
        {!references?.length ? (
          <p>No resolved references in this snapshot.</p>
        ) : !matches.length ? (
          <p role="status">No matching references.</p>
        ) : (
          <AnalysisList label="Reference pages" rows={matches}>
            {(span, i) => (
              <button
                key={i}
                className="reference-row"
                onClick={() => {
                  onJump(span);
                  onClose();
                }}
              >
                <span>{location(span)}</span> <span>Go to source ↗</span>
              </button>
            )}
          </AnalysisList>
        )}
        <button className="button secondary" onClick={onClose}>
          Close references
        </button>
      </section>
    </div>
  );
}
