// SPDX-License-Identifier: MIT
import { extname, relative } from "node:path";
import { identity } from "../shared/identity.js";
import { sourceFile } from "../studio/service.js";
import { snapshotPath } from "./inside-project.js";
import { runLines } from "./run-source.js";
import { keptRun, type AgentRun, type AgentWorkspace } from "./workspace.js";

function page(text: string, startLine: number, limit: number) {
  // Count every line, including an empty final line, but only copy the page.
  const lines: string[] = [];
  let totalLines = 0;
  let start = 0;
  for (;;) {
    const end = text.indexOf("\n", start);
    totalLines++;
    if (totalLines >= startLine && lines.length < limit)
      lines.push(text.slice(start, end < 0 ? text.length : end));
    if (end < 0) break;
    start = end + 1;
  }
  return { startLine, lines, totalLines };
}

function snapshotPage(
  run: AgentRun,
  path: string,
  startLine: number,
  limit: number,
) {
  const source = runLines(run, path);
  if (!source) {
    // Empty and duplicate files have no location index. Preserve the first
    // recorded copy for direct reads, including an empty final line.
    const first = run.report.snapshot.files.find((s) => s.file === path);
    if (!first) throw Error("This file was not captured in the requested run.");
    return page(first.text, startLine, limit);
  }
  const { starts, text } = source;
  const lines: string[] = [];
  for (let i = startLine - 1; i < starts.length && lines.length < limit; i++) {
    const next = starts[i + 1];
    const end = next === undefined ? text.length : next - 1;
    lines.push(text.slice(starts[i], end));
  }
  return { startLine, lines, totalLines: starts.length };
}

export async function readSource(
  workspace: AgentWorkspace,
  {
    file,
    runId,
    startLine,
    limit,
  }: {
    file: string;
    runId?: string | undefined;
    startLine: number;
    limit: number;
  },
  signal: AbortSignal,
) {
  if (extname(file) !== identity.extension)
    throw Error(
      `read_source reads Pymtheg design files (${identity.extension}) only, and ${file} is not one. Read code and other files with your own file tools; ask code_graph about Go, Rust and TypeScript/JavaScript code.`,
    );
  if (runId === undefined) {
    const source = await sourceFile(workspace.access, file, signal);
    return { file: source.path, ...page(source.text, startLine, limit) };
  }
  signal.throwIfAborted();
  const path = snapshotPath(workspace.root, file);
  const run = keptRun(workspace, runId);
  return {
    file: relative(workspace.root, path),
    ...snapshotPage(run, path, startLine, limit),
    runId,
    snapshotId: run.report.snapshot.id,
    fromBuffer: run.overlays.includes(path),
  };
}
