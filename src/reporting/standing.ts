// SPDX-License-Identifier: MIT
// How a design stands after a run, in few words: what is wrong, what is worth
// a look, what is not proven, and how far the rest was tried. No word here is
// stronger than what the run did.
import type { AnalysisResult, Report } from "./report.js";
import { countRows, foundOf } from "./finding-list.js";
import { linesFrom, listed, stoppedBy } from "./explain-about.js";
import { capital, few } from "../shared/project-sentence.js";
import type { Finding } from "../shared/finding.js";
import { uncheckedMachines } from "./status.js";

export interface Unread {
  /** Whole, as the run read it. */
  file: string;
  /** How many parts of it, of which this is the first. */
  parts: number;
  from: number;
  to: number;
  at: number;
  why: string;
  /** Nothing else is in the file. */
  isAll: boolean;
}
export interface Standing {
  /** Errors, and properties a run showed to be broken. */
  faults: number;
  /** In how many places those are. */
  places: number;
  /** What else it found, and what among that cannot be tried out yet. */
  looks: number;
  notTried: readonly string[];
  /** The first part of a text that cannot be read, and why. */
  unread?: Unread;
  /** Those of which something was asked that is not settled, by name: what one
   * decides about, however many checks wait for it. */
  unproven: readonly string[];
  /** Machines it read without trying their events or invariants. */
  untried: readonly string[];
  /** How the settled properties were settled, by the weakest of them:
   * derived from the design, by trying every state, or by samples alone.
   * `stopped`: the run came to no end; `nothing`: there was no property. */
  by: "derivation" | "every-state" | "samples" | "stopped" | "nothing";
  samples: number;
  /** What the design itself states (a budget, a condition, an invariant) and
   * was derived to hold: so many, never "all", as a report does not hold what
   * was not looked at. */
  proven: number;
}

/** What a design states itself. The rest a check derives of every design; a
 * call's is there also where nothing is required of it. */
const statedKinds = new Set(["budget", "contracts", "behaviour"]);
/** Work is counted by itself, and compared only with a stated budget. */
export const isStated = ({ analysisKind, method }: AnalysisResult) =>
  statedKinds.has(analysisKind) ||
  (analysisKind === "cost" && method === "abstract_interpretation");

/** Advice is no property: it is never proven, and nothing is missing. That two
 * rules say the same is a warning, and told as one. */
export const isAdvice = ({ method, analysisKind }: AnalysisResult) =>
  method === "heuristic" || analysisKind === "rule-copies";
/** What an operation outside promises is taken as given, not left open. */
export const isTrusted = ({
  completion,
  outcome,
  assumptions,
}: AnalysisResult) =>
  completion === "complete" && outcome === "not_run" && !!assumptions.length;
export const isBroken = ({ outcome }: AnalysisResult) =>
  outcome === "counterexample";
/** `established` is derived. A search settles only what it tried in full;
 * samples settle what was asked of them, and are said to be samples. */
export const isSettled = (result: AnalysisResult) =>
  result.completion === "complete" &&
  (result.outcome === "established" ||
    (result.outcome === "no_counterexample" &&
      (result.exhaustive === true || result.method === "simulation")));

/** It was asked for and is open: neither settled nor broken. The one rule for
 * how many there are and for the list of them. */
export const isUnproven = (result: AnalysisResult) =>
  !isAdvice(result) &&
  !isTrusted(result) &&
  !isBroken(result) &&
  !isSettled(result);

/** The declaration that a property is of, by its ID. */
export const ownerOf = (property: string) => {
  const end = property.indexOf("/", property.lastIndexOf("#"));
  return end < 0 ? property : property.slice(0, end);
};
export const nameOfOwner = (id: string) => id.slice(id.lastIndexOf("#") + 1);
/** The declarations with something open, each once: the panel names the same
 * ones that the head counts. */
const openOwners = (results: readonly AnalysisResult[]) => [
  ...new Set(
    results.filter(isUnproven).map(({ propertyId }) => ownerOf(propertyId)),
  ),
];

/** Of the first file that has any: how many parts there are, those that follow
 * each other being one, and the first of them. */
function unreadOf(diagnostics: Report["diagnostics"]): Unread | undefined {
  let first: Unread | undefined,
    end = 0;
  for (const { about, span, message } of diagnostics) {
    if (about?.kind !== "not-read") continue;
    const { from, to, at, missing, isAll = false } = about;
    if (!first) {
      const why = stoppedBy(missing, message);
      first = { file: span.file, parts: 1, from, to, at, why, isAll };
    } else if (first.file !== span.file) continue;
    else if (from > end + 1) first.parts++;
    else if (first.parts === 1) first.to = Math.max(end, to);
    end = Math.max(end, to);
  }
  return first;
}

export function standing(
  report: Report,
  machines: readonly { id: string; name: string }[] = [],
  /** What the list says of a finding: several of one title are one thing.
   * Without it each counts by itself. */
  titleOf: (finding: Finding) => string = (one) => JSON.stringify(one),
): Standing {
  const { diagnostics, session } = report;
  const properties = report.results.filter((result) => !isAdvice(result));
  // Most broken properties are told by an error too: they count once.
  const untold = properties.filter(
    (result) =>
      isBroken(result) &&
      !(result.diagnostics ?? []).some(({ severity }) => severity === "error"),
  );
  const searched = properties.filter(
    ({ outcome }) => outcome === "no_counterexample",
  );
  const samples = searched.filter(({ method }) => method === "simulation");
  const untried = new Set(
    uncheckedMachines(
      report,
      machines.map(({ id }) => id),
    ),
  );
  const isStopped =
    session.state === "Cancelled" ||
    session.state === "Failed" ||
    properties.some(({ completion }) =>
      ["cancelled", "failed"].includes(completion),
    );
  const unread = unreadOf(diagnostics);
  // That it stopped is said by itself, and is nothing it found.
  const wrong = diagnostics.filter(foundOf(report)),
    rows = countRows(wrong, titleOf);
  return {
    ...(unread && { unread }),
    faults: rows.faults + untold.length,
    places:
      wrong.filter(({ severity }) => severity === "error").length +
      untold.length,
    looks: rows.looks,
    notTried: [
      ...new Set(
        diagnostics.flatMap(({ about }) =>
          about?.kind === "not-tried" ? [about.name] : [],
        ),
      ),
    ],
    unproven: openOwners(properties).map(nameOfOwner),
    untried: machines.filter(({ id }) => untried.has(id)).map((m) => m.name),
    by: isStopped
      ? "stopped"
      : samples.length
        ? "samples"
        : searched.length
          ? "every-state"
          : properties.length
            ? "derivation"
            : "nothing",
    proven: properties.filter(
      (result) =>
        isStated(result) &&
        result.outcome === "established" &&
        isSettled(result),
    ).length,
    samples: Math.max(0, ...samples.map((r) => r.measurements.samples ?? 0)),
  };
}

/** Some words of a sentence, and what they lead to. */
export interface Piece {
  text: string;
  to?: "fault" | "others" | "look" | "unproven" | "proven";
  look?: "fault" | "stopped" | "strong";
}
export type Sentence = Piece[];
/** What ends it: a question that is told has its own sign. */
export const endOf = (sentence: Sentence) =>
  /[.?!]$/.test(sentence.at(-1)!.text) ? "" : ".";
/** What is known beside the numbers. Where the list is not beside it: what the
 * first fault says, and the only thing worth a look. And the file that cannot
 * be read, where another is open. */
interface Told {
  fault?: string | undefined;
  look?: { title: string; what?: string } | undefined;
  elsewhere?: string | undefined;
  /** Of the places to put right those in other files. */
  others?: { places: number; files: readonly string[] } | undefined;
}
/** How it stands now, or stood in the text before one's last edit; or, while
 * another run goes on, in short, how it was before. */
export type When = "now" | "before-edit" | "in-short";

/** What the reader could not read, instead of all that follows from it. */
function unreadWords(
  { parts, from, to, at, why, isAll }: Unread,
  when: When,
  elsewhere: string | undefined,
): Sentence[] {
  const lines = linesFrom(from, to),
    lower = lines.charAt(0).toLowerCase() + lines.slice(1);
  const several = parts > 1 && few(parts, "part", "parts");
  const what = several
    ? `${several} of ${elsewhere ?? "the file"}`
    : `${lower}${elsewhere ? ` of ${elsewhere}` : ""}`;
  if (when === "in-short")
    return [[{ text: `${what} cannot be read`, to: "fault", look: "fault" }]];
  const isBefore = when === "before-edit";
  const lost: Sentence = [
    {
      text: isBefore
        ? `Before your last edit ${what} could not be read`
        : `${capital(what)} cannot be read`,
      look: "fault",
    },
    {
      text: `, and ${!several && from === to ? "was" : "were"} not checked${several ? "" : ": "}`,
    },
  ];
  const reason: Piece = { text: `${why}, in line ${at}`, to: "fault" };
  const rest: Sentence = [
    {
      text: `The rest${several ? "" : " of the file"} was checked, but nothing in it counts as proven until this is put right`,
    },
  ];
  return [
    ...(several
      ? [lost, [{ text: `The first is ${lower}: ` }, reason]]
      : [[...lost, reason]]),
    ...(isBefore || isAll ? [] : [rest]),
  ];
}

/** ", one of them in lib.pym": what of it is not in the file itself. */
function othersWords(
  { faults, places }: Standing,
  { places: apart, files }: NonNullable<Told["others"]>,
): Sentence {
  const where =
      files.length === 1
        ? files[0]!
        : few(files.length, "other file", "other files"),
    lead =
      apart < places
        ? `, ${few(apart, "of them", "of them")} in `
        : places > faults
          ? ", all in "
          : ", in ";
  return [{ text: lead }, { text: where, to: "others" }];
}

/** What there is to put right, by its number and the first of it. */
function faultWords(
  stands: Standing,
  when: When,
  { fault: title, others }: Told,
): Sentence[] {
  const { faults, places, by } = stands;
  const right =
      few(faults, "thing", "things") +
      " to put right" +
      (places > faults ? `, in ${few(places, "place", "places")}` : ""),
    isStopped = by === "stopped";
  const text = isStopped
    ? `Until then it found ${right}`
    : when === "before-edit"
      ? `Before your last edit there ${faults === 1 ? "was" : "were"} ${right}`
      : when === "now"
        ? capital(right)
        : right;
  const number: Piece = { text, look: "fault" },
    apart =
      others?.places && when !== "in-short" ? othersWords(stands, others) : [];
  if (!title || when === "in-short")
    return [[{ ...number, to: "fault" }, ...apart]];
  const first: Piece = { text: title, to: "fault" };
  return faults === 1
    ? [[number, ...apart, { text: ": " }, first]]
    : [
        [number, ...apart],
        [{ text: "The first: " }, first],
      ];
}

/** Never that there is nothing: only that nothing was found, and how far that
 * goes. */
function cleanWords(stands: Standing, when: When): Sentence {
  const { by, samples, unproven, untried } = stands;
  if (by === "stopped") return [{ text: "Until then it found nothing wrong" }];
  const found: Piece = {
    text:
      when === "before-edit"
        ? "Before your last edit nothing wrong was found"
        : when === "now"
          ? "Nothing wrong found"
          : "nothing wrong found",
    look: "strong",
  };
  const how =
    by === "samples"
      ? samples
        ? ` in ${samples.toLocaleString("en")} ${samples === 1 ? "sample" : "samples"}`
        : " in the samples tried"
      : by === "every-state" && !unproven.length && !untried.length
        ? ", and every state was tried"
        : "";
  return how ? [found, { text: how }] : [found];
}

/** How a design stands, sentence by sentence, each without its end (`endOf`): what
 * is wrong, what is worth a look, and `open`, what was not looked at. */
export function standingWords(
  stands: Standing,
  when: When = "now",
  told: Told = {},
): { found: Sentence[]; open: Sentence[] } {
  const { look, elsewhere } = told;
  const { faults, looks, notTried, unproven, untried, by, proven, unread } =
    stands;
  // What else is said of such a text follows from it, for the most part.
  if (unread) return { found: unreadWords(unread, when, elsewhere), open: [] };
  const found: Sentence[] = [];
  if (by === "stopped")
    found.push([
      {
        text: `${when === "in-short" ? "the" : when === "before-edit" ? "Before your last edit the" : "The"} check stopped before its end`,
        look: "stopped",
      },
    ]);
  if (faults) found.push(...faultWords(stands, when, told));
  else found.push(cleanWords(stands, when));
  const isTold = looks === 1 && !!look && when !== "in-short";
  if (isTold && look.what !== undefined)
    found.push(
      look.what
        ? [
            { text: `One ${faults ? "more" : "thing"} is still to decide: ` },
            { text: look.what, to: "look" },
          ]
        : [
            {
              text: `One ${faults ? "more" : "thing"} is still to decide`,
              to: "look",
            },
          ],
    );
  else if (isTold)
    found.push([
      { text: `One ${faults ? "more" : "thing"} is worth a look: ` },
      { text: look.title, to: "look" },
    ]);
  else if (looks) {
    const is = when === "before-edit" ? ["was", "were"] : ["is", "are"];
    const text = faults
      ? few(looks, `more ${is[0]}`, `more ${is[1]}`)
      : few(looks, `thing ${is[0]}`, `things ${is[1]}`);
    found.push([{ text: `${capital(text)} worth a look`, to: "look" }]);
  }
  // Of one thing alone it says no more than that.
  const open: Sentence[] = [];
  // Where something is to put right, that comes first: the rest is told with
  // what was checked.
  if (notTried.length && looks !== 1)
    (faults ? open : found).push([
      {
        text: `${notTried.length === 1 ? notTried[0]! : capital(few(notTried.length, "part", "parts"))} cannot be tried out yet`,
      },
    ]);
  if (
    by === "derivation" &&
    proven &&
    !(faults || looks || unproven.length) &&
    !untried.length
  )
    found.push([
      {
        text:
          proven === 1
            ? "One thing that it states is proven"
            : `${capital(few(proven, "thing", "things"))} that it states are proven`,
        to: "proven",
      },
    ]);
  if (unproven.length)
    open.push([
      {
        text: `${unproven.length === 1 ? unproven[0]! : capital(few(unproven.length, "part", "parts"))} could not be checked to the end`,
        to: "unproven",
      },
    ]);
  if (untried.length && when === "now")
    open.push([
      {
        text: `How ${listed(untried)} ${untried.length === 1 ? "behaves" : "behave"} has not been tried`,
      },
    ]);
  return { found, open };
}
