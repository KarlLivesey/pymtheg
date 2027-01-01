// SPDX-License-Identifier: MIT
/** Why something is not known, in words: first what, then what one can do. */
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
const isStop = ({ kind }: Open) => Object.hasOwn(stops, kind);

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
  const lines: OpenSaid[] = open
    .filter((one) => !isStop(one) && one.kind !== "more")
    .map((one) => ({ says: one.what ?? `${one.kind}.`, open: [one] }));
  // One is enough to stop it, and the nearest is the one to begin with.
  const [nearest, ...others] = open.filter(isStop);
  if (!nearest) return lines;
  const from = propertyId.lastIndexOf("#"),
    of = propertyId.slice(0, propertyId.indexOf("/", from)),
    uses = nearest.of === of ? "" : `it uses ${nameOf(nearest.of)}, and `,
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
