// SPDX-License-Identifier: MIT

/**
 * Whether CSS text ends inside a token that can span lines: a comment, a
 * string continued by an escaped newline, or an unquoted `url(` that is not
 * closed. Only those tokens can hide the next transcript delimiter. The
 * reading follows CSS Syntax Level 3 section 4 for exactly the parts that decide
 * where such a token starts: newlines, escapes, comments, strings, names
 * and `url(`.
 */
export function cssEndsOpen(css: string): boolean {
  // section 3.3: CR LF, CR and FF are each one newline.
  const text = css.replace(/\r\n?|\f/g, "\n");
  // section 4.3.8: a backslash escapes the next code point unless it is a newline.
  const escapeAt = (at: number) =>
    text[at] === "\\" && at + 1 < text.length && text[at + 1] !== "\n";
  const isNameCharacter = (at: number) =>
    /[A-Za-z0-9_-]/.test(text[at] ?? "") || text.charCodeAt(at) >= 0x80;
  /** section 4.3.7: the end of an escape that starts at `at`, and its code point. */
  const escape = (at: number): { end: number; value: string } => {
    const hex = /^[0-9A-Fa-f]{1,6}/.exec(text.slice(at + 1, at + 7));
    if (!hex) return { end: at + 2, value: text[at + 1]! };
    let end = at + 1 + hex[0].length;
    if (/[ \t\n]/.test(text[end] ?? "")) end++;
    const code = parseInt(hex[0], 16);
    return {
      end,
      value:
        code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)
          ? "\uFFFD"
          : String.fromCodePoint(code),
    };
  };
  /** The end of a name starting at `at` (section 4.3.11), and its value. */
  const name = (at: number): { end: number; value: string } => {
    let value = "";
    let end = at;
    for (;;)
      if (escapeAt(end)) {
        const escaped = escape(end);
        value += escaped.value;
        end = escaped.end;
      } else if (isNameCharacter(end)) value += text[end++];
      else return { end, value };
  };
  /** section 4.3.6: the end of an unquoted url after `(`, or undefined if open. */
  const url = (at: number): number | undefined => {
    let end = at;
    while (/[ \t\n]/.test(text[end] ?? "")) end++;
    let bad = false;
    for (;;) {
      const char = text[end];
      if (char === undefined) return undefined;
      if (char === ")") return end + 1;
      if (escapeAt(end)) end = escape(end).end;
      else if (bad) end++;
      else if (/[ \t\n]/.test(char)) {
        while (/[ \t\n]/.test(text[end] ?? "")) end++;
        // Only `)` may follow whitespace; anything else is a bad url.
        bad = text[end] !== ")";
      } else {
        // Quotes, `(`, a backslash before a newline and non-printable code
        // points make a bad url, whose remnants run to the next `)`.
        bad = /["'(\\\u0000-\u0008\u000B\u000E-\u001F\u007F]/.test(char);
        end++;
      }
    }
  };
  let at = 0;
  while (at < text.length) {
    const char = text[at]!;
    if (char === "/" && text[at + 1] === "*") {
      const close = text.indexOf("*/", at + 2);
      if (close < 0) return true;
      at = close + 2;
    } else if (char === '"' || char === "'") {
      // section 4.3.5: an escaped newline continues a string; a newline ends it.
      for (at++; at < text.length && text[at] !== char; at++)
        if (text[at] === "\\") at++;
        else if (text[at] === "\n") break;
      if (at >= text.length) return true;
      at++;
    } else if (char === "#" || char === "@") {
      // A hash or at-keyword token is never a function, even `#url(`.
      at = Math.max(name(at + 1).end, at + 1);
    } else if (escapeAt(at) || isNameCharacter(at)) {
      const word = name(at);
      at = word.end;
      if (text[at] !== "(" || word.value.toLowerCase() !== "url") continue;
      at++;
      // `url(` followed by a quote is a function whose string is read above.
      let next = at;
      while (/[ \t\n]/.test(text[next] ?? "")) next++;
      if (text[next] === '"' || text[next] === "'") continue;
      const end = url(at);
      if (end === undefined) return true;
      at = end;
    } else at++;
  }
  return false;
}
