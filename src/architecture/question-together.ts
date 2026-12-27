// SPDX-License-Identifier: MIT
/** Answers given in several checkouts, as one list.
 *
 * In a list an answer speaks of others by number, and chooses by letter. Both
 * belong to that list alone. Given elsewhere, it is kept loose: it names the
 * answer it speaks of, and which of an offer's choices it takes by place. A
 * list is made of them each time it is read. */
import { hash } from "../shared/identity.js";
import {
  conversation,
  turnsOf,
  withFreeIds,
  type Answer,
  type Asked,
  type Choice,
} from "./question.js";

/** An answer that names others by their ID, and none by number or letter. */
export type Loose = Answer & {
  id: string;
  agreesTo?: string | undefined;
  takesOneBack?: string | undefined;
  chooses?: { of: string; place: number } | undefined;
  /** What stood where it was given (`wordingOf`); none where nothing did. */
  over?: string | undefined;
};
/** The question itself, which can offer choices as an answer can. */
const theQuestion = "question";
/** An answer's ID; one given before answers had any is told by who and when. */
export const idOf = ({ id, at, by }: Pick<Answer, "id" | "at" | "by">) =>
  id ?? `${at} ${by.is} ${by.name.trim().toLowerCase()}`;

/** What tells one wording from another. */
export const wordingOf = ({ title, text }: { title: string; text: string }) =>
  hash(JSON.stringify([title, text]));

/** Somebody edited the decision that the answers made. */
export interface Edit {
  /** What stands since, by its wording; none where that is not accepted. */
  stands: string | undefined;
  /** What stood where each answer was given that the plan does not have yet.
   * Of one that is not in it, whoever gives it knows what stands. */
  over: ReadonlyMap<string, string | undefined>;
}
/** What `answers` change of the decision that `known`, the ones the plan has,
 * made there: another turn settles it now, or the turn that did is taken back.
 * An edited decision is changed only by an answer given over it: who answered
 * before could not know of it. With neither, the plan keeps what it says. */
export function decisionAfter(
  asked: Asked,
  known: readonly Answer[],
  answers: readonly Answer[],
  edit: Edit | undefined,
) {
  const has = new Set(known.map(idOf));
  const decided = (list: readonly Answer[]) => {
    const { settled } = conversation(asked, list);
    const given = settled?.isDecision ? list[settled.turn - 1]! : undefined;
    return given && { ...settled!, id: idOf(given), given };
  };
  const was = decided(known),
    is = decided(answers);
  /** Once one was given over the edit, those that follow go on from it. */
  const isGivenOver = ({ stands, over }: Edit) =>
    answers.some((answer, index) => {
      const id = idOf(answer);
      return (
        !has.has(id) &&
        (!over.has(id) || over.get(id) === stands) &&
        decided(answers.slice(0, index + 1))?.id === id
      );
    });
  const isNews = !!is && !has.has(is.id);
  return {
    was,
    is,
    isNew: isNews && (!edit || isGivenOver(edit)),
    isTakenBack:
      !isNews && !!was && was.id !== is?.id && !edit && !was.given.afterEdit,
  };
}

/** An answer of a list on its own. */
export function loosened(
  { agrees, takesBack, choice, ...answer }: Answer,
  turns: readonly Partial<Answer>[],
): Loose {
  const named = (turn: number) =>
    turn === 0 ? theQuestion : idOf(turns[turn] as Answer);
  const loose: Loose = { ...answer, id: idOf(answer) };
  if (agrees !== undefined && turns[agrees]) loose.agreesTo = named(agrees);
  if (takesBack !== undefined && turns[takesBack])
    loose.takesOneBack = named(takesBack);
  const at = turns.findIndex(({ choices }) =>
    choices?.some(({ id }) => id === choice),
  );
  if (choice !== undefined && at >= 0)
    loose.chooses = {
      of: named(at),
      place: turns[at]!.choices!.findIndex(({ id }) => id === choice),
    };
  return loose;
}

/** `known` with what `more` has besides, in order of time, but one that takes
 * another back right after it. Choices keep the letters they have in `known`;
 * an offer that comes to it gets free ones. An answer that speaks of one that
 * is not there is left out: it waits until that one is. `known` itself when
 * nothing comes to it, so that a caller can tell. */
export function together(
  asked: Asked,
  known: readonly Answer[],
  more: readonly Loose[],
): readonly Answer[] {
  const ids = new Set(known.map(idOf)),
    news = new Map(
      more.filter(({ id }) => !ids.has(id)).map((one) => [one.id, one]),
    );
  if (!news.size) return known;
  const turns = turnsOf(asked, known),
    all = new Map(news);
  for (const answer of known) all.set(idOf(answer), loosened(answer, turns));
  const orderOf = (one: Loose) => {
    const { at, id } = all.get(one.takesOneBack ?? "") ?? one;
    return `${at} ${id}${one.takesOneBack ? " ~" : ""}`;
  };
  const inOrder = [...all.values()].sort((a, b) =>
    orderOf(a) < orderOf(b) ? -1 : 1,
  );
  const joined: Answer[] = [],
    places = new Map([[theQuestion, 0]]),
    offered = new Map<string, readonly Choice[]>([
      [theQuestion, asked.choices ?? []],
    ]);
  for (const { agreesTo, takesOneBack, chooses, ...answer } of inOrder) {
    const next: Answer & Pick<Loose, "over"> = answer;
    delete next.over;
    const spokenOf = agreesTo ?? takesOneBack ?? chooses?.of;
    const place = spokenOf === undefined ? 0 : places.get(spokenOf);
    const choice = chooses && offered.get(chooses.of)?.[chooses.place]?.id;
    if (place === undefined || (chooses && choice === undefined)) continue;
    if (agreesTo !== undefined) next.agrees = place;
    if (takesOneBack !== undefined) next.takesBack = place;
    if (choice !== undefined) next.choice = choice;
    if (next.choices && news.has(answer.id)) {
      const free = withFreeIds(next.choices, [...turns, ...joined]);
      next.choices = free.choices;
      if (next.pick)
        next.pick = {
          ...next.pick,
          choice: free.ids.get(next.pick.choice) ?? next.pick.choice,
        };
    }
    joined.push(next);
    places.set(answer.id, joined.length);
    if (next.choices) offered.set(answer.id, next.choices);
  }
  return joined.some(({ id }) => id !== undefined && news.has(id))
    ? joined
    : known;
}
