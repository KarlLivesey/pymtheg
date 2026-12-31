// SPDX-License-Identifier: MIT
import { firstSentence } from "../shared/opening.js";

/** Of a longer sentence so much is shown. */
export const aboutLongest = 200;
/** Who has the rights to it and on what terms: nothing of the design. */
const notice = new RegExp(
  [
    "SPDX-[\\w-]+:",
    "(?:copyright\\b|©|\\(c\\)).*(?:\\d{4}|©|\\(c\\)|all rights reserved)",
    "all rights reserved\\b",
    "(?:(?:this|the) [\\w ,'’-]+ (?:is|are) )?(?:dual[- ])?licen[cs]ed under\\b",
    "this source code form is subject to the terms\\b",
    "permission is hereby granted\\b",
  ]
    .join("|")
    .replace(/^/, "^(?:") + ")",
  "i",
);
/** What a design says of itself: the first sentence of the comment it begins
 * with. Lines without words and notices of rights say nothing of it. None
 * where it begins with a declaration. */
export function aboutDesign(source: string): string | undefined {
  let said: string[] = [];
  let at = source.startsWith("\uFEFF") ? 1 : 0;
  while (at < source.length) {
    const stop = source.indexOf("\n", at),
      end = stop < 0 ? source.length : stop,
      line = source.slice(at, end).trim();
    at = end + 1;
    if (line && !line.startsWith("//")) break;
    const words = line.replace(/^\/+/, "").trim();
    if (/\p{L}/u.test(words) && !/^SPDX-[\w-]+:/.test(words)) said.push(words);
    else if (said.length) {
      if (!notice.test(said.join(" "))) break;
      said = [];
    }
  }
  const all = said.join(" ");
  if (!all || notice.test(all)) return undefined;
  const sentence = firstSentence(all);
  return sentence.length > aboutLongest
    ? sentence.slice(0, aboutLongest).replace(/\s+\S*$/, "") + " …"
    : sentence;
}
