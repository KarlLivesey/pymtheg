// SPDX-License-Identifier: MIT
// How much needs attention, in one sentence: what it is, and not only how
// many.
import {
  causeSorts,
  type AttentionCauses,
  type CauseSort,
} from "../../../src/shared/plan-list";
import { capital, few } from "../../../src/shared/project-sentence";

const said: Record<CauseSort, [one: string, more: string]> = {
  undecided: ["has to be decided", "have to be decided"],
  broken: ["does not fit its links", "do not fit their links"],
  differs: ["differs between plan and code", "differ between plan and code"],
  changed: ["changed that others rest on", "changed that others rest on"],
  dropped: [
    "was dropped that others rest on",
    "were dropped that others rest on",
  ],
  other: ["wants a look", "want a look"],
};

const eitherOne: (typeof said)[CauseSort] = [
  "changed or was dropped that others rest on",
  "changed or were dropped that others rest on",
];

/** "Three things have to be decided, five differ between plan and code and
 * one changed that others rest on." None where there is nothing. */
export function attentionInWords(counts: AttentionCauses["counts"]) {
  const { changed = 0, dropped = 0 } = counts;
  const both = changed && dropped ? changed + dropped : 0;
  const parts = causeSorts.flatMap((sort) => {
    // To whoever rests on it the one is as the other: they are told together.
    if (both && sort === "dropped") return [];
    const together = both && sort === "changed";
    const n = together ? both : counts[sort];
    return n ? [{ n, words: together ? eitherOne : said[sort] }] : [];
  });
  const clauses = parts.map(({ n, words: [one, more] }, i) =>
    i ? few(n, one, more) : few(n, `thing ${one}`, `things ${more}`),
  );
  const last = clauses.pop();
  if (!last) return "";
  return `${capital(clauses.length ? `${clauses.join(", ")} and ${last}` : last)}.`;
}
