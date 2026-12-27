// SPDX-License-Identifier: MIT
/** `pymtheg report`: what is happening with the project, and what agents wrote
 * of it. Arguments only; what is counted is architecture/report.ts, what is
 * written report-said.ts, how both are said reporting/. */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { projectReport } from "../architecture/report.js";
import { keepReadingPoint } from "../architecture/report-point.js";
import {
  listReports,
  readReport,
  saidOf,
  writeReport,
} from "../architecture/report-said.js";
import { reportLines } from "../reporting/report-lines.js";
import {
  notFitting,
  saidHead,
  saidRow,
  saidSections,
  whatNow,
} from "../reporting/said-lines.js";
import { errorMessage } from "../shared/error-message.js";
import { speaker, toldFailure, usage, wholeNumber } from "./speaking.js";
import { designWaits } from "./waiting.js";

export const reportUsage = `pymtheg report [--since DAY|VERSION] [--by NAME] [--root DIRECTORY] [--json] [--no-sync]
  What is happening with this project: what waits for you, how far it is, what is
  stuck, what comes next, and what happened since you last read this. All of it is
  counted now from the plan, the code and Git. What an agent wrote of its work stands
  among it as its words, each line held against the plan.
  --since looks back from yesterday, a day (2026-12-20) or the start of a version (v2).
  With --since or --json your place is kept: the next report looks back from where
  this one would have.
  read REPORT                            what an agent wrote (P-7K3M), and what stands
                                         behind it now
  list [--limit N] [--offset N]          all of them on this machine, the newest first
  write --file FILE --agent NAME [--as-it-is]
                                         keep one, on this machine. FILE is JSON:
                                         {"sentence","done","inWork","stuck","next"}, the last
                                         four lists of {"words","about":["R1","src/a.ts"]}
`;

const options = {
  root: { type: "string" },
  json: { type: "boolean" },
  by: { type: "string" },
  agent: { type: "string" },
  since: { type: "string" },
  file: { type: "string" },
  "as-it-is": { type: "boolean" },
  limit: { type: "string" },
  offset: { type: "string" },
  "no-sync": { type: "boolean" },
} as const;
type Option = keyof typeof options;
const always: readonly Option[] = ["root", "json", "no-sync"];
const takes: Record<string, readonly Option[]> = {
  show: ["since", "by"],
  read: [],
  list: ["limit", "offset"],
  write: ["file", "agent", "by", "as-it-is"],
};
function fileIn(path: string | undefined): unknown {
  if (path === undefined) throw usage("Which report? Add --file FILE.");
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw usage(`${path} cannot be read: ${errorMessage(error)}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw usage(`${path} is no JSON. Nothing was kept.`);
  }
}

export async function reportCommand(
  args: string[],
  signal: AbortSignal,
): Promise<number> {
  const json = args.includes("--json");
  designWaits("report", signal);
  try {
    let parsed;
    try {
      parsed = parseArgs({ args, options, allowPositionals: true });
    } catch (error) {
      throw usage(errorMessage(error));
    }
    const { values, positionals } = parsed,
      [sub = "show", name, ...rest] = positionals,
      allowed = takes[sub];
    if (!allowed || (sub === "show" && positionals.length))
      throw usage(`Unknown subcommand ${sub}. Use read, list or write.`);
    if (rest.length || (name !== undefined && sub !== "read"))
      throw usage(`Too many words after ${sub}.`);
    for (const option of Object.keys(values) as Option[])
      if (!allowed.includes(option) && !always.includes(option))
        throw usage(
          `report${sub === "show" ? "" : ` ${sub}`} does not take --${option}.`,
        );
    const { root, name: you, who } = await speaker(values, signal);
    const now = new Date(),
      common = { root, signal, ...(values["no-sync"] ? { noSync: true } : {}) };
    let data: object,
      lines: string[],
      exitCode = 0,
      whenRead = () => {};
    if (sub === "write") {
      const said = saidOf(fileIn(values.file));
      const written = await writeReport({
        ...common,
        by: who(),
        said,
        ...(values["as-it-is"] ? { asItIs: true } : {}),
      });
      if (written.kept) {
        data = written;
        lines = [
          `${written.already ? "Said before" : "Kept"}: ${written.said.report}. It stays on this machine${written.goesWithWorktree ? ", in this worktree, and is gone with it: it could not be kept in a main checkout" : ""}. It reads:`,
          "",
          ...saidHead(written.said, now),
          ...saidSections(written.said),
        ];
      } else {
        const next = whatNow(written.doNotFit, "--as-it-is"),
          doNotFit = notFitting(written.doNotFit);
        exitCode = 3;
        data = { kept: false, doNotFit, next };
        lines = [
          "Not all of it stands so:",
          ...doNotFit.flatMap(({ line, about, says }) => [
            `  ${line}`,
            `      ${about} ${says}`,
          ]),
          next,
        ];
      }
    } else if (sub === "read") {
      if (name === undefined) throw usage("Which report? report read P-7K3M");
      const said = await readReport({ ...common, report: name });
      data = said;
      lines = [...saidHead(said, now), ...saidSections(said)];
    } else if (sub === "list") {
      const page = {
        ...wholeNumber("limit", values.limit),
        ...wholeNumber("offset", values.offset),
      };
      const list = listReports(root, page);
      data = list;
      lines = [
        list.total
          ? `${list.total} report${list.total === 1 ? "" : "s"} on this machine`
          : "No agent has written a report on this machine yet.",
        ...list.items.map((one) => saidRow(one, now)),
        ...(list.unreadable ? [`  ${list.unreadable} cannot be read`] : []),
        ...(list.nextOffset === null
          ? []
          : [`More: pymtheg report list --offset ${list.nextOffset}`]),
      ];
    } else {
      const { report, point } = await projectReport({
        ...common,
        now,
        you: { is: "person", ...(you ? { name: you } : {}) },
        ...(values.since === undefined ? {} : { since: values.since }),
      });
      data = report;
      lines = reportLines(report, now);
      if (!json && point)
        whenRead = () => keepReadingPoint(root, you ?? "", point);
    }
    process.stdout.write(
      (json
        ? JSON.stringify({ ...data, command: "report", exitCode })
        : lines.join("\n")) + "\n",
    );
    whenRead();
    return exitCode;
  } catch (error) {
    return toldFailure(error, { command: "report", json, signal });
  }
}
