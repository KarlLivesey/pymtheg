// SPDX-License-Identifier: MIT
/** What a finding says to a person, made of what it is about: first what is
 * wrong with this thing by its name, then why, then what one can do now. It
 * says what the design says, and no more. */
import type { Finding, FindingAbout } from "../shared/identity.js";
import { capital, many } from "../shared/project-sentence.js";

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
export const listed = (words: readonly string[]) =>
  words.length > 1
    ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`
    : (words[0] ?? "");

const inWords = ["two", "three", "four", "five"];
function repeatedCall({
  calls,
  places,
  isSame,
}: AboutOf<"repeated-call">): Said {
  return {
    title: `${calls} is asked for ${places === 1 ? "in a loop" : `in ${inWords[places - 2] ?? places.toLocaleString("en")} places in the same words`}`,
    why: isSame
      ? "It is given the same each time, and the design says that the same input always gets the same answer."
      : "The check does not know whether its answers can differ.",
    nextStep: "Look whether one answer would do.",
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

/** "a Nat", "an Int". */
const one = (type: string) =>
  `${/^([AEIO]|U(?!ni|s))/.test(type) ? "an" : "a"} ${type}`;

/** "a, b or c". */
const either = (words: readonly string[]) =>
  words.length > 1
    ? `${words.slice(0, -1).join(", ")} or ${words.at(-1)}`
    : (words[0] ?? "");

function leftOpen({
  name,
  resource,
  within,
  inResult,
  isSome,
  states,
  settled,
  at,
}: AboutOf<"left-open">): Said {
  const where = {
    return: `when ${within} gives back ${at.gives ?? "its result"}`,
    error: `when ${within} hands an error on`,
    cancel: `when ${within} is cancelled`,
    end: `at the end of ${within}`,
    block: `at the end of the steps in ${within} that have it`,
    round: `at the end of a round of the loop in ${within}`,
  }[at.exit];
  const settle = `${either(settled)} or handed on`;
  return {
    title: `${isSome ? `${capital(one(resource))} in ${name}` : inResult ? `The ${resource} in ${name}` : name} may still be ${either(states)}`,
    why: `${
      isSome
        ? `Each ${resource} in ${name} should be ${settle} ${where}.`
        : `${name} ${inResult ? "can hold" : "is"} ${one(resource)}: ${where}, it should be ${settle}.`
    } The check cannot be sure of that.`,
    nextStep: `On each way that still has it, bring it to ${either(settled)}, or hand it on to somebody who does.`,
  };
}

function thrownAway({
  calls,
  resource,
  isSome,
  inResult,
  settled,
}: AboutOf<"thrown-away">): Said {
  const it = isSome
    ? `each ${resource} in it`
    : inResult
      ? `the ${resource} in it`
      : "it";
  return {
    title: `What ${calls} gives back is not kept`,
    why: `It has no name here, and so no step can bring ${it} to ${either(settled)}.`,
    nextStep: `Keep it under a name, and bring ${it} to ${either(settled)}.`,
  };
}

/** "3", "30s": a number, and nothing that depends on what is given. */
const isPlain = (count: string) => /^\d+[a-z]*$/.test(count);
const overBudget = ({
  name,
  metric,
  allowed,
  work,
}: AboutOf<"over-budget">): Said => ({
  title:
    metric === "time"
      ? `${name} may take longer than the ${allowed} it is allowed`
      : `${name} may need more than the ${allowed} ${metric} it is allowed`,
  why:
    isPlain(work) && isPlain(allowed)
      ? `The check counts up to ${work}, which is more than ${allowed}.`
      : `The check counts ${work}, and cannot be sure that this stays within ${allowed}.`,
  nextStep: `${metric === "time" ? "Take less time" : "Do less"}, or give it a larger budget.`,
});

const undecided = ({ what }: AboutOf<"undecided">): Said => ({
  title: what ? `Still to decide: ${what}` : "Still to decide",
  why: "Until then the check cannot prove what rests on it.",
  nextStep: "Decide it, and write there what happens.",
});

const wrongType = ({
  wanted,
  got,
  isSubtraction,
}: AboutOf<"wrong-type">): Said =>
  isSubtraction
    ? {
        title: `Here ${one(wanted)} is needed, and a subtraction gives ${one(got)}`,
        why: `${capital(one(wanted))} is a whole number that is never below zero. A subtraction can go below zero, and the check cannot be sure that this one never does.`,
        nextStep: `If it can go below zero, change ${wanted} to ${got} where it is declared, and keep its range if it has one.`,
      }
    : {
        title: `Here ${one(wanted)} is needed, and this is ${one(got)}`,
        why: "What is handed over and what is asked for do not agree.",
        nextStep: `Give it ${one(wanted)}, or ask for ${one(got)} there, whichever you mean.`,
      };

const outOfRange = ({
  value,
  range,
  from,
  to,
}: AboutOf<"out-of-range">): Said => ({
  title: `${value} is no ${range}: that goes from ${from} to ${to}`,
  why: `${capital(one(range))} is always one of those.`,
  nextStep: `Choose one between ${from} and ${to}, or widen ${range}.`,
});

/** "Lines 9 to 12", "Line 9". */
export const linesFrom = (from: number, to: number) =>
  from === to ? `Line ${from}` : `Lines ${from} to ${to}`;
/** What stopped the reader: the sign that is missing, or its own message. */
export const stoppedBy = (missing: string | undefined, message: string) =>
  missing ?? message.replace(/\.$/, "");
function notRead(
  { from, to, missing }: AboutOf<"not-read">,
  message: string,
): Said {
  const wasNot = from === to ? "was not" : "were not";
  return {
    title: capital(stoppedBy(missing, message)),
    why: `${linesFrom(from, to)} cannot be read, and ${wasNot} checked. Nothing else in this file counts as proven until this is put right.`,
    nextStep: "Put this right first.",
  };
}

/** Of the finding's steps, those that lead there. */
export function saidOfAbout(
  about: FindingAbout,
  { path, message }: Pick<Finding, "path" | "message">,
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
    case "left-open":
      return leftOpen(about);
    case "thrown-away":
      return thrownAway(about);
    case "over-budget":
      return overBudget(about);
    case "undecided":
      return undecided(about);
    case "wrong-type":
      return wrongType(about);
    case "out-of-range":
      return outOfRange(about);
    case "not-read":
      return notRead(about, message);
  }
}
