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
  /** Those that are to be told. */
  news: readonly string[];
}

function after(before: Known | null, page: QuestionsPage): Known {
  const yours = page.yours ?? [];
  const said = new Map(yours.map((one) => [one.question, one.said]));
  // What waited already is no news, nor is it for somebody else.
  if (!before || before.page.readAs !== page.readAs)
    return { page, said, news: [] };
  const news = [
    ...before.news.filter((question) => said.has(question)),
    ...yours
      .filter(
        ({ question, said: now, byYou }) =>
          !byYou && before.said.get(question) !== now,
      )
      .map(({ question }) => question),
  ];
  return { page, said, news: [...new Set(news)] };
}

export function useNewWaiting(
  page: QuestionsPage | null,
  /** What waits is on the screen: it is seen there. */
  isSeen: boolean,
): { news: readonly News[]; forget: () => void } {
  const [known, setKnown] = useState<Known | null>(null);
  if (page && page !== known?.page) setKnown(after(known, page));
  else if (known?.news.length && isSeen) setKnown({ ...known, news: [] });
  return {
    news: (known?.news ?? []).map((question) => ({
      question,
      said: known!.said.get(question)!,
    })),
    forget: () => setKnown((now) => now && { ...now, news: [] }),
  };
}
