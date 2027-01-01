// SPDX-License-Identifier: MIT
// The state of one CLI invocation that its commands share with the final
// report: the arguments, the cancellation signal and the report written on
// success or failure.
import type { Snapshot } from "../language/project.js";
import { emptyReport, renderText, type Report } from "../reporting/report.js";
import { json } from "../shared/identity.js";
import { renderInvocationFailure } from "./errors.js";
export interface CliRun {
  args: string[];
  wantsJson: boolean;
  signal: AbortSignal;
  snapshot: Snapshot;
  report: Report;
  /** The project's folder, or that of the file, from which others are named. */
  root?: string;
}
export const startRun = (args: string[], signal: AbortSignal): CliRun => ({
  args,
  wantsJson: args.some((a, i) => a === "--format" && args[i + 1] === "json"),
  signal,
  snapshot: {
    id: "unavailable",
    sources: [],
    diagnostics: [],
    measurements: { bytes: 0, files: 0, tokens: 0, parses: 0 },
  },
  report: emptyReport(args[0] ?? "invalid"),
});
export function writeReport(run: CliRun): void {
  const { report, snapshot, root } = run;
  if (run.wantsJson) process.stdout.write(json(report));
  else if (snapshot.sources.length === 0 && report.session.state === "Failed")
    process.stderr.write(renderInvocationFailure(report));
  else process.stdout.write(renderText(report, snapshot, root));
}
