// SPDX-License-Identifier: MIT
// Where in its text a declaration has its name. The index has only where it
// begins and ends, and before the name there may be a good deal: a decorator or
// an attribute, a receiver, type parameters. The rules are those that the
// languages share, and none of any one of them.

const letter = /[\p{L}\p{N}_$]/u;
const isLetter = (one: string | undefined) => !!one && letter.test(one);

/** What opens a text, a comment or a bracket, or closes one: all else is passed
 * over at once. */
const openers = /["'`([{)\]}]|\/[/*]/g;

/** The end of the text in quotes that begins at `at`, or null where the sign
 * opens none, as before a lifetime (`&'a str`). */
function endOfQuoted(text: string, at: number, end: number): number | null {
  const quote = text[at]!;
  let to = at + 1;
  for (; to < end && text[to] !== quote; to++) {
    if (text[to] === "\\") to++;
    // Only this one goes on over a line's end.
    else if (text[to] === "\n" && quote !== "`") return null;
  }
  if (to >= end) return null;
  // `'a, 'b`: what would close it begins the next.
  return quote === "'" && to > at + 2 && isLetter(text[to + 1]) ? null : to + 1;
}

/** The place of `name` between `start` and `end`: the first outside of quotes,
 * comments and brackets where it stands by itself, and is not what decorates
 * (`@name`); else, as of a name in quotes, the first where it stands by itself.
 * Null where there is none. */
export function placeOfName(
  text: string,
  { start, end, name }: { start: number; end: number; name: string },
): number | null {
  if (!name) return null;
  /** The next place where it stands by itself. */
  const next = (from: number) => {
    for (
      let at = text.indexOf(name, from);
      at >= 0 && at + name.length <= end;
      at = text.indexOf(name, at + 1)
    )
      if (!isLetter(text[at - 1]) && !isLetter(text[at + name.length]))
        return at;
    return null;
  };
  const first = next(start);
  let depth = 0,
    at = start;
  for (let place = first; place !== null; ) {
    openers.lastIndex = at;
    const opener = openers.exec(text)?.index ?? end;
    if (place < opener) {
      if (!depth && text[place - 1] !== "@") return place;
      place = next(place + 1);
      continue;
    }
    if (opener >= end) break;
    const sign = text[opener]!;
    at = opener + 1;
    if (sign === "/") {
      const isLine = text[at] === "/",
        close = text.indexOf(isLine ? "\n" : "*/", at + 1);
      if (close < 0) break;
      at = close + (isLine ? 1 : 2);
    } else if ("\"'`".includes(sign)) at = endOfQuoted(text, opener, end) ?? at;
    else depth = "([{".includes(sign) ? depth + 1 : Math.max(0, depth - 1);
    if (place < at) place = next(at);
  }
  return first;
}
