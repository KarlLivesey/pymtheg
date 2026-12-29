// SPDX-License-Identifier: MIT
/** Line starts of a text (LF lines, as editors count them). */
export function lineStarts(text: string): number[] {
  const starts = [0];
  extendLineStarts(text, starts, text.length);
  return starts;
}

/** Include the line following offset, or return true if we reached EOF. */
export function extendLineStarts(
  text: string,
  starts: number[],
  offset: number,
): boolean {
  let start = starts[starts.length - 1]!;
  while (start <= offset) {
    const newline = text.indexOf("\n", start);
    if (newline < 0) return true;
    start = newline + 1;
    starts.push(start);
  }
  return false;
}

export function lineOf(starts: number[], offset: number): number {
  let low = 0,
    high = starts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (starts[mid]! <= offset) low = mid;
    else high = mid - 1;
  }
  return low + 1;
}

function lineAt(text: string, start: number) {
  if (start > text.length) return;
  const newline = text.indexOf("\n", start);
  if (newline < 0) return { start, end: text.length, next: text.length + 1 };
  const end = text[newline - 1] === "\r" ? newline - 1 : newline;
  return { start, end, next: newline + 1 };
}

/** Find one requested line without building a line index for the whole
 * document. When it is past EOF, report the last available line. */
export function lineByNumber(text: string, wanted: number) {
  let start = 0;
  for (let line = 1; line < wanted; line++) {
    const newline = text.indexOf("\n", start);
    if (newline < 0) return { last: line };
    start = newline + 1;
  }
  const { end } = lineAt(text, start)!;
  return { line: wanted, start, end };
}

/** The line at `offset` with the one before and the one after it, where they
 * have something, without the indentation they share. */
export function linesAround(text: string, offset: number) {
  const starts = [0];
  extendLineStarts(text, starts, offset);
  const line = lineOf(starts, offset),
    hasText = (at: ReturnType<typeof lineAt>) =>
      !!at && !!text.slice(at.start, at.end).trim(),
    first =
      line > 1 && hasText(lineAt(text, starts[line - 2]!)) ? line - 1 : line;
  const lines: string[] = [];
  for (let at = lineAt(text, starts[first - 1]!); at; ) {
    lines.push(text.slice(at.start, at.end));
    if (first + lines.length > line + 1) break;
    at = lineAt(text, at.next);
    if (first + lines.length > line && !hasText(at)) break;
  }
  const indents = lines
    .filter((one) => one.trim())
    .map((one) => /^\s*/.exec(one)![0]);
  let shared = indents[0] ?? "";
  while (!indents.every((one) => one.startsWith(shared)))
    shared = shared.slice(0, -1);
  return {
    first,
    line,
    lines: lines.map((one) => one.slice(shared.length)),
  };
}

// Compare one line at a time, keeping the original offsets on each side
// even when one source uses CRLF and the other uses LF.
export function firstLineDifference(previous: string, current: string) {
  if (previous === current) return;
  let left = 0,
    right = 0;
  for (let line = 1; ; line++) {
    const before = lineAt(previous, left);
    const after = lineAt(current, right);
    if (!before && !after) return;
    if (
      !before ||
      !after ||
      previous.slice(left, before.end) !== current.slice(right, after.end)
    )
      return { line, before, after };
    left = before.next;
    right = after.next;
  }
}
