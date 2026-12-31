// SPDX-License-Identifier: MIT
import { firstSentence } from "../shared/opening.js";

const most = 200;
/** What a design says of itself: the first sentence of the comment it begins
 * with. Lines without words and those that name a licence say nothing of it.
 * None where it begins with a declaration. */
export function aboutDesign(source: string): string | undefined {
  const said: string[] = [];
  let at = source.startsWith("\uFEFF") ? 1 : 0;
  while (at < source.length) {
    const stop = source.indexOf("\n", at),
      end = stop < 0 ? source.length : stop,
      line = source.slice(at, end).trim();
    at = end + 1;
    if (line && !line.startsWith("//")) break;
    const words = line.replace(/^\/+/, "").trim();
    if (/\p{L}/u.test(words) && !/^SPDX-[\w-]+:/.test(words)) said.push(words);
    else if (said.length) break;
  }
  if (!said.length) return undefined;
  const sentence = firstSentence(said.join(" "));
  return sentence.length > most
    ? sentence.slice(0, most).replace(/\s+\S*$/, "") + " …"
    : sentence;
}
