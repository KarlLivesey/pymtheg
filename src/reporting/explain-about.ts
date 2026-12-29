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

function repeatedCall({
  calls,
  places,
  loop,
  isSame,
}: AboutOf<"repeated-call">): Said {
  if (!loop)
    return {
      title: `${calls} is asked for ${places === 2 ? "twice" : `${places.toLocaleString("en")} times`} with the same input`,
      why: isSame
        ? "Nothing changes between, and the design says that the answer stays the same."
        : "Something can change between, so each of them may be needed.",
      nextStep: isSame
        ? "Ask once and keep the answer."
        : "Look whether the first answer still holds at the second.",
    };
  const most =
    loop.atMost === undefined
      ? ""
      : `, up to ${many(loop.atMost, "time", "times")}`;
  return {
    title: `${calls} is asked for again each time round${most}`,
    why: isSame
      ? "What it is given does not change from round to round, and the design says that the answer stays the same."
      : "What it is given, or what it answers, can change from round to round.",
    nextStep: isSame
      ? "Ask once before the loop and keep the answer."
      : "Look whether each round needs an answer of its own.",
  };
}

/** With more the title would be a table. */
const mostValues = 3;
function brokenRule({
  rule,
  events,
  isShortest,
  then,
}: AboutOf<"broken-rule">): Said {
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
  if ("reason" in because)
    return {
      title,
      why: `${because.reason.replace(/\.$/, "")}.`,
      nextStep: "Mend that, then try it out.",
    };
  return because.statement === "unknown"
    ? {
        title,
        why: "Something in it is still to decide.",
        nextStep: "Decide it, then try it out.",
      }
    : {
        title,
        why: `It has a step that cannot be tried out yet: ${because.statement}.`,
        nextStep: "All else in it is checked. Look at this step yourself.",
      };
}

export function saidOfAbout(about: FindingAbout): Said {
  switch (about.kind) {
    case "repeated-call":
      return repeatedCall(about);
    case "broken-rule":
      return brokenRule(about);
    case "not-tried":
      return notTried(about);
  }
}
