// SPDX-License-Identifier: MIT
/** What a finding says to a person, made of what it is about: first what is
 * wrong with this thing by its name, then why, then what one can do now. It
 * says what the design says, and no more. */
import type { FindingAbout } from "../shared/identity.js";
import { many } from "../shared/project-sentence.js";

interface Said {
  title: string;
  why: string;
  nextStep: string;
}
type AboutOf<K extends FindingAbout["kind"]> = Extract<
  FindingAbout,
  { kind: K }
>;

/** "a, b and c". */
const listed = (words: readonly string[]) =>
  words.length > 1
    ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`
    : (words[0] ?? "");

const inWords = ["two", "three", "four", "five"];
function repeatedCall({
  calls,
  places,
  loop,
  atMost,
  isSame,
}: AboutOf<"repeated-call">): Said {
  const one = places === 1;
  const most =
    atMost === undefined
      ? ""
      : `, up to ${many(atMost, "time", "times")}${one ? "" : " in all"}`;
  const where = !one
    ? `in ${inWords[places - 2] ?? places.toLocaleString("en")} places in the same words`
    : loop?.eachRound
      ? "again each time round"
      : "in a loop";
  return {
    title: `${calls} is asked for ${where}${most}`,
    why: isSame
      ? "It is given the same each time, and the design says that the answer to the same stays the same."
      : "The check does not know whether its answers can differ.",
    nextStep: isSame
      ? one
        ? "Ask once, outside of the loop, and keep the answer."
        : "Where more than one of them is reached, ask once and keep the answer."
      : "Look whether one answer would do.",
  };
}

/** With more the title would be a table. */
const mostValues = 3;
function brokenRule(
  { rule, isShortest, then }: AboutOf<"broken-rule">,
  events: readonly string[],
): Said {
  const last = events.at(-1);
  const values = then
    .slice(0, mostValues)
    .map(
      ({ name, value }) =>
        `${name} is ${value === true ? "yes" : value === false ? "no" : value}`,
    );
  const state = values.length ? `, ${listed(values)}` : "";
  return {
    title: `${rule} can be broken: ${last === undefined ? "at the start" : `after ${last}`}${state}`,
    why:
      last === undefined
        ? "It is so before anything has happened."
        : `${isShortest ? "The shortest way there" : "One way there"} has ${many(events.length, "step", "steps")}: ${listed(events)}.`,
    nextStep:
      "Go through it step by step. Then change what happens, or the rule, where it does not say what you mean.",
  };
}

function notTried({ name, because }: AboutOf<"not-tried">): Said {
  const title = `${name} cannot be tried out yet`;
  if ("operation" in because)
    return {
      title,
      why: `It uses ${because.operation}, which works outside of the design, and nothing says what can happen meanwhile.`,
      nextStep: `If nothing can happen meanwhile, write atomic at ${because.operation}. Else describe what can, with a protocol.`,
    };
  return {
    title,
    why: `${because.reason.replace(/\.$/, "")}.`,
    nextStep: "Mend that, then try it out.",
  };
}

function stopsAt({ name, statement }: AboutOf<"stops-at">): Said {
  return statement === "unknown"
    ? {
        title: `Where ${name} comes to what is still to decide, trying it out stops`,
        why: "Nobody has said yet what happens there.",
        nextStep: "Decide it, then try it out.",
      }
    : {
        title: `Where ${name} comes to ${statement}, trying it out stops`,
        why: `Trying a design out cannot do ${statement} yet.`,
        nextStep: "Look at this step yourself.",
      };
}

/** `path` is the finding's: the steps that lead there. */
export function saidOfAbout(
  about: FindingAbout,
  path: readonly string[],
): Said {
  switch (about.kind) {
    case "repeated-call":
      return repeatedCall(about);
    case "broken-rule":
      return brokenRule(about, path);
    case "not-tried":
      return notTried(about);
    case "stops-at":
      return stopsAt(about);
  }
}
