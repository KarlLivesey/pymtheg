// SPDX-License-Identifier: MIT
import { ChangeSet, Text } from "@codemirror/state";
import { editorOffsets } from "./editor-offsets.js";
import type { SymbolView } from "./protocol.js";

export interface CompletionSite {
  offset: number;
  changes: { from: number; to: number }[];
}
/** Bounded, persistent-document history. Never guess a mapping after eviction. */
export interface CompletionPositions {
  baseline:
    | {
        source: string;
        doc: Text;
        sourceOffset: (position: number) => number;
      }
    | undefined;
  steps: {
    before: Text;
    after: Text;
    changes: ChangeSet;
    structural: boolean;
  }[];
}
export function createCompletionPositions(): CompletionPositions {
  return {
    baseline: undefined,
    steps: [],
  };
}
export function record(
  positions: CompletionPositions,
  before: Text,
  after: Text,
  changes: ChangeSet,
): void {
  let structural = false;
  changes.iterChanges((from, to, _a, _b, inserted) => {
    if (
      /[{}]/.test(before.sliceString(from, to)) ||
      /[{}]/.test(inserted.toString())
    )
      structural = true;
  });
  positions.steps.push({ before, after, changes, structural });
  if (positions.steps.length > 128) positions.steps.shift();
}

export function site(
  positions: CompletionPositions,
  checked: string | undefined,
  current: Text,
  offset: number,
): CompletionSite | undefined {
  if (checked === undefined) return undefined;
  if (positions.baseline?.source !== checked)
    positions.baseline = {
      source: checked,
      doc: Text.of(checked.split(/\r\n?|\n/)),
      sourceOffset: editorOffsets(checked).source,
    };
  const { doc: baseline, sourceOffset } = positions.baseline;
  if (current.eq(baseline))
    return { offset: sourceOffset(offset), changes: [] };
  const start = positions.steps.findLastIndex((step) =>
    step.before.eq(baseline),
  );
  if (start < 0) return undefined;
  let composed = ChangeSet.empty(positions.steps[start]!.before.length);
  for (let i = start; i < positions.steps.length; i++) {
    const step = positions.steps[i]!;
    if (
      step.structural ||
      (i > start && !positions.steps[i - 1]!.after.eq(step.before))
    )
      return undefined;
    composed = composed.compose(step.changes);
  }
  if (!positions.steps.at(-1)!.after.eq(current)) return undefined;
  const changes: CompletionSite["changes"] = [];
  // Undo the edits in editor coordinates before mapping back to checked spans.
  composed.iterChangedRanges((from, to) =>
    changes.push({ from: sourceOffset(from), to: sourceOffset(to) }),
  );
  return {
    offset: sourceOffset(composed.invertedDesc.mapPos(offset, -1)),
    changes,
  };
}

export function completionCaller(
  symbols: SymbolView[],
  file: string,
  site: CompletionSite | undefined,
): SymbolView | undefined {
  if (!site) return undefined;
  return symbols.find(
    (symbol) =>
      symbol.callable &&
      symbol.span.file === file &&
      symbol.span.start <= site.offset &&
      site.offset < symbol.span.end &&
      symbol.headerEnd !== undefined &&
      !site.changes.some(
        (change) =>
          change.from <= symbol.headerEnd! && change.to >= symbol.span.start,
      ),
  );
}
