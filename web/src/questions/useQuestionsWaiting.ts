// SPDX-License-Identifier: MIT
// What waits for whoever is here, for every place that says so: the rail, the
// plan's views and Home. It is read once for all of them.
import { useEffect, useState } from "react";
import type { TalkPage } from "../../../src/studio/questions-protocol";
import { useRead, type Read } from "../home/useRead";
import { asYou, useYourName } from "./your-name";

/** What another worktree asks changes nothing here that would be noticed. */
const readEvery = 60_000;
/** The one that is answered on Home, and those named below it. */
const shown = 4;

export interface QuestionsWaiting {
  list: Read<TalkPage>;
  count: number;
  /** The part of a request that says who looks. */
  as: string;
  /** Another number whenever it was read again. */
  round: number;
  /** Another only when something was said as feedback, or the plan changed. */
  saidRound: string;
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
  // While the page is seen, and once as it is seen again.
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const read = () => setAgain((n) => n + 1);
    const look = () => {
      clearInterval(timer);
      timer = document.hidden ? undefined : setInterval(read, readEvery);
    };
    const changed = () => {
      look();
      if (!document.hidden) read();
    };
    look();
    document.addEventListener("visibilitychange", changed);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", changed);
    };
  }, []);
  const list = useRead<TalkPage>(
    `questions?feedback=1&limit=${shown}${isHome ? "&first=1" : ""}${as}`,
    round,
    "questions",
  );
  return {
    list,
    count: list.value?.waitsForYou ?? 0,
    as,
    round,
    saidRound: `${changes} ${list.value?.saidMark ?? ""}`,
    readAgain: () => setAgain((n) => n + 1),
  };
}
