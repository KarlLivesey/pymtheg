// SPDX-License-Identifier: MIT
import { extname, relative } from "node:path";
import {
  snapshotPosition,
  snapshotSources,
} from "../reporting/snapshot-source.js";
import { identity, type Span } from "../shared/identity.js";
import { snapshotPath } from "./inside-project.js";
import type { AgentRun } from "./workspace.js";

// Recorded files are immutable. Share the file lookup and lazy line indexes
// across comparisons, trace pages and individual steps until eviction.
const sources = new WeakMap<
  AgentRun["report"]["snapshot"]["files"],
  ReturnType<typeof snapshotSources>
>();

export function runPosition(run: AgentRun) {
  const files = run.report.snapshot.files;
  let sourceAt = sources.get(files);
  return (span: Span) => {
    if (!sourceAt) {
      sourceAt = snapshotSources(files);
      sources.set(files, sourceAt);
    }
    return snapshotPosition(sourceAt, span);
  };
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
