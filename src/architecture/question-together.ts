// SPDX-License-Identifier: MIT
/** The answers to one question as several checkouts know them, as one list. */
import { turnsOf, withFreeIds, type Answer, type Asked } from "./question.js";

/** One answer, wherever it is kept: nobody gives two at one moment. */
export const answerId = ({ at, by }: Pick<Answer, "at" | "by">) =>
  `${at} ${by.is} ${by.name.trim().toLowerCase()}`;

/** `own` with what `others` have besides, in order of time, but one that takes
 * another back right after it. Each list says by number which turn was agreed
 * to or taken back, and by ID which choice was taken, as it knew them: all are
 * made to fit the joined list. `own` itself when the others add nothing, so
 * that a caller can tell. */
export function together(
  asked: Asked,
  own: readonly Answer[],
  others: readonly (readonly Answer[])[],
): readonly Answer[] {
  const held = new Map<string, { turn: Answer; list: readonly Answer[] }>();
  for (const list of [own, ...others])
    for (const turn of list)
      if (!held.has(answerId(turn))) held.set(answerId(turn), { turn, list });
  /** The answer a turn rests on; none where it is the question. */
  const basisOf = (
    { agrees, takesBack = agrees, choice }: Answer,
    list: readonly Answer[],
  ) =>
    takesBack !== undefined
      ? list[takesBack - 1]
      : choice !== undefined
        ? list.find(({ choices }) => choices?.some(({ id }) => id === choice))
        : undefined;
  if ([...held.values()].every(({ list }) => list === own)) return own;
  const joined: Answer[] = [],
    places = new Map<string, number>(),
    renamed = new Map<string, ReadonlyMap<string, string>>();
  /** What sorts it. One taken back must be followed by the turn that does it. */
  const orderOf = ({
    turn,
    list,
  }: {
    turn: Answer;
    list: readonly Answer[];
  }) => {
    const basis = turn.takesBack ? basisOf(turn, list) : undefined;
    return basis ? `${answerId(basis)} ~` : answerId(turn);
  };
  const inOrder = [...held].sort(([, a], [, b]) =>
    orderOf(a) < orderOf(b) ? -1 : 1,
  );
  for (const [id, { turn, list }] of inOrder) {
    const next = { ...turn },
      basis = basisOf(turn, list),
      basisId = basis && answerId(basis);
    if (turn.agrees || turn.takesBack) {
      const place = basisId === undefined ? undefined : places.get(basisId);
      // What it speaks of is not there: it says nothing.
      if (place === undefined) continue;
      if (turn.agrees) next.agrees = place;
      else next.takesBack = place;
    }
    if (turn.choice !== undefined && basisId !== undefined)
      next.choice = renamed.get(basisId)?.get(turn.choice) ?? turn.choice;
    if (turn.choices) {
      // Two offers made apart can have given the same letters.
      const { choices, ids } = withFreeIds(
        turn.choices,
        turnsOf(asked, joined),
      );
      next.choices = choices;
      if (turn.pick)
        next.pick = {
          ...turn.pick,
          choice: ids.get(turn.pick.choice) ?? turn.pick.choice,
        };
      renamed.set(id, ids);
    }
    joined.push(next);
    places.set(id, joined.length);
  }
  return joined;
}
