// SPDX-License-Identifier: MIT
/** What a finding says to a person, made of what it is about: first what is
 * wrong with this thing by its name, then why, then what one can do now. It
 * says what the design says, and no more. */
import type { Finding, FindingAbout } from "../shared/finding.js";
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

/** The same where it stands at the rule itself: how it comes to that, and how
 * it is then. What the rule is called and says, one sees there. */
export function atItsRule({ about, path }: Pick<Finding, "about" | "path">): {
  lead: string;
  rest: string;
} | null {
  if (about?.kind === "never-comes") {
    const { why } = neverComes(about, path);
    // Of one for each of several it is said which.
    const which = about.rule.includes("(") ? about.rule : "It";
    return { lead: `${which} may never come.`, rest: why };
  }
  if (about?.kind !== "broken-rule") return null;
  const [first, ...others] = about.then
    .slice(0, mostValues)
    .map(({ name, value }) => ({
      name,
      is: value === true ? "yes" : value === false ? "no" : value,
    }));
  const isThen = first
    ? `${[
        `${first.name} is ${first.is} then`,
        ...others.map(({ name, is }) => `${name} is ${is}`),
      ].join(others.length > 1 ? ", " : ", and ")}.`
    : "";
  return {
    lead: path.length
      ? `Broken after ${path.length === 1 ? "one step" : many(path.length, "step", "steps")}: ${listed(path)}.`
      : "Broken at the start.",
    rest: isThen,
  };
}

function neverComes(
  { rule, repeats }: AboutOf<"never-comes">,
  events: readonly string[],
): Said {
  const last = events.at(-1);
  return repeats === undefined
    ? {
        title: `${rule} may never come`,
        why: `${last === undefined ? "At the start" : `After ${last}`} nothing more can happen, and it has not come.`,
        nextStep:
          "Go through it step by step. Then let something happen there that brings it, or change the rule.",
      }
    : {
        title: `${rule} can be put off for ever`,
        why: `${repeats === 1 ? `${last} can come again and again` : `The same ${repeats} steps can come again and again`} without it.`,
        nextStep:
          "Go through it step by step. Then let something bring it about that is sure to happen in the end (fair event), or change the rule.",
      };
}

const neverAsked = ({ rule }: AboutOf<"never-asked">): Said => ({
  title: `${rule} was never tried: what it waits for never came up`,
  why: "It is so in none of the states that can be reached. That is no pass: nothing is known of the rule.",
  nextStep:
    "Look at what the rule waits for, and at what would have to happen for it to come up.",
});

function notTried({ name, because }: AboutOf<"not-tried">): Said {
  // What was derived rests on none of this.
  const holds =
    "What the check found without trying it out holds all the same.";
  const widest = "widest" in because ? because.widest : undefined,
    wide = widest
      ? `${widest.name} alone has ${widest.values.toLocaleString("en")} values to try. `
      : "";
  if ("states" in because)
    return {
      title: `${name} is too large to be tried out`,
      why: `It can be in more than ${because.states.toLocaleString("en")} states, and the check goes through all of them or none. ${wide}${holds}`,
      nextStep: widest
        ? `Choose fewer or smaller values of ${widest.name} to try it with.`
        : because.hasLoops
          ? "Let its loops go round less often, or try out a part of it."
          : "Try out a part of it.",
    };
  if ("things" in because) {
    const { things, of, isGivenBack } = because;
    return {
      title: `${name} is too large to be tried out`,
      why: `The check would have to put together more than ${things.toLocaleString("en")} different things for ${isGivenBack ? `what ${of} gives back` : of}, before it looks at any condition. ${holds}`,
      nextStep: `Give some examples of ${isGivenBack ? `what ${of} gives back` : of} to try it with.`,
    };
  }
  if ("inputs" in because)
    return {
      title: `${name} has too many inputs to be tried out`,
      why: `There are more than ${because.inputs.toLocaleString("en")} ways to put them together. ${wide}${holds}`,
      nextStep: `Choose ${widest ? `fewer or smaller values of ${widest.name}` : "fewer or smaller inputs"} to try it with.`,
    };
  if ("isUnsettled" in because)
    return {
      title: `${name} cannot be tried out before it is settled`,
      why: "Something it is made of is wrong, or still to decide.",
      nextStep: "Settle that first. It is among the findings of a check.",
    };
  const title = `${name} cannot be tried out yet`;
  if ("operation" in because)
    return {
      title,
      why: `It uses ${because.operation}, which works outside of the design, and nothing says what can happen meanwhile. ${holds}`,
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
export const one = (type: string) =>
  `${/^([AEIO]|U(?!ni|s))/.test(type) ? "an" : "a"} ${type}`;

/** "a, b or c". */
export const either = (words: readonly string[]) =>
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
  example,
}: AboutOf<"over-budget">): Said => ({
  title:
    metric === "time"
      ? `${name} may take longer than the ${allowed} it is allowed`
      : `${name} may need more than the ${allowed} ${metric} it is allowed`,
  why: example
    ? `The check counts ${work}. With ${listed(example.inputs.map((one) => `${one.name} = ${one.value}`))} it is ${example.work}${isPlain(allowed) ? "" : `, and ${example.allowed} is allowed`}.`
    : isPlain(work) && isPlain(allowed)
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

const notDeclared = ({ name, near, file }: AboutOf<"not-declared">): Said => ({
  title: `${name} is not declared here${near ? `. ${near} is` : ""}`,
  why: `Nothing that can be used here is called ${name}.`,
  nextStep: `${near ? `Write ${near} if you mean that. Else declare` : "Declare"} ${name}${file ? `, or import ${file}, which has one` : ", or import the file that has it"}.`,
});
const coversOutcome = ({ name, type }: AboutOf<"covers-outcome">): Said => ({
  title: `${name} is what ${one(type)} can be`,
  why: `A value of the same name stands beside it, and nobody can tell which of the two ${name} means.`,
  nextStep: "Give this value another name.",
});
const needsValue = ({ name, type }: AboutOf<"needs-value">): Said => ({
  title: `${name} needs a value here: ${name}(…)`,
  why: `Each ${name} holds ${type ? one(type) : "a value"}.`,
  nextStep: `Write ${name}(…) ${type ? `with ${one(type)} in it` : "with that value in it"}.`,
});
const declaredOften = ({ name, times }: AboutOf<"declared-often">): Said => ({
  title: `${name} is declared ${times} times`,
  why: "It is not clear which of them is meant here.",
  nextStep: "Give each a name of its own, or import only the one you mean.",
});
const notFoundYet = ({ name }: AboutOf<"not-found-yet">): Said => ({
  title: `${name} is not found, and a text that it may be in cannot be read`,
  why: "What is declared in that text is not known until it can be read.",
  nextStep: "Put that text right first.",
});
const notCompared = ({
  name,
  metric,
  allowed,
  work,
  open,
  byType = [],
}: AboutOf<"not-compared">): Said => {
  const isTime = metric === "time",
    most = `${allowed}${isTime ? "" : ` ${metric}`}`;
  return {
    title: open.length
      ? `Nothing says how large ${listed(open)} can be, so the check cannot hold ${name} to ${most}`
      : `The check cannot hold ${name} to ${most}`,
    why: !work
      ? `Something that ${name} does cannot be counted.`
      : !open.length
        ? byType.length
          ? `It counts ${work}, and does not take for a bound what a type says.`
          : `It counts ${work}. The check cannot tell whether that stays within ${allowed} for all inputs that ${name} allows.`
        : open.length === 1 && work === open[0]
          ? `How much it does depends on ${work}.`
          : `It counts ${work}, and nothing says how large that can be.`,
    nextStep: open.length
      ? `Say the most that ${listed(open)} can be, with a bound.`
      : byType.length
        ? `Say it with a bound: ${byType.map(({ name, most }) => `bound ${name} <= ${most}`).join(" ")}.`
        : "Write its work or its budget more simply.",
  };
};
const notInExpression = ({
  name,
  isFlow,
  rule,
  step,
}: AboutOf<"not-in-expression">): Said => ({
  title: rule
    ? `${rule} is a rule, and calls ${name}`
    : `${name} is called inside an expression`,
  why: `${name} is ${isFlow ? "a flow" : "an operation"}. ${rule ? "A rule can only call rules." : "Only a rule can be called there."}`,
  nextStep: rule
    ? `Make ${rule} a flow, or take what ${name} gives as an input.`
    : step
      ? `Put "call ${step} as result;" before this step, and use result here.`
      : `Take ${name} out of here, or say with a rule what is meant.`,
});
const effectNotNamed = ({
  name,
  isRule,
  effect,
  from,
}: AboutOf<"effect-not-named">): Said => ({
  title: isRule
    ? `${name} is a rule, and uses ${effect}`
    : `${name} uses ${effect} and does not say so`,
  why: `${from ? `It has that from ${from}. ` : ""}${isRule ? "A rule has no effects." : "Whoever calls it relies on what its effects say."}`,
  nextStep: isRule
    ? "Take out what causes it, or make a flow of the rule."
    : `Add ${effect} to effects(...) of ${name}, or take out what causes it.`,
});
const fileLeftOut = ({
  file,
  because,
  isPart,
}: AboutOf<"file-left-out">): Said => ({
  title: isPart
    ? `${file} could not be read whole`
    : `${file} was not looked at for who uses this`,
  why: isPart
    ? "What is in the rest of it that uses this is not known."
    : `${because.replace(/\.$/, "")}. If it uses this design, that is not known.`,
  nextStep:
    "Put that right if the file belongs to the design. Else leave it out with sources.exclude in .pymtheg/settings.json.",
});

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
    case "never-comes":
      return neverComes(about, path);
    case "never-asked":
      return neverAsked(about);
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
    case "not-declared":
      return notDeclared(about);
    case "covers-outcome":
      return coversOutcome(about);
    case "needs-value":
      return needsValue(about);
    case "declared-often":
      return declaredOften(about);
    case "not-found-yet":
      return notFoundYet(about);
    case "not-compared":
      return notCompared(about);
    case "not-in-expression":
      return notInExpression(about);
    case "effect-not-named":
      return effectNotNamed(about);
    case "file-left-out":
      return fileLeftOut(about);
    case "not-read":
      return notRead(about, message);
  }
}
