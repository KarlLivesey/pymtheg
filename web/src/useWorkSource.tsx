// SPDX-License-Identifier: MIT
import { useMemo } from "react";
import type { Span } from "../../src/shared/identity";
import type { StudioRun } from "../../src/studio/protocol";
import { absolutePath, propertyOwnerId, relativePath } from "./app-helpers";

// The same declaration can move between runs. Only link a unique symbol
// with a recorded range in this run's own source.
export function useWorkSource(
  root: string | undefined,
  run: StudioRun | null | undefined,
  label: "Previous" | "Current" | "Open",
  onInspect: (run: StudioRun, span: Span) => void,
) {
  const symbols = run?.symbols;
  const files = run?.report?.snapshot.files;
  const owners = useMemo(() => {
    const spans = new Map<string, Span | null>();
    if (!symbols?.length || !files) return spans;
    const lengths = new Map(files.map((f) => [f.file, f.text.length]));
    for (const { id, span } of symbols) {
      const valid =
        !spans.has(id) &&
        span.start >= 0 &&
        span.start < span.end &&
        span.end <= (lengths.get(span.file) ?? 0);
      spans.set(id, valid ? span : null);
    }
    return spans;
  }, [symbols, files]);

  return (propertyId: string) => {
    const span = owners.get(propertyOwnerId(propertyId));
    if (
      !run ||
      !span ||
      absolutePath(root, relativePath(root, span.file)) !== span.file
    )
      return null;
    const path = relativePath(root, propertyId);
    return (
      <button
        className="text-link"
        data-comparison-source={`work:${label}:${path}`}
        aria-label={`${label} declaration: ${path}`}
        onClick={() => onInspect(run, span)}
      >
        {label} declaration ↗
      </button>
    );
  };
}
