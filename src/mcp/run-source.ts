// SPDX-License-Identifier: MIT
import { extname, relative } from "node:path";
import {
  snapshotPosition,
  snapshotSources,
} from "../reporting/snapshot-source.js";
import { identity, type Span } from "../shared/identity.js";
import { firstLineDifference, lineStarts } from "../shared/lines.js";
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
function recordedPath(root: string, path: string) {
  if (extname(path) !== identity.extension) return;
  const file = relative(root, path);
  try {
    if (snapshotPath(root, file) === path) return file;
  } catch {
    return;
  }
}

export function sourceDifference(
  root: string,
  file: string,
  previous: AgentRun,
  current: AgentRun,
) {
  if (!recordedPath(root, file)) return;
  const span = { file, start: 0, end: 0 };
  const before = snapshotSources(previous.report.snapshot.files)(span);
  const after = snapshotSources(current.report.snapshot.files)(span);
  if (!before || !after) return;
  const difference = firstLineDifference(before.text, after.text);
  if (!difference) return;
  return {
    previousLine: difference.before ? difference.line : null,
    currentLine: difference.after ? difference.line : null,
  };
}

export function eventLocation(root: string, run: AgentRun) {
  const locate = runPosition(run);
  return (span: Span) => {
    const { start, end } = span;
    if (start >= end) return;
    const file = recordedPath(root, span.file);
    if (!file) return;
    const position = locate(span);
    if (!position) return;
    return { file, start, end, ...position };
  };
}
