// SPDX-License-Identifier: MIT
// What waits for whoever is here, for every place that says so: the rail, the
// plan's views and Home. It is read once for all of them.
import { useState } from "react";
import type { QuestionsPage } from "../../../src/studio/questions-protocol";
import { useRead, type Read } from "../home/useRead";
import { asYou, useYourName } from "./your-name";

/** The one that is answered on Home, and those named below it. */
const shown = 4;

export interface QuestionsWaiting {
  list: Read<QuestionsPage>;
  count: number;
  /** The part of a request that says who looks. */
  as: string;
  /** Another number whenever it was read again. */
  round: number;
  readAgain: () => void;
}
export function useQuestionsWaiting(
  /** Another number whenever the plan changed. */
  changes: number,
  /** On Home: the first is read with them. */
  isHome: boolean,
): QuestionsWaiting {
  const [again, setAgain] = useState(0);
  const as = asYou(useYourName()),
    round = changes + again;
  const list = useRead<QuestionsPage>(
    `questions?limit=${shown}${isHome ? "&first=1" : ""}${as}`,
    round,
    "questions",
  );
  return {
    list,
    count: list.value?.waitsForYou ?? 0,
    as,
    round,
    readAgain: () => setAgain((n) => n + 1),
  };
}
