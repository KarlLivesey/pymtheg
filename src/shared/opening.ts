// SPDX-License-Identifier: MIT
// What a text says first, in its own words.

/** The first sentence, or all of it where it has no end. A full stop after a
 * single letter ("e.g.") or before a small one ends none. */
export function firstSentence(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const end =
    /^.*?(?:[。！？]|(?:[!?]|(?<!(?:^|[^\p{L}\p{N}])\p{L})\.)(?=\s+[^\s\p{Ll}]|$))/u;
  return end.exec(flat)?.[0] ?? flat;
}

/** What stands before the words of an item or a quote. */
const marked = /^(>\s*|[-*+]\s+|\d+[.)]\s+)/;

/** The line of a Markdown document that has what was found from `at` to `end`:
 * a heading without its signs, a row of a table by its cells. None where the
 * signs can mean something else: in code, or over more than one line. */
export function lineFound(
  text: string,
  at: number,
  end: number,
  most = 300,
): string | undefined {
  const begin = text.lastIndexOf("\n", at - 1) + 1,
    next = text.indexOf("\n", at),
    stop = next < 0 ? text.length : next;
  if (end > stop) return undefined;
  const fences = text.slice(0, stop).match(/^\s*(```|~~~)/gm)?.length ?? 0;
  const written = text.slice(begin, stop);
  if (fences % 2 || /^( {4}|\t|\s*(```|~~~|<))/.test(written)) return undefined;
  const line = written.trim();
  if (/^[|\s:=-]*$/.test(line)) return undefined;
  const said = line.startsWith("|")
    ? line
        .split(/(?<!\\)\|/)
        .map((cell) => cell.trim())
        .filter(Boolean)
        .join(" · ")
    : line.replace(/^#{1,6}\s+/, "").replace(marked, "");
  // Of a long one the part that has it, from the beginning of a word.
  const found = said.indexOf(text.slice(at, end)),
    from = found < 100 ? 0 : said.indexOf(" ", found - 80) + 1;
  return (from ? "…" : "") + said.slice(from, from + most);
}
