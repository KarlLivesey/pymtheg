// SPDX-License-Identifier: MIT
import { extname, relative } from "node:path";
import {
  snapshotPosition,
  snapshotSources,
} from "../reporting/snapshot-source.js";
import { identity, type Span } from "../shared/identity.js";
import { lineStarts } from "../shared/lines.js";
import { snapshotPath } from "./inside-project.js";
import type { AgentRun } from "./workspace.js";

export function runPosition(run: AgentRun) {
  const sourceAt = snapshotSources(run.report.snapshot.files);
  return (span: Span) => snapshotPosition(sourceAt, span);
}

export function runLines(run: AgentRun, file: string) {
  const sourceAt = snapshotSources(run.report.snapshot.files);
  const source = sourceAt({ file, start: 0, end: 0 });
  if (!source) return;
  const starts = (source.starts ??= lineStarts(source.text));
  return { text: source.text, starts };
}

// Only offer locations that read_source can resolve in this exact snapshot.
export function eventLocation(root: string, run: AgentRun) {
  const locate = runPosition(run);
  return (span: Span) => {
    const { start, end } = span;
    if (start >= end || extname(span.file) !== identity.extension) return;
    const position = locate(span);
    if (!position) return;
    const file = relative(root, span.file);
    try {
      if (snapshotPath(root, file) !== span.file) return;
    } catch {
      return;
    }
    return { file, start, end, ...position };
  };
}
