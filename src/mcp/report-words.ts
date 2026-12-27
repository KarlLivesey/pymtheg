// SPDX-License-Identifier: MIT
/** How an agent is told to report on its work: the one text of it. The
 * description of plan_versions and pymtheg://plan/guide both take it. It was
 * tried on agents that knew nothing else, and is worth trying again before it
 * is changed: "give no numbers" alone turned a measured time into praise. */
export const reportExample =
  '{"action":"write-report","by":"Claude","sentence":"The station has sent nothing since the new radio went in; its readings are safe on the card.","inWork":[{"words":"The new radio joins the network but loses it after a minute; on branch new-radio, not merged","about":["R4","src/radio.c"]}],"stuck":[{"words":"The antenna: which of the two may be mounted outside","about":["Q2"]}]}';
export const reportWhen =
  'Write one by yourself at the end of a piece of work in which something was built, broke, got stuck or was decided. Not after each step, not to say that you begin, and not when nothing changed since your last one. It is for a person who was away and has half a minute, and who will not read this chat: what matters tomorrow belongs in it. They see it under "report", above what is counted.';
export const reportFields = {
  sentence:
    "one sentence, at most 200 characters: how things stand now for whoever uses the project, as it is, good or bad. No numbers in it: Pymtheg counts records, changes and days itself and shows them below. They read it elsewhere: name a branch, never say this one",
  line: "words, at most 200 characters, what it is for whoever uses the project; a number only if you measured it, with what you measured. about: the records, questions, feedback or files it speaks of (R4, Q2, F-7K3M, src/pay.ts); each is held against the plan on its own. Twelve lines in all at most; leave out a list that has nothing",
  done: "only what is there now. The person sees beside it what the plan says",
  inWork:
    "begun and not finished. Say where it lies if nobody else can see it yet: uncommitted, on a branch; name the branch",
  stuck:
    "one line for each thing that is waited for, not what the plan knows already. If a person is to decide, ask it first (questions, action ask) and name that question",
  next: "what you would do next, if the plan does not say so",
  asItIs:
    "true to keep a report although something in done does not fit the plan; only after you were told so",
} as const;
/** The same for the guide. */
export const reportGuide = () =>
  [
    `\`${reportExample}\``,
    "",
    reportWhen,
    "",
    ...Object.entries(reportFields).map(
      ([name, means]) =>
        `- ${name === "line" ? "a line" : `\`${name}\``}: ${means}.`,
    ),
  ].join("\n");
/** The line of docs/plan-guide.md in whose place it stands. */
export const reportGuideMark = "<!-- write-report -->";
