// SPDX-License-Identifier: MIT
// What is read beside the list of the talk while nobody has chosen: what waits
// for whoever is here, else the first there is.
import { useEffect, useEffectEvent, useState } from "react";
import type { TalkPage } from "../../../src/studio/questions-protocol";
import { notesOf, useAnswerDraft } from "./answer-drafts";

export function useShownFirst(
  list: TalkPage | null,
  /** One is chosen, or there is no room beside the list. */
  isOff: boolean,
  /** Something is written to it: from then on it is the chosen one. */
  onBegun: (question: string) => void,
): {
  question: string;
  /** It was taken back: the list can still have it. */
  leave: (question: string) => void;
} {
  const [held, setHeld] = useState(""),
    [left, setLeft] = useState("");
  const there = list?.items.filter(({ question }) => question !== left) ?? [];
  // It stays while others come in: also where they push it off this page.
  const isThere =
    !!held &&
    held !== left &&
    (!!list?.nextOffset || there.some(({ question }) => question === held));
  const first = there.find((one) => one.waitsForYou) ?? there[0];
  const question =
    isOff || !list ? "" : isThere ? held : (first?.question ?? "");
  if (question && question !== held) setHeld(question);
  const answer = useAnswerDraft(question),
    notes = useAnswerDraft(notesOf(question));
  const isBegun = !!question && !!(answer ?? notes);
  const begin = useEffectEvent(() => onBegun(question));
  useEffect(() => {
    if (isBegun) begin();
  }, [isBegun, question]);
  return { question, leave: setLeft };
}
