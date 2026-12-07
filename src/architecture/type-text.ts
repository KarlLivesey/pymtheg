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
 * - a name in a label position is not a type (`isLabel`): a parameter,
 *   property, index-signature key or tuple label before `:`, an
 *   associated-type binding before `=` inside `<…>`, a Go interface
 *   method's name; `...` marks a rest part;
 * - in a Go `struct{…}`, the names a field starts with are labels (`A, B T`);
 *   a field of one name path (`io.Reader`, `List[T]`) embeds that type;
 * - in a Go `interface{…}`, an embedded interface (`io.Reader`) is a type;
 * - a name a binder introduces is not a type within the binder's scope: a
 *   type-parameter list (`<T extends U>` directly followed by `(`) binds its
 *   parameters until the enclosing bracket closes or a `,` or `;` at its
 *   level; a mapped type's `[K in …]` binds `K` until its `{…}` closes. The
 *   constraints and value types are read as usual;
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
/** `=` (not `==` or `=>`), after optional spaces. */
const labelEquals = /\s*=(?![=>])/y;
/** `(`, after optional spaces or tabs. */
const labelParen = /[ \t]*\(/y;
/**
 * Whether the plain name at `start`..`end` is a label rather than a type;
 * what follows it is read as usual:
 * - directly inside `(…)`, `[…]` or `{…}` and followed by `:` or `?:` (not
 *   `::`), unless it is a conditional's branch (`? A : B`): a parameter,
 *   property, index-signature key or tuple label (`(user: T)`,
 *   `{ name?: T }`, `[key: string]`);
 * - directly inside `<…>` and followed by `=` (not `==` or `=>`): an
 *   associated-type binding (`Iterator<Item = T>`);
 * - starting a Go `interface{…}` member (`interfaceMember`) and followed by
 *   `(`: a method's name (`Read(Payload) error`).
 */
function isLabel(
  text: string,
  start: number,
  end: number,
  open: readonly string[],
  interfaceMember: boolean,
): boolean {
  if (/[.:]/.test(text.slice(start, end))) return false;
  const follows = (pattern: RegExp) => {
    pattern.lastIndex = end;
    return pattern.test(text);
  };
  if (interfaceMember && follows(labelParen)) return true;
  const inside = open.at(-1);
  if (inside === ">") return follows(labelEquals);
  if (inside !== ")" && inside !== "]" && inside !== "}") return false;
  if (!follows(labelColon)) return false;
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
/** `[K in …]`, a mapped type's binder, at a `[`. */
const bracketBinder = /\[\s*([A-Za-z_][A-Za-z_0-9]*)\s+in\s/y;
/**
 * The names the `<` at `start` binds when it opens a type-parameter list:
 * its matching `>` is directly followed by `(` (`<T, U extends T>(…) => …`).
 * Each parameter's names before `extends` or `=` are bound. Null for any
 * other `<…>` (type arguments, `<T as Tr>::A`).
 */
function typeParameters(text: string, start: number): Set<string> | null {
  const bound = new Set<string>();
  let depth = 0;
  let head = true;
  let i = start + 1;
  while (i < text.length) {
    const c = text[i]!;
    if (c === "'" || c === '"') {
      const close = closingQuote(text, i);
      if (close < 0) return null;
      i = close + 1;
    } else if (c === "`") return null;
    else if ((c === "=" || c === "-") && text[i + 1] === ">") i += 2;
    else if (closerOf[c]) {
      depth++;
      i++;
    } else if (c === ")" || c === "]" || c === "}" || c === ">") {
      if (depth--) i++;
      else
        return c === ">" && bound.size && /^\s*\(/.test(text.slice(i + 1))
          ? bound
          : null;
    } else if (nameStart.test(c)) {
      let end = i;
      while (end < text.length && namePart.test(text[end]!)) end++;
      const word = text.slice(i, end);
      if (word === "extends") head = false;
      else if (head && !depth) bound.add(word);
      i = end;
    } else {
      if (!depth && c === "=") head = false;
      if (!depth && c === ",") head = true;
      i++;
    }
  }
  return null;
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
  /** Whether a binder outside this text (a template's) binds a name. */
  boundOutside: (name: string) => boolean = () => false,
): (TypeTextNames & { end: number }) | { unsupported: string } {
  const names: string[] = [];
  const qualifiedByExpression: string[] = [];
  const open: string[] = [];
  // The names binders introduce, each with the bracket depth it holds at.
  const scopes: { names: Set<string>; depth: number }[] = [];
  const bound = (name: string) => {
    const head = name.split(/::|\./)[0]!;
    return scopes.some((s) => s.names.has(head)) || boundOutside(head);
  };
  // For each open bracket: whether it is a Go `struct{…}` or
  // `interface{…}` body, and whether the next token starts one of its
  // fields or members.
  const bodies: ("struct" | "interface" | null)[] = [];
  let fieldStart = false;
  let afterClosing = false;
  let i = start;
  while (i < text.length) {
    const c = text[i]!;
    if (placeholder && c === "}" && !open.length)
      return { names, qualifiedByExpression, end: i };
    if (/\s/.test(c)) {
      if (c === "\n" && bodies.at(-1)) fieldStart = true;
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
      if (
        atField &&
        !separator &&
        bodies.at(-1) === "struct" &&
        goFieldName(text, at, end)
      ) {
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
      const name = text.slice(at, end);
      // `import("x").T`: the qualifier is an expression, not a name path.
      if (separator && afterClosing) qualifiedByExpression.push(name);
      else if (separator) names.push(name);
      else if (
        !isLabel(
          text,
          at,
          end,
          open,
          atField && bodies.at(-1) === "interface",
        ) &&
        !bound(name)
      )
        names.push(name);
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
          const inner = readTypeText(text, j + 2, true, bound);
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
      const parameters = c === "<" ? typeParameters(text, i) : null;
      if (parameters) scopes.push({ names: parameters, depth: open.length });
      bracketBinder.lastIndex = i;
      const binder = c === "[" ? bracketBinder.exec(text) : null;
      if (binder)
        scopes.push({ names: new Set([binder[1]!]), depth: open.length });
      open.push(closerOf[c]);
      const body =
        c === "{"
          ? ((/(?:^|[^\w.])(struct|interface)\s*$/.exec(
              text.slice(0, i),
            )?.[1] as "struct" | "interface" | undefined) ?? null)
          : null;
      bodies.push(body);
      fieldStart = !!body;
      // The binder's own name is not read as a type.
      i += binder ? binder[0].length : 1;
      afterClosing = false;
      continue;
    }
    if (c === ")" || c === "]" || c === "}" || c === ">") {
      if (open.pop() !== c) return { unsupported: "<unbalanced brackets>" };
      bodies.pop();
      while (scopes.length && scopes.at(-1)!.depth > open.length) scopes.pop();
      i++;
      afterClosing = true;
      continue;
    }
    if (c === ";" && bodies.at(-1)) fieldStart = true;
    // A binder's scope ends at a `,` or `;` at its own level.
    if (c === "," || c === ";")
      while (scopes.at(-1)?.depth === open.length) scopes.pop();
    i++;
    afterClosing = false;
  }
  if (placeholder) return { unsupported: "<unsupported template literal>" };
  if (open.length) return { unsupported: "<unbalanced brackets>" };
  return { names, qualifiedByExpression, end: i };
}
