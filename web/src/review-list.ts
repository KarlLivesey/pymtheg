// SPDX-License-Identifier: MIT
/** Gate targets and input paths share the same comma-separated fields.
 * Quote only values that would change in a single-line input or on splitting.
 * JSON string escapes keep quotes and line breaks reversible. */
export function reviewListText(values: string[]): string {
  return values
    .map((value) =>
      /[",\r\n]/.test(value) || value.trim() !== value
        ? JSON.stringify(value)
        : value,
    )
    .join(", ");
}

/** An unfinished quoted entry must never turn into several targets. */
export function readReviewList(text: string): string[] | null {
  const values: string[] = [];
  const quoted = /"(?:[^"\\]|\\.)*"/y;
  let start = 0;
  while (start < text.length) {
    if (text[start] === "," || /\s/.test(text[start]!)) {
      start++;
      continue;
    }
    if (text[start] === '"') {
      quoted.lastIndex = start;
      const match = quoted.exec(text);
      if (!match) return null;
      try {
        const value = JSON.parse(match[0]) as string;
        if (!value) return null;
        values.push(value);
      } catch {
        return null;
      }
      start = quoted.lastIndex;
      while (start < text.length && /\s/.test(text[start]!)) start++;
      if (start < text.length && text[start] !== ",") return null;
    } else {
      const comma = text.indexOf(",", start);
      const value = text
        .slice(start, comma === -1 ? text.length : comma)
        .trim();
      if (value.includes('"')) return null;
      values.push(value);
      if (comma === -1) break;
      start = comma + 1;
    }
  }
  return values;
}
