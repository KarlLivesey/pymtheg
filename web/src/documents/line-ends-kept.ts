// SPDX-License-Identifier: MIT
/** What a text field says of a text it was given, with the line ends that the
 * text had: a field knows LF alone. `before` is the text as it was opened, so
 * that what is taken back in the field has them again. A line keeps its own,
 * whatever is written in it; a new one ends as the one before it, or as the
 * one after it. */
export function withLineEndsOf(before: string, now: string): string {
  const ends = before.match(/\r\n?|\n/g) ?? [],
    first = ends[0];
  if (first === undefined || ends.every((end) => end === "\n")) return now;
  if (ends.every((end) => end === first)) return now.replaceAll("\n", first);
  const was = before.split(/\r\n?|\n/),
    is = now.split("\n"),
    same = sameLines(was, is);
  // From the end, which of the old ones comes next.
  const next: number[] = [];
  for (let at = is.length - 1, one = was.length; at >= 0; at--)
    next[at] = one = same[at] ?? one;
  let last = -1,
    end: string | undefined;
  return is
    .map((line, at) => {
      if (at === is.length - 1) return line;
      // One between two that stayed is the old one there, written anew.
      const own = same[at] ?? (last + 1 < next[at]! ? last + 1 : undefined);
      if (own !== undefined) last = own;
      end =
        (own === undefined ? undefined : ends[own]) ??
        end ??
        ends[next[at]!] ??
        first;
      return line + end;
    })
    .join("");
}

/** Of each line of `is` which of `was` it is. Found by its words where only one
 * line has them on each side, and from there on to those beside it: a text can
 * be long, and what was changed in it far apart. */
function sameLines(
  was: readonly string[],
  is: readonly string[],
): (number | undefined)[] {
  const same: (number | undefined)[] = Array.from(is, () => undefined);
  const onceIn = (lines: readonly string[]) => {
    const places = new Map<string, number>();
    lines.forEach((line, at) => places.set(line, places.has(line) ? -1 : at));
    return places;
  };
  const old = onceIn(was),
    now = onceIn(is);
  let last = -1;
  /** As far as both go on alike. */
  const goOn = (from: number, at: number, by: 1 | -1) => {
    for (
      let i = from + by, k = at + by;
      k >= 0 &&
      k < is.length &&
      i > (by < 0 ? last : -1) &&
      i < was.length &&
      same[k] === undefined &&
      was[i] === is[k];
      i += by, k += by
    )
      same[k] = i;
  };
  goOn(-1, -1, 1);
  while (same[last + 1] === last + 1) last++;
  is.forEach((line, at) => {
    if (same[at] !== undefined) {
      last = same[at];
      return;
    }
    const from = now.get(line) === at ? (old.get(line) ?? -1) : -1;
    if (from <= last) return;
    same[at] = from;
    goOn(from, at, -1);
    goOn(from, at, 1);
    last = from;
  });
  // The end of both, where it is told by nothing but its place.
  for (
    let i = was.length - 1, k = is.length - 1;
    i > last && k >= 0 && same[k] === undefined && was[i] === is[k];
    i--, k--
  )
    same[k] = i;
  return same;
}
