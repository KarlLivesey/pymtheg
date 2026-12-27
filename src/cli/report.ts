// SPDX-License-Identifier: MIT
/** `pymtheg report`: what is happening with the project. Arguments only; what
 * is counted is architecture/report.ts, how it is said reporting/report-lines.ts. */
import { parseArgs } from "node:util";
import { projectReport } from "../architecture/report.js";
import { keepReadingPoint } from "../architecture/report-point.js";
import { reportLines } from "../reporting/report-lines.js";
import { errorMessage } from "../shared/error-message.js";
import { speaker, toldFailure, usage } from "./speaking.js";
import { designWaits } from "./waiting.js";

export const reportUsage = `pymtheg report [--since DAY|VERSION] [--by NAME] [--root DIRECTORY] [--json] [--no-sync]
  What is happening with this project: what waits for you, how far it is, what is
  stuck, what comes next, and what happened since you last read this. All of it is
  counted now from the plan, the code and Git; nobody writes it.
  --since looks back from yesterday, a day (2026-12-20) or the start of a version (v2).
  With --since or --json your place is kept: the next report looks back from where
  this one would have.
`;

export async function reportCommand(
  args: string[],
  signal: AbortSignal,
): Promise<number> {
  const json = args.includes("--json");
  designWaits("report", signal);
  try {
    let parsed;
    try {
      parsed = parseArgs({
        args,
        options: {
          root: { type: "string" },
          json: { type: "boolean" },
          by: { type: "string" },
          since: { type: "string" },
          "no-sync": { type: "boolean" },
        },
      });
    } catch (error) {
      throw usage(errorMessage(error));
    }
    const { values } = parsed;
    const { root, name } = await speaker(values, signal);
    const now = new Date();
    const { report, point } = await projectReport({
      root,
      signal,
      now,
      you: { is: "person", ...(name ? { name } : {}) },
      ...(values.since === undefined ? {} : { since: values.since }),
      ...(values["no-sync"] ? { noSync: true } : {}),
    });
    process.stdout.write(
      (json
        ? JSON.stringify({ ...report, command: "report", exitCode: 0 })
        : reportLines(report, now).join("\n")) + "\n",
    );
    if (!json && point) keepReadingPoint(root, name ?? "", point);
    return 0;
  } catch (error) {
    return toldFailure(error, { command: "report", json, signal });
  }
}
