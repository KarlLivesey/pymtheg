// SPDX-License-Identifier: MIT
/** Where something is written into a design, and how lines are written there:
 * nothing else of the text is another one after it. Every edit that somebody
 * makes without typing it asks here for the indent and the line ending. */
export interface Place {
  start: number;
  end: number;
  put: string;
}

/** `step` is what one level is set in by, where that is known. */
export function placesIn(text: string, step = stepOf(text)) {
  /** As the line of `at` ends, or else the one before it: a file can have
   * both ways. */
  const newLineAt = (at: number): string => {
    const next = text.indexOf("\n", at),
      end = next < 0 ? text.lastIndexOf("\n", at - 1) : next;
    return text[end - 1] === "\r" ? "\r\n" : "\n";
  };
  /** What stands before `at` in its line, if that is only space. */
  const indentAt = (at: number): string | undefined =>
    /(?:^|\n)([ \t]*)$/.exec(text.slice(0, at))?.[1];
  /** What the line of `at` begins with. */
  const lineIndent = (at: number): string =>
    /^[ \t]*/.exec(text.slice(text.lastIndexOf("\n", at - 1) + 1, at))![0];
  /** The end of what ends at `end`, with a note behind it in its line. */
  const withNote = (end: number): number =>
    end + /^(?:[ \t]*\/\/[^\r\n]*)?/.exec(text.slice(end))![0].length;
  const isLastInLine = (end: number) =>
    /^[ \t]*(?:\r?\n|$)/.test(text.slice(end));
  /** `source` has two spaces for each level. Beside others in a line it is one
   * line as well. */
  const lines = (source: string, indent: string, at: number): string =>
    source
      .split("\n")
      .map((line, i) => {
        const [, levels, words] = /^((?: {2})*)(.*)$/.exec(line)!;
        return (i ? indent : "") + step.repeat(levels!.length / 2) + words!;
      })
      .join(newLineAt(at));
  const inLine = (source: string): string =>
    source
      .split("\n")
      .map((line) => line.trim())
      .join(" ");
  return {
    newLineAt,
    step,
    lines,
    indentAt,
    lineIndent,
    withNote,
    /** In place of what stands there. */
    instead: (start: number, end: number, source: string): Place => {
      const own = indentAt(start);
      return {
        start,
        end,
        put: own === undefined ? inLine(source) : lines(source, own, start),
      };
    },
    /** After what ends at `end`. A note at the end of that line stays there. */
    after: (end: number, indent: string, source: string): Place => {
      const at = withNote(end);
      return isLastInLine(at)
        ? {
            start: at,
            end: at,
            put: newLineAt(at) + indent + lines(source, indent, at),
          }
        : { start: end, end, put: ` ${inLine(source)}` };
    },
    /** As the last thing before the bracket that ends at `end`. */
    beforeEnd: (end: number, indent: string, source: string): Place => {
      const at = end - 1,
        own = indentAt(at),
        start = own === undefined ? at : at - own.length;
      return {
        start,
        end: start,
        put:
          own === undefined
            ? `${/\s/.test(text[at - 1] ?? "") ? "" : " "}${inLine(source)} `
            : indent + lines(source, indent, start - 1) + newLineAt(start - 1),
      };
    },
    /** The first thing between brackets with nothing between them. */
    between: (start: number, end: number, source: string): Place => {
      const outer = lineIndent(start),
        indent = outer + step;
      return {
        start: start + 1,
        end: end - 1,
        put:
          newLineAt(end) +
          indent +
          lines(source, indent, end) +
          newLineAt(end) +
          outer,
      };
    },
    /** Nothing any more: with its line, where it had one to itself. */
    without: (start: number, end: number): Place => {
      const own = indentAt(start);
      if (own !== undefined && isLastInLine(end)) {
        const next = text.indexOf("\n", end);
        return {
          start: start - own.length,
          end: next < 0 ? text.length : next + 1,
          put: "",
        };
      }
      const gap = /^[ \t]*/.exec(text.slice(end))![0].length;
      return { start, end: end + gap, put: "" };
    },
  };
}
/** What the first line that is set in is set in by. */
const stepOf = (text: string) => /\n([ \t]+)[^\s]/.exec(text)?.[1] ?? "  ";
/** What is written in each part, read by itself: words, signs and notes. */
const written = (...parts: string[]) =>
  JSON.stringify(
    parts.flatMap((part) =>
      (part.match(/\/\/[^\n]*|"(?:\\[^]|[^"\\])*"?|\w+|\S/g) ?? []).map((one) =>
        one.trimEnd(),
      ),
    ),
  );
/** The text with it. All that stood there before and after is still written
 * there, and so is each of the `parts` that are put in: a step that would end
 * up in a note, or a word that two others would make, is refused. */
export function putInto(
  text: string,
  { start, end, put }: Place,
  parts: readonly string[] = [put],
): string {
  const before = text.slice(0, start),
    after = text.slice(end),
    now = before + put + after;
  if (
    written(text) !== written(before, text.slice(start, end), after) ||
    written(now) !== written(before, ...parts, after)
  )
    throw Error(
      "This cannot be done here without changing what stands beside it. Do it in the text.",
    );
  return now;
}
