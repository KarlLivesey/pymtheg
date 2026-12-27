// SPDX-License-Identifier: MIT
// What has come to wait for whoever is here since they came: a question, a
// reply, a word that something is resolved. It is told by what waited at the
// last read, not by the clock: what others wrote yesterday can come in today.
import { useState } from "react";
import type { QuestionsPage } from "../../../src/studio/questions-protocol";

/** A question there is something new of, and what was last said to it. */
export interface News {
  question: string;
  said: string;
}
interface Known {
  page: QuestionsPage;
  /** What was last said to each that waited. */
  said: ReadonlyMap<string, string>;
  /** All of it that was here before: nothing is told twice. */
  seen: ReadonlySet<string>;
  /** Those that are to be told. */
  news: readonly string[];
}

function after(before: Known | null, page: QuestionsPage): Known {
  const yours = page.yours ?? [];
  const said = new Map(yours.map((one) => [one.question, one.said]));
  // What waited already is no news, nor is it for somebody else.
  if (!before || before.page.readAs !== page.readAs)
    return { page, said, seen: new Set(said.values()), news: [] };
  // What they have said something to themselves, they have seen.
  const own = new Set(yours.flatMap((one) => (one.byYou ? one.question : [])));
  const news = [
    ...before.news.filter(
      (question) => said.has(question) && !own.has(question),
    ),
    ...yours
      .filter(({ said: now, byYou }) => !byYou && !before.seen.has(now))
      .map(({ question }) => question),
  ];
  const seen = new Set([...before.seen, ...said.values()]);
  return { page, said, seen, news: [...new Set(news)] };
}

export function useNewWaiting(
  page: QuestionsPage | null,
  /** What waits is on the screen: it is seen there. */
  isSeen: boolean,
): {
  news: readonly News[];
  /** Those were told, as they were then: what was said since is still to be. */
  forget: (told: readonly News[]) => void;
} {
  const [known, setKnown] = useState<Known | null>(null);
  if (page && page !== known?.page) setKnown(after(known, page));
  else if (known?.news.length && isSeen) setKnown({ ...known, news: [] });
  return {
    news: (known?.news ?? []).map((question) => ({
      question,
      said: known!.said.get(question)!,
    })),
    forget: (told) =>
      setKnown((now) => {
        if (!now) return now;
        const isTold = (question: string) =>
          told.some(
            (one) =>
              one.question === question && one.said === now.said.get(question),
          );
        return { ...now, news: now.news.filter((one) => !isTold(one)) };
      }),
  };
}
