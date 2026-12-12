// SPDX-License-Identifier: MIT
// Resolved symbols at editor positions: the declaration or reference at an
// offset, the callable being authored at the cursor, and go-to-definition or
// find-references navigation.
import { useMemo } from "react";
import type { Span } from "../../src/shared/identity";
import { sourceOffsets } from "../../src/studio/editor-offsets";
import type { SymbolView } from "../../src/studio/protocol";

export function useSymbolNavigation({
  symbols,
  path,
  value,
  cursor,
  selectedEntry,
  resolved,
  onJump,
  onReferences,
  onUnresolved,
}: {
  symbols: SymbolView[];
  // Absolute path of the open file.
  path: string;
  value: string;
  cursor: number;
  selectedEntry: SymbolView | undefined;
  // The symbols describe the text shown in the editor.
  resolved: boolean;
  onJump: (span: Span) => void;
  onReferences: (symbol: SymbolView) => void;
  onUnresolved: (message: string) => void;
}) {
  const sourceOffset = useMemo(() => sourceOffsets(value), [value]);
  function authoringSymbol() {
    const prefix = value.slice(0, sourceOffset(cursor)),
      call = prefix.match(/\bcall\s+([A-Za-z_]\w*)\s*\([^;{}]*$/);
    if (call) {
      const matched = symbols.find((s) => s.name === call[1] && s.callable);
      if (matched) return matched;
    }
    const atCursor = symbolAt(cursor);
    return (
      (atCursor?.callable ? atCursor : undefined) ??
      selectedEntry ??
      symbols.find((s) => s.span.file === path && s.callable)
    );
  }
  function symbolAt(position: number) {
    if (!resolved) return undefined;
    const offset = sourceOffset(position);
    return (
      symbols.find((s) =>
        s.references?.some(
          (r) => r.file === path && r.start <= offset && offset <= r.end,
        ),
      ) ??
      symbols.find(
        (s) =>
          s.span.file === path &&
          s.span.start <= offset &&
          offset <= s.span.end,
      )
    );
  }
  function navigate(offset: number, references: boolean) {
    const s = symbolAt(offset);
    if (!s) {
      onUnresolved(
        "No resolved declaration at this position. Check the current buffer first.",
      );
      return;
    }
    if (references) onReferences(s);
    else onJump(s.span);
  }
  return { authoringSymbol, symbolAt, navigate };
}
