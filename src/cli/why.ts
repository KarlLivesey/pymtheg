// SPDX-License-Identifier: MIT
/** `pymtheg why …`: what somebody decided and said of it. Arguments and wording
 * only; the rest is architecture/questions-why.ts. */
import { parseArgs } from "node:util";
import { PlanVersionError } from "../architecture/plan-versions.js";
import {
  whyOf,
  type Fallen,
  type Reason,
  type Undecided,
  type Why,
} from "../architecture/questions-why.js";
import { errorMessage } from "../shared/error-message.js";
import { designWaits } from "./waiting.js";

export const whyUsage = `pymtheg why ABOUT [--root DIRECTORY] [--json] [--no-sync]
  Why something is as it is: what somebody decided, what else was offered, and
  what stood before. ABOUT is a record, question or decision (R1, Q1, Q1-answer),
  a place or symbol in the code (src/store.ts:40, Store.save), or words.
  Only what is kept in the plan is told. Where nothing says why, it says so.
`;

const day = (at: string | undefined) => (at ? `, ${at.slice(0, 10)}` : "");
const person = (waitsFor: string) =>
  waitsFor === "person"
    ? "a person"
    : waitsFor === "agent"
      ? "an agent"
      : waitsFor;
const more = (count: number, what: string) =>
  count > 0 ? [`${count} more ${what}`] : [];

function reasonLines(one: Reason): string[] {
  const { by, agreedWith, at, question, decision, pick } = one;
  const from = [question, decision].filter(Boolean).join(", ");
  return [
    `Because: ${one.because}`,
    ...(one.means ? [`  That means: ${one.means}`] : []),
    ...one.said.flatMap(({ by, words }) =>
      `${by ?? "Somebody"}: ${words}`.split("\n").map((line) => `  ${line}`),
    ),
    ...(one.text ? one.text.split("\n").map((line) => `  ${line}`) : []),
    `  ${by ? `${by.name}${day(at)}${agreedWith ? `, who agreed with ${agreedWith}` : ""}` : "as the plan says"}${one.questionTitle ? `, to “${one.questionTitle}”` : ""} (${from}${one.askedIn ? `, asked in ${one.askedIn}` : ""})`,
    ...(one.askedAgainIn
      ? [
          `  It is asked again in ${one.askedAgainIn}, and not decided there yet.`,
        ]
      : []),
    ...(one.offeredSinceTo === undefined
      ? []
      : [
          `  Other choices were offered since, and wait for ${person(one.offeredSinceTo)}.`,
        ]),
    ...(one.notInPlanYet
      ? ["  Said in another worktree; the plan does not have it yet."]
      : []),
    ...(one.overruled
      ? [
          `  The plan was changed after an answer: ${one.overruled.by ?? "somebody"} had said “${one.overruled.title}”.`,
        ]
      : []),
    ...(pick
      ? [
          `  ${pick.by ?? "Whoever asked"} ${one.tookPick ? "recommended it" : `would have taken ${pick.title}`}${pick.why ? `: ${pick.why}` : ""}`,
        ]
      : []),
    ...one.notTaken.map(
      ({ title, means }) => `  Not taken: ${title}${means ? `. ${means}` : ""}`,
    ),
    ...one.before.map(
      ({ title, by, at }) => `  Before that: ${title} (${by ?? "?"}${day(at)})`,
    ),
    ...one.since.map(
      ({ by, at, words }) => `  Said since: ${by}${day(at)}: ${words}`,
    ),
    ...(one.caution ? [`  ${one.caution}`] : []),
    ...(one.way.length ? [`  How it leads here: ${one.way.join("; ")}`] : []),
  ];
}
const undecidedLine = ({ id, title, waitsFor, askedIn }: Undecided) =>
  `Nobody has decided that yet: ${id} asks “${title}”${askedIn ? `, in ${askedIn}` : ""}${waitsFor === undefined ? "" : `, and waits for ${person(waitsFor)}`}.`;
const fallenLines = ({ id, title, state, supersededBy, note }: Fallen) => [
  `No reason, since it is ${state}${supersededBy ? ` by ${supersededBy}` : ""}: ${title} (${id})`,
  ...(note ? note.split("\n").map((line) => `  ${line}`) : []),
];

function lines(why: Why): string[] {
  const { place, reasons, undecided, fallen, fits, nearest } = why;
  if (fits)
    return [
      `“${why.about}” fits ${why.fitsTotal}. Ask about one of them:`,
      ...fits.map(({ id, title }) => `  ${id}  ${title}`),
      ...more(why.fitsTotal! - fits.length, "fit; say it closer"),
    ];
  return [
    ...(place?.symbol
      ? [
          place.line
            ? `${place.path}:${place.line} is in ${place.symbol}.`
            : `${place.symbol} is in ${place.path}.`,
        ]
      : []),
    ...reasons.flatMap(reasonLines),
    ...more(why.reasonsTotal - reasons.length, "reasons; ask about a record"),
    ...undecided.map(undecidedLine),
    ...fallen.flatMap(fallenLines),
    ...(reasons.length || undecided.length
      ? []
      : [`Nothing says why${nearest.length ? "" : ` for ${why.about}`}.`]),
    ...nearest.map(
      ({ record, title, note }) => `${record} ${title} has a note: ${note}`,
    ),
    ...why.notes,
  ];
}

export async function whyCommand(
  args: string[],
  signal: AbortSignal,
): Promise<number> {
  const json = args.includes("--json");
  designWaits("why", signal);
  try {
    let parsed;
    try {
      parsed = parseArgs({
        args,
        options: {
          root: { type: "string" },
          json: { type: "boolean" },
          "no-sync": { type: "boolean" },
        },
        allowPositionals: true,
      });
    } catch (error) {
      throw new PlanVersionError("invalid-input", errorMessage(error));
    }
    const { values, positionals } = parsed;
    const why = await whyOf({
      about: positionals.join(" "),
      signal,
      ...(values.root === undefined ? {} : { root: values.root }),
      ...(values["no-sync"] ? { noSync: true } : {}),
    });
    process.stdout.write(
      (json
        ? JSON.stringify({ ...why, command: "why", exitCode: 0 })
        : lines(why).join("\n")) + "\n",
    );
    return 0;
  } catch (error) {
    const known = (error as { code?: unknown }).code,
      code = typeof known === "string" ? known : "error",
      message = errorMessage(error);
    const exitCode = signal.aborted ? 130 : 3;
    if (json)
      process.stdout.write(
        JSON.stringify({
          command: "why",
          status: "error",
          exitCode,
          error: { code, message },
        }) + "\n",
      );
    else process.stderr.write(message + "\n");
    return exitCode;
  }
}
