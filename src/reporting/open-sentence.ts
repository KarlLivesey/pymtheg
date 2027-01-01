// SPDX-License-Identifier: MIT
/** Why something is not known, in words: first what, then what one can do. */
import { capital } from "../shared/project-sentence.js";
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
  /** That there is more after that, the end of `nextStep`; "" with nothing. */
  more?: string;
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
  one: {
    name: string;
    what: string;
    write: string;
    held: NonNullable<Open["held"]>;
    states: readonly string[];
    ends: readonly string[];
    ways: NonNullable<Open["ways"]>;
    first: string | undefined;
  },
  /** The declaration that the result is of. */
  within: string,
) => Omit<OpenSaid, "open">;
const code = (text: string) => `\`${text}\``;
/** Whether it holds there, and who asks that: none for what an operator, a
 * position or a type needs. */
const holds = ({ name, what }: Pick<Parameters<Words>[0], "name" | "what">) =>
  `Whether ${what} holds here${name ? `, as ${name} asks` : ""}.`;
/** Whether what an operation asks holds there, and the guard that says so. */
function holdsHere(
  one: Pick<Parameters<Words>[0], "name" | "what" | "write">,
  within: string,
  go: string,
  /** What else comes of it. */
  then = "",
) {
  const { what, write } = one,
    guard = `${go} only where it does, with ${code(`if ${what}`)}${then}`;
  return {
    says: holds(one),
    nextStep: write
      ? `Write ${code(write)} in ${within}, and whoever calls it sees to that, or ${guard}.`
      : `${capital(guard)}.`,
  };
}
const words: Record<string, Words> = {
  cancel: ({ held, write }, within) => ({
    says: `What becomes of ${listed(held.map(({ name }) => name))} when ${within} is cancelled.`,
    nextStep: write
      ? `Write ${code(write)} after ${within}.`
      : `Write ${code("on cancel")} after ${within}, and bring ${listed(
          held.map(
            ({ name, ends, isList }) =>
              `${isList ? `each in ${name}, in a ${code("for")} over it,` : name} to ${either(ends)}`,
          ),
        )} there${held.some(({ ends }) => ends.length > 1) ? ", whichever is right then" : ""}.`,
  }),
  "in-result": ({ what }, within) => ({
    says: `What becomes of what ${what} holds when ${within} is cancelled: a handler can name only what was taken out of a result.`,
    nextStep: `Take it out of ${what} first, with ${code(`match ${what}`)}, and then write ${code("on cancel")} for it.`,
  }),
  "one-name": ({ what }, within) => ({
    says: `What becomes of ${what} when ${within} is cancelled: two different things have that name.`,
    nextStep: "Give each a name of its own first.",
  }),
  "no-step": ({ name, what, states, ends, write }, within) => ({
    says: `${what} can be ${either(states)} when ${within} is cancelled, and no single step leads from ${either(states)} to ${either(ends)}.`,
    nextStep: `Write ${code(write)} in ${name}, if ${states.join() === ends.join() ? "to do it twice does no harm" : "that may happen"}.`,
  }),
  "no-common-end": ({ name, what, states, ways }, within) => ({
    says: `${what} can be ${either(states)} when ${within} is cancelled, and ${
      states.length > 1
        ? `no end can be reached from ${states.length > 2 ? "each of them" : "both"} in one step`
        : `no single step leads from ${states[0]} to an end`
    }.`,
    ...(ways.length && {
      nextStep: `Let ${name} have ${either(
        ways.map((way) =>
          listed(way.map((step) => code(step.replace(";", "")))),
        ),
      )}, ${ways.length > 1 ? "whichever" : "if that"} may happen.`,
    }),
  }),
  moved: ({ what, first }) => ({
    says: `Who has ${what} after ${code(`move ${what}`)}.`,
    ...(first && {
      nextStep: `Hand it to an operation or a flow that settles it, with ${code(`take ${what}`)}.`,
    }),
  }),
  "handed-over": ({ name, what, ends, write }) => {
    if (!write)
      return {
        says: `Whether ${name} is done with ${what}, however it ends: it cannot say so, as its answer has no outcomes.`,
        nextStep: `Let it answer with ${code("Unit")} or a ${code("Result")}, and write there what it settles.`,
      };
    return {
      says: `Whether ${name} is done with ${what}, however it ends: ${ends.length ? `it does not say so for ${listed(ends)}` : "it does not say so"}.`,
      nextStep: `Write ${code(write)} there, if it is so.`,
    };
  },
  "handed-open": ({ name, what }) => ({
    says: `Whether ${name} is done with ${what}, however it ends: that is not known of ${name} itself.`,
    nextStep: `See to ${name} first.`,
  }),
  "handed-round": ({ name, what }) => ({
    says: `Whether ${what} is settled in the end: ${name} hands it round in a circle, and the check does not follow that.`,
    nextStep: "Look at it yourself.",
  }),
  condition: (one, within) => holdsHere(one, within, "come here"),
  "condition-of-parallel": (one, within) =>
    holdsHere(
      one,
      within,
      `begin the ${code("parallel")}`,
      ": else none of its calls is made",
    ),
  "condition-each-time": (one) => ({
    says: holds(one),
    nextStep: "Look at it yourself.",
  }),
  "not-followed": ({ name, what }) => ({
    says: name
      ? `Whether ${name} is given here what it asks: ${what}.`
      : holds({ name, what }),
    nextStep: "Look at it yourself.",
  }),
  entry: (_, within) => ({
    says: `Whether anything meets all that ${within} asks.`,
    nextStep: "Look at it yourself.",
  }),
  "broken-if-reached": ({ name, what }) => ({
    says: `${name ? `${name} asks for ${what}, and does not get it here` : `${what} does not hold here`}. Whether it ever comes here is not known.`,
    nextStep: `If it can, ${name ? `change what ${name} is given` : "change that"}. If it cannot, leave this step out.`,
  }),
  "not-new": ({ name, what, write }) => ({
    says: what.startsWith("List<")
      ? `Whether each in the ${what} that ${name} gives is new, or somebody has it already.`
      : `Whether ${name} gives a new ${what}, or one that somebody has already.`,
    nextStep: `Write ${code(write)} there, if it is new.`,
  }),
};
export const isStop = ({ kind }: Open) => Object.hasOwn(stops, kind);

function andMore(named: number, more: Open | undefined): string {
  const all = named + (more?.number ?? 0);
  if (!all) return "";
  return more?.atLeast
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
  const rest = open.find(({ kind }) => kind === "more");
  const from = propertyId.lastIndexOf("#"),
    of = propertyId.slice(0, propertyId.indexOf("/", from));
  const lines = open
    .filter((one) => !isStop(one) && one.kind !== "more")
    .map((one): OpenSaid => {
      const {
          kind,
          what = "",
          write = "",
          held = [],
          states = [],
          ends = [],
          ways = [],
          first,
        } = one,
        own = Object.hasOwn(words, kind) ? words[kind] : undefined;
      return {
        ...(own?.(
          {
            ...{ name: nameOf(one.of), what, write, held },
            ...{ states, ends, ways, first },
          },
          nameOf(of),
        ) ?? {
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
  const more = andMore(others.length, rest);
  return [
    {
      says: `${nameOf(of)} could not be checked to the end: ${uses}${says(where(nearest), nearest.what)}.`,
      nextStep: nextStep + more,
      more,
      open: [nearest, ...others],
    },
    ...lines,
  ];
}
