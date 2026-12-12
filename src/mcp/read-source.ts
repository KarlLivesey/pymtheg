// SPDX-License-Identifier: MIT
import { extname, relative } from "node:path";
import { identity } from "../shared/identity.js";
import { sourceFile } from "../studio/service.js";
import { snapshotPath } from "./inside-project.js";
import { keptRun, type AgentWorkspace } from "./workspace.js";

function page(file: string, text: string, startLine: number, limit: number) {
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
  return { file, startLine, lines, totalLines };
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
    return page(source.path, source.text, startLine, limit);
  }
  signal.throwIfAborted();
  const path = snapshotPath(workspace.root, file);
  const run = keptRun(workspace, runId);
  const snapshot = run.report.snapshot;
  const source = snapshot.files.find((s) => s.file === path);
  if (!source) throw Error("This file was not captured in the requested run.");
  return {
    ...page(relative(workspace.root, path), source.text, startLine, limit),
    runId,
    snapshotId: snapshot.id,
    fromBuffer: run.overlays.includes(path),
  };
}
