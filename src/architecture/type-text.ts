// SPDX-License-Identifier: MIT
/**
 * Catalogue type text read into the names it refers to (`typeTextNames`):
 * one small tokeniser for TypeScript, Rust and Go type syntax, by generic
 * rules only. Which names resolve, and to what, is decided by its caller
 * (model-type-references.ts).
 */
/** The names a piece of type text refers to (`typeTextNames`). */
export interface TypeTextNames {
  /** Name paths, each whole: `a::b::C` and `a.b.C` are one name. */
  names: string[];
  /** Names qualified by an expression rather than a name path
   * (`import("x").T`, `f().T`, `<T as U>::A`): never looked up. */
  qualifiedByExpression: string[];
}
const nameStart = /[A-Za-z_]/;
const namePart = /[A-Za-z_0-9]/;
const closerOf: Record<string, string> = {
  "(": ")",
  "[": "]",
  "{": "}",
  "<": ">",
};

/**
 * Reads type text into the names it refers to, by generic rules:
 * - a quoted literal (`"…"`, `'…'`) is a value, never a name; a quote
 *   followed by a name and no closing quote is a lifetime (`'a`);
 * - in a template literal (`` `…` ``) only the `${…}` placeholders are type
 *   text, read by these same rules;
 * - `a::b::C` and `a.b.C` are one qualified name;
 * - a name after `.` or `::` that follows a closing bracket is qualified by
 *   an expression, not a name path: it is listed apart, never a name;
 * - directly inside `(…)` or `{…}`, a name followed by `:` or `?:` is a
 *   parameter or property label, not a type; `...` marks a rest part;
 * - in a Go `struct{…}`, the names a field starts with are labels (`A, B T`);
 *   a field of one name path (`io.Reader`, `List[T]`) embeds that type;
 * - brackets (`(`, `[`, `{`, `<`; `=>` and `->` are arrows) must balance.
 * An unbalanced bracket or quote makes the text `unsupported`: it names
 * nothing.
 */
export function typeTextNames(
  text: string,
): TypeTextNames | { unsupported: string } {
  const read = readTypeText(text, 0, false);
  return "unsupported" in read
    ? read
    : { names: read.names, qualifiedByExpression: read.qualifiedByExpression };
}
/** The end of the name path starting at `start` (a name, then `::name` or `.name`). */
function namePathEnd(text: string, start: number): number {
  let end = start;
  for (;;) {
    while (end < text.length && namePart.test(text[end]!)) end++;
    const separator = text.startsWith("::", end)
      ? 2
      : text[end] === "."
        ? 1
        : 0;
    if (!separator || !nameStart.test(text[end + separator] ?? "")) return end;
    end += separator;
  }
}
/** `:` or `?:` (not `::`), after optional spaces. */
const labelColon = /\s*\??\s*:(?!:)/y;
/**
 * Whether the plain name at `start`..`end` labels a parameter or property
 * (`(user: T)`, `{ name?: T }`) rather than naming a type: directly inside
 * `(…)` or `{…}`, followed by `:` or `?:` but not `::`, and not a
 * conditional's branch (`? A : B`). The type after the colon is read as
 * usual.
 */
function isLabel(
  text: string,
  start: number,
  end: number,
  open: readonly string[],
): boolean {
  const inside = open.at(-1);
  if (inside !== ")" && inside !== "}") return false;
  if (/[.:]/.test(text.slice(start, end))) return false;
  labelColon.lastIndex = end;
  if (!labelColon.test(text)) return false;
  let before = start - 1;
  while (before >= 0 && /\s/.test(text[before]!)) before--;
  return text[before] !== "?";
}
/**
 * Whether the name at `start`..`end`, first in a Go struct field, is one of
 * the field's names rather than an embedded type: a plain name with more of
 * the field after it than a type argument list (`List[T]`) and a tag.
 */
function goFieldName(text: string, start: number, end: number): boolean {
  if (/[.:]/.test(text.slice(start, end))) return false;
  let rest = end;
  // `List[T]`: an embedded generic type.
  if (text[rest] === "[") {
    const close = closingBracket(text, rest);
    if (close < 0) return true;
    rest = close + 1;
  }
  const after = /^[ \t]*(?:`[^`]*`|"(?:[^"\\]|\\.)*")?[ \t]*(?:[;\n}]|$)/;
  return !after.test(text.slice(rest));
}
/** Where the `[` at `start` closes, counting nested brackets, or -1. */
function closingBracket(text: string, start: number): number {
  let depth = 0;
  for (let at = start; at < text.length; at++) {
    if (text[at] === "[") depth++;
    else if (text[at] === "]" && --depth === 0) return at;
  }
  return -1;
}
/** Where the `'…'` or `"…"` literal opened at `start` closes, or -1. */
function closingQuote(text: string, start: number): number {
  let end = start + 1;
  while (end < text.length && text[end] !== text[start])
    end += text[end] === "\\" ? 2 : 1;
  return end < text.length ? end : -1;
}
/**
 * Type text from `start` to the end, or (`placeholder`) to the `}` closing a
 * template placeholder, with where it stopped.
 */
function readTypeText(
  text: string,
  start: number,
  placeholder: boolean,
): (TypeTextNames & { end: number }) | { unsupported: string } {
  const names: string[] = [];
  const qualifiedByExpression: string[] = [];
  const open: string[] = [];
  // For each open bracket: whether it is a Go `struct{…}` body, and whether
  // the next token starts one of its fields.
  const structs: boolean[] = [];
  let fieldStart = false;
  let afterClosing = false;
  let i = start;
  while (i < text.length) {
    const c = text[i]!;
    if (placeholder && c === "}" && !open.length)
      return { names, qualifiedByExpression, end: i };
    if (/\s/.test(c)) {
      if (c === "\n" && structs.at(-1)) fieldStart = true;
      i++;
      continue;
    }
    const atField = fieldStart;
    fieldStart = false;
    // `...` marks a rest or variadic part (`...args: T[]`, `...T`), never
    // a qualifier.
    if (text.startsWith("...", i)) {
      i += 3;
      afterClosing = false;
      continue;
    }
    const separator = c === "." ? 1 : c === ":" && text[i + 1] === ":" ? 2 : 0;
    if (nameStart.test(c) || separator) {
      const at = i + separator;
      if (!nameStart.test(text[at] ?? "")) {
        i = separator ? at : i + 1;
        afterClosing = false;
        continue;
      }
      const end = namePathEnd(text, at);
      // A Go struct field's names (`A, B T`) are labels; an embedded
      // field (`io.Reader`) is a type.
      if (atField && !separator && goFieldName(text, at, end)) {
        i = end;
        while (/[ \t]/.test(text[i] ?? "")) i++;
        // `A, B T`: the name after the comma is the field's too.
        if (text[i] === ",") {
          fieldStart = true;
          i++;
        }
        afterClosing = false;
        continue;
      }
      // `import("x").T`: the qualifier is an expression, not a name path.
      if (separator && afterClosing)
        qualifiedByExpression.push(text.slice(at, end));
      else if (separator || !isLabel(text, at, end, open))
        names.push(text.slice(at, end));
      i = end;
      afterClosing = false;
      continue;
    }
    if (c === "'" || c === '"') {
      if (c === "'") {
        const lifetime = /^'[A-Za-z_][A-Za-z_0-9]*/.exec(text.slice(i));
        if (lifetime && text[i + lifetime[0].length] !== "'") {
          i += lifetime[0].length;
          afterClosing = false;
          continue;
        }
      }
      const close = closingQuote(text, i);
      if (close < 0) return { unsupported: "<unterminated quote>" };
      i = close + 1;
      afterClosing = false;
      continue;
    }
    if (c === "`") {
      let j = i + 1;
      for (;;) {
        if (j >= text.length) return { unsupported: "<unterminated quote>" };
        if (text[j] === "\\") j += 2;
        else if (text[j] === "`") break;
        else if (text[j] === "$" && text[j + 1] === "{") {
          const inner = readTypeText(text, j + 2, true);
          if ("unsupported" in inner) return inner;
          names.push(...inner.names);
          qualifiedByExpression.push(...inner.qualifiedByExpression);
          j = inner.end + 1;
        } else j++;
      }
      i = j + 1;
      afterClosing = false;
      continue;
    }
    if ((c === "=" || c === "-") && text[i + 1] === ">") {
      i += 2;
      afterClosing = false;
      continue;
    }
    if (closerOf[c]) {
      open.push(closerOf[c]);
      const body = c === "{" && /(^|[^\w.])struct\s*$/.test(text.slice(0, i));
      structs.push(body);
      fieldStart = body;
      i++;
      afterClosing = false;
      continue;
    }
    if (c === ")" || c === "]" || c === "}" || c === ">") {
      if (open.pop() !== c) return { unsupported: "<unbalanced brackets>" };
      structs.pop();
      i++;
      afterClosing = true;
      continue;
    }
    if (c === ";" && structs.at(-1)) fieldStart = true;
    i++;
    afterClosing = false;
  }
  if (placeholder) return { unsupported: "<unsupported template literal>" };
  if (open.length) return { unsupported: "<unbalanced brackets>" };
  return { names, qualifiedByExpression, end: i };
}
