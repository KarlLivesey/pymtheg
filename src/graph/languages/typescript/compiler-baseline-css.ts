// SPDX-License-Identifier: MIT

/**
 * Whether CSS text ends inside a token that can span lines: a comment, a
 * string continued by an escaped newline, or an unquoted `url(` that is not
 * closed. Only those can hide the next transcript delimiter.
 *
 * Where such a token starts depends on every token before it (maximal
 * munch: `<!--url(` is a CDO token and then a url, `--url(` one name and a
 * parenthesis). So this follows "consume a token" of CSS Syntax Level 3
 * (section 4.3.1) for every code point. It only skips the values that
 * cannot change a later token's boundaries.
 */
export function cssEndsOpen(css: string): boolean {
  // Section 3.3: CR LF, CR and FF are each one newline; NUL is U+FFFD.
  const text = css.replace(/\r\n?|\f/g, "\n").replaceAll("\0", "\uFFFD");
  const char = (at: number) => text[at] ?? "";
  const isWhitespace = (at: number) => /^[ \t\n]$/.test(char(at));
  const isDigit = (at: number) => /^[0-9]$/.test(char(at));
  const isIdentStart = (at: number) =>
    /^[A-Za-z_]$/.test(char(at)) || text.charCodeAt(at) >= 0x80;
  const isIdent = (at: number) =>
    isIdentStart(at) || isDigit(at) || char(at) === "-";
  // Section 4.3.8; at the end of input an escape is still valid.
  const isEscape = (at: number) => char(at) === "\\" && char(at + 1) !== "\n";
  // Section 4.3.9.
  const startsIdent = (at: number) =>
    char(at) === "-"
      ? isIdentStart(at + 1) || char(at + 1) === "-" || isEscape(at + 1)
      : isIdentStart(at) || isEscape(at);
  // Section 4.3.10.
  const startsNumber = (at: number) =>
    char(at) === "+" || char(at) === "-"
      ? isDigit(at + 1) || (char(at + 1) === "." && isDigit(at + 2))
      : char(at) === "."
        ? isDigit(at + 1)
        : isDigit(at);
  const isQuote = (at: number) => char(at) === '"' || char(at) === "'";

  /** Section 4.3.7: the end of the escape at `at`, and its code point. */
  const escape = (at: number): { end: number; value: string } => {
    if (at + 1 >= text.length) return { end: at + 1, value: "\uFFFD" };
    const hex = /^[0-9A-Fa-f]{1,6}/.exec(text.slice(at + 1, at + 7));
    if (!hex) return { end: at + 2, value: char(at + 1) };
    let end = at + 1 + hex[0].length;
    if (isWhitespace(end)) end++;
    const code = parseInt(hex[0], 16);
    const valid = code > 0 && code <= 0x10ffff && !(code >> 11 === 0x1b);
    return { end, value: valid ? String.fromCodePoint(code) : "\uFFFD" };
  };
  /** Section 4.3.11: the end of the ident sequence at `at`, and its value. */
  const name = (at: number): { end: number; value: string } => {
    let value = "";
    let end = at;
    for (;;)
      if (isEscape(end)) {
        const escaped = escape(end);
        value += escaped.value;
        end = escaped.end;
      } else if (isIdent(end)) value += text[end++];
      else return { end, value };
  };
  /** Section 4.3.12: the end of the number at `at`. */
  const number = (at: number): number => {
    let end = at;
    if (char(end) === "+" || char(end) === "-") end++;
    while (isDigit(end)) end++;
    if (char(end) === "." && isDigit(end + 1))
      for (end++; isDigit(end); ) end++;
    const sign = char(end + 1) === "+" || char(end + 1) === "-" ? 1 : 0;
    if (/^[eE]$/.test(char(end)) && isDigit(end + 1 + sign))
      for (end += 1 + sign; isDigit(end); ) end++;
    return end;
  };
  /** Section 4.3.3: a number, percentage or dimension. */
  const numeric = (at: number): number => {
    const end = number(at);
    if (startsIdent(end)) return name(end).end;
    return char(end) === "%" ? end + 1 : end;
  };
  /**
   * Sections 4.3.6 and 4.3.14: the end of an unquoted url whose contents
   * start at `at`, including a bad url's remnants up to `)`; undefined
   * when the input ends first.
   */
  const url = (at: number): number | undefined => {
    let end = at;
    while (isWhitespace(end)) end++;
    let bad = false;
    for (;;) {
      if (end >= text.length) return undefined;
      if (char(end) === ")") return end + 1;
      if (isEscape(end)) end = escape(end).end;
      else if (bad) end++;
      else if (isWhitespace(end)) {
        while (isWhitespace(end)) end++;
        bad = end < text.length && char(end) !== ")";
      } else {
        // Quotes, `(`, a backslash before a newline and non-printable
        // code points make a bad url.
        bad = /^["'(\\\u0000-\u0008\u000B\u000E-\u001F\u007F]$/.test(char(end));
        end++;
      }
    }
  };
  /** Section 4.3.4: an ident, function or url token; undefined if open. */
  const identLike = (at: number): number | undefined => {
    const word = name(at);
    if (word.value.toLowerCase() !== "url" || char(word.end) !== "(")
      return word.end;
    let end = word.end + 1;
    while (isWhitespace(end) && isWhitespace(end + 1)) end++;
    // A quote, possibly after one whitespace, makes a function token.
    if (isQuote(end) || (isWhitespace(end) && isQuote(end + 1))) return end;
    return url(end);
  };

  let at = 0;
  while (at < text.length) {
    const next = char(at);
    let end: number | undefined;
    if (next === "/" && char(at + 1) === "*") {
      const close = text.indexOf("*/", at + 2);
      end = close < 0 ? undefined : close + 2;
    } else if (next === '"' || next === "'") {
      // Section 4.3.5: an escaped newline continues a string; a newline
      // ends it, and so does the end of input (then it is open).
      end = at + 1;
      while (end < text.length && char(end) !== next && char(end) !== "\n")
        end += char(end) === "\\" ? 2 : 1;
      end = end >= text.length ? undefined : end + 1;
    } else if (next === "#")
      end = isIdent(at + 1) || isEscape(at + 1) ? name(at + 1).end : at + 1;
    else if (next === "+" || next === ".")
      end = startsNumber(at) ? numeric(at) : at + 1;
    else if (next === "-")
      end = startsNumber(at)
        ? numeric(at)
        : char(at + 1) === "-" && char(at + 2) === ">"
          ? at + 3
          : startsIdent(at)
            ? identLike(at)
            : at + 1;
    else if (next === "<")
      end = text.startsWith("!--", at + 1) ? at + 4 : at + 1;
    else if (next === "@")
      end = startsIdent(at + 1) ? name(at + 1).end : at + 1;
    else if (next === "\\") end = isEscape(at) ? identLike(at) : at + 1;
    else if (isDigit(at)) end = numeric(at);
    else if (isIdentStart(at)) end = identLike(at);
    else end = at + 1;
    if (end === undefined) return true;
    at = end;
  }
  return false;
}
