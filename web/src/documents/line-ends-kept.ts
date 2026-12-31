// SPDX-License-Identifier: MIT
/** What a text field says of a text it was given, with the line ends that the
 * text had: a field knows LF alone. `before` is the text as it was opened, so
 * that what is taken back in the field has them again. A line keeps its own, whatever is written in it;
 * a new one ends as the one before it, or as the one after it. */
export function withLineEndsOf(before: string, now: string): string {
  const ends = before.match(/\r\n?|\n/g) ?? [],
    first = ends[0];
  if (first === undefined || ends.every((end) => end === "\n")) return now;
  if (ends.every((end) => end === first)) return now.replaceAll("\n", first);
  const was = before.split(/\r\n?|\n/),
    is = now.split("\n"),
    most = Math.min(was.length, is.length);
  let top = 0,
    below = 0;
  while (top < most && was[top] === is[top]) top++;
  while (
    below < most - top &&
    was[was.length - 1 - below] === is[is.length - 1 - below]
  )
    below++;
  const moved = was.length - is.length;
  return is
    .map((line, at) => {
      if (at === is.length - 1) return line;
      const own =
        at >= is.length - below
          ? ends[at + moved]
          : at < was.length - below
            ? ends[at]
            : undefined;
      return line + (own ?? ends[top - 1] ?? ends[top] ?? first);
    })
    .join("");
}
