// SPDX-License-Identifier: MIT
/** Why something is not known, in words: first what, then what one can do. */
import { either, listed } from "./explain-about.js";
import type { Open } from "../shared/open.js";
import type { Span } from "../shared/identity.js";
import type { AnalysisResult } from "./report.js";

/** Above the sentences. */
export const notKnown = "Not known:";
export interface OpenSaid {
  says: string;
  /** What one can do; none for a sentence of the checker's own. */
  nextStep?: string;
  /** All that it stands for: the first is where to go. */
  open: readonly Open[];
}
const nameOf = (id = "") => id.slice(id.lastIndexOf("#") + 1);
/** What stops the look at a declaration, by kind. */
const stops: Record<
  string,
  { says: (line: string, what?: string) => string; nextStep: string }
> = {
  unread: {
    says: (line) => `${line} cannot be read`,
    nextStep: "Put that right first.",
  },
  fault: {
    says: (line) => `${line} has a fault`,
    nextStep: "Put that right first.",
  },
  undecided: {
    says: (line, what) =>
      `${what ? `"${what}" in ${line}` : `something in ${line}`} is still to be decided`,
    nextStep: "Decide it, and write there what happens.",
  },
};
type Words = (
  one: { name: string; what: string; write: string },
  /** The declaration that the result is of. */
  within: string,
) => Omit<OpenSaid, "open">;
const code = (text: string) => `\`${text}\``;
const words: Record<string, Words> = {
  cancel: ({ what, write }, within) => {
    const ways = what.split("; ").flatMap((one) => {
      const [, name, ends] = /^(.*) -> \((.*)\)$/.exec(one) ?? [];
      return name && ends ? [{ name, ends: ends.split(", ") }] : [];
    });
    const names = ways.length ? ways.map(({ name }) => name) : what.split(", ");
    return {
      says: `What becomes of ${listed(names)} when ${within} is cancelled.`,
      nextStep: write
        ? `Write ${code(write)} after ${within}.`
        : `Write ${code("on cancel")} after ${within}, and bring ${listed(
            ways.map(({ name, ends }) => `${name} to ${either(ends)}`),
          )} there${ways.some(({ ends }) => ends.length > 1) ? ", whichever is right then" : ""}.`,
    };
  },
  "in-result": ({ name, what }, within) => ({
    says: `What becomes of the ${name} in ${what} when ${within} is cancelled: a handler can name only what was taken out of a result.`,
    nextStep: `Take it out of ${what} first, with ${code(`match ${what}`)}, and then write ${code("on cancel")} for it.`,
  }),
  "one-name": ({ what }, within) => ({
    says: `What becomes of ${what} when ${within} is cancelled: two different things have that name.`,
    nextStep: "Give each a name of its own first.",
  }),
  "settled-before": ({ name, what, write }, within) => {
    const end = write.split(" -> ")[0]!;
    return {
      says: `${what} can be ${end} already when ${within} is cancelled, and nothing in ${name} leads from ${end} to ${end}.`,
      nextStep: `Write ${code(write)} in ${name}, if to do it twice does no harm.`,
    };
  },
  "ended-before": ({ name, what }, within) => {
    const [, one = what, ends = ""] = /^(.*) in \((.*)\)$/.exec(what) ?? [];
    return {
      says: `${one} can be ${either(ends.split(", "))} already when ${within} is cancelled, and a handler cannot ask.`,
      nextStep: `Bring it there with an operation that takes it: then the handler passes over it. Or let ${name} go on from there, if that does no harm.`,
    };
  },
  "no-way": ({ name, what, write }, within) => {
    const [, one = what, from = "", ends = ""] =
      /^(.*) from (.*) to \((.*)\)$/.exec(what) ?? [];
    return {
      says: `${one} can still be ${from} when ${within} is cancelled, and nothing in ${name} leads from ${from} to ${either(ends.split(", "))}.`,
      nextStep: write
        ? `Write ${code(write)} in ${name}, if it may go there at once.`
        : `Let a step lead from ${from} to an end in ${name}, if it may go there at once.`,
    };
  },
  moved: ({ what }) => ({
    says: `Who has ${what} after ${code(`move ${what}`)}.`,
    nextStep: `Hand it to an operation or a flow that settles it, with ${code(`take ${what}`)}.`,
  }),
  "handed-over": ({ name, what, write }) => {
    const [, input = what, ends] = /^(.*) on \((.*)\)$/.exec(what) ?? [];
    if (!write)
      return {
        says: `Whether ${name} is done with ${input}, however it ends: it cannot say so, as its answer has no outcomes.`,
        nextStep: `Let it answer with ${code("Unit")} or a ${code("Result")}, and write there what it settles.`,
      };
    return {
      says: `Whether ${name} is done with ${input}, however it ends: ${ends ? `it does not say so for ${listed(ends.split(", "))}` : "it does not say so"}.`,
      nextStep: `Write ${code(write)} there, if it is so.`,
    };
  },
  "handed-open": ({ name, what }) => ({
    says: `Whether ${name} is done with ${what}, however it ends: that is not known of ${name} itself.`,
    nextStep: `See to ${name} first.`,
  }),
  "handed-round": ({ name, what }) => ({
    says: `Whether ${what} is settled in the end: ${name} hands it round in a circle, and the check does not follow that.`,
    nextStep: "Use a loop in its place, or look at it yourself.",
  }),
  "not-new": ({ name, what, write }) => ({
    says: what.startsWith("List<")
      ? `Whether each in the ${what} that ${name} gives is new, or somebody has it already.`
      : `Whether ${name} gives a new ${what}, or one that somebody has already.`,
    nextStep: `Write ${code(write)} there, if it is new.`,
  }),
};
export const isStop = ({ kind }: Open) => Object.hasOwn(stops, kind);

function andMore(named: number, rest: string): string {
  const all = named + parseInt(rest, 10);
  if (!all) return "";
  return rest.endsWith("+")
    ? ` There are more than ${all} more after that.`
    : ` There ${all === 1 ? "is one" : `are ${all}`} more after that.`;
}

/** The lines for a result. `placeOf` gives the line of a place, and its file by
 * the path from the project's folder: two can have one name. */
export function openLines(
  { propertyId, open = [] }: Pick<AnalysisResult, "propertyId" | "open">,
  placeOf: (span: Span) => { file: string; line: number } | undefined,
): OpenSaid[] {
  const where = ({ span }: Open) => {
    const place = span && placeOf(span);
    if (!place) return "its text";
    return propertyId.startsWith(`${span.file}#`)
      ? `line ${place.line}`
      : `line ${place.line} of ${place.file}`;
  };
  const rest = open.find(({ kind }) => kind === "more")?.what ?? "0";
  const from = propertyId.lastIndexOf("#"),
    of = propertyId.slice(0, propertyId.indexOf("/", from));
  const lines = open
    .filter((one) => !isStop(one) && one.kind !== "more")
    .map((one): OpenSaid => {
      const { kind, what = "", write = "" } = one,
        own = Object.hasOwn(words, kind) ? words[kind] : undefined;
      return {
        ...(own?.({ name: nameOf(one.of), what, write }, nameOf(of)) ?? {
          says: what || `${kind}.`,
        }),
        open: [one],
      };
    });
  // One is enough to stop it, and the nearest is the one to begin with.
  const [nearest, ...others] = open.filter(isStop);
  if (!nearest) return lines;
  const uses = nearest.of === of ? "" : `it uses ${nameOf(nearest.of)}, and `,
    { says, nextStep } = stops[nearest.kind]!;
  return [
    {
      says: `${nameOf(of)} could not be checked to the end: ${uses}${says(where(nearest), nearest.what)}.`,
      nextStep: nextStep + andMore(others.length, rest),
      open: [nearest, ...others],
    },
    ...lines,
  ];
}
