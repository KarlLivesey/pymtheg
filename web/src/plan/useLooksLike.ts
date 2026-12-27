// SPDX-License-Identifier: MIT
// Records that may be the same as what is being written (likeness.ts), looked
// up while one writes.
import { useEffect, useState } from "react";
import type { Found, FoundRecord } from "../../../src/shared/search-found";
import { readUntilAnswered } from "../api";
import { alikeTo, askedOf } from "./likeness";

const shown = 3,
  asked = 5,
  restMs = 300;
/** Found so often that it was not counted to its end. */
const many = 200;

export function useLooksLike(text: string): FoundRecord[] {
  const [found, setFound] = useState<{
    items: FoundRecord[];
    inNames: ReadonlyMap<string, number>;
  }>();
  const of = askedOf(text, asked).join(" ");
  useEffect(() => {
    if (!of) return;
    const request = new AbortController();
    const timer = setTimeout(() => {
      const words = of.split(" ");
      Promise.all(
        words.map(
          (word) =>
            readUntilAnswered(
              `search?in=records&q=${encodeURIComponent(word)}`,
              request.signal,
            ) as Promise<Found<FoundRecord>>,
        ),
      )
        .then((answers) => {
          if (request.signal.aborted) return;
          setFound({
            items: [
              ...new Map(
                answers
                  .flatMap(({ items }) => items)
                  .map((one) => [one.id, one]),
              ).values(),
            ],
            inNames: new Map(
              answers.map(({ items, more }, i) => [
                words[i]!,
                more
                  ? many
                  : items.filter(({ name }) =>
                      name.toLowerCase().includes(words[i]!),
                    ).length,
              ]),
            ),
          });
        })
        // It is a help, not an answer: without it one goes on writing.
        .catch(() => {});
    }, restMs);
    return () => {
      clearTimeout(timer);
      request.abort();
    };
  }, [of]);
  // What was found stays while the next word is written, as far as it fits.
  return of && found
    ? alikeTo(text, found.items, found.inNames).slice(0, shown)
    : [];
}
