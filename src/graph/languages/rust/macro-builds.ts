// SPDX-License-Identifier: MIT
/**
 * What the text of macro calls and `macro_rules!` definitions says about the
 * builds an item made by a macro is in: the conditions a macro can put over
 * it, through the macros its body calls, and whether one of them is not
 * written in the project (a dependency's, a proc macro).
 */
import type { GraphFile } from "../../types.js";
import { isScopeNeutralMacro } from "./macro-rules-tokens.js";
import { compact } from "./parse-syntax.js";

const TOKEN =
  /\/\/[^\n]*|\/\*|\*\/|r(#*)"[\s\S]*?"\1|"(?:\\[\s\S]|[^"\\])*"|'(?:\\(?:u\{[^}]*\}|x..|.)|[^\\'])'|[([{]|[)\]}]/g;
/** A bracket, or a text: a string, a character or a whole comment. */
interface Piece {
  start: number;
  end: number;
  kind: "open" | "close" | "comment" | "string";
}
/** The brackets and texts from an offset on, in order. What a text holds, a
 * quote in a comment say, is no piece of its own. */
function* pieces(text: string, from = 0): Generator<Piece> {
  const token = new RegExp(TOKEN);
  token.lastIndex = from;
  for (let m = token.exec(text); m; m = token.exec(text)) {
    const start = m.index;
    const [found] = m;
    if (found === "/*") {
      // Comments can stand in each other.
      const mark = /\/\*|\*\//g;
      mark.lastIndex = token.lastIndex;
      let depth = 1;
      for (let each = mark.exec(text); depth && each; each = mark.exec(text)) {
        depth += each[0] === "/*" ? 1 : -1;
        token.lastIndex = mark.lastIndex;
        if (!depth) break;
      }
      if (depth) return;
      yield { start, end: token.lastIndex, kind: "comment" };
    } else if (found !== "*/")
      yield {
        ...{ start, end: token.lastIndex },
        kind: /^[([{]$/.test(found)
          ? "open"
          : /^[)\]}]$/.test(found)
            ? "close"
            : found.startsWith("//")
              ? "comment"
              : "string",
      };
  }
}

/** Where the first bracketed group at or after an offset ends. */
export function groupEnd(text: string, from: number): number {
  let depth = 0;
  for (const { kind, end } of pieces(text, from))
    if (kind === "open") depth++;
    else if (kind === "close" && --depth === 0) return end;
  return from;
}

/** A text of code without its comments and strings, but for a string of one
 * word, as a condition compares with. */
export function withoutTexts(text: string): string {
  let out = "";
  let at = 0;
  for (const { kind, start, end } of pieces(text)) {
    if (kind === "open" || kind === "close") continue;
    const word = /^"[^\s;{}"']*"$/.test(text.slice(start, end));
    out += text.slice(at, start) + (word ? text.slice(start, end) : " ");
    at = end;
  }
  return out + text.slice(at);
}

/** The conditions written in a text, each as the parser writes one, with their places. */
export const conditionsIn = (text: string) =>
  [...text.matchAll(/\bcfg\s*(?=\()/g)].map((m) => {
    const start = m.index + m[0].length;
    return {
      at: m.index,
      condition: compact(text.slice(start + 1, groupEnd(text, start) - 1)),
    };
  });

export interface MacroBuilds {
  conditions: ReadonlySet<string>;
  /** A macro that is not read takes part, or a condition given by a call. */
  unread: boolean;
  /** What it and the macros it calls with a part of the call write. */
  bodies: readonly string[];
}

/** What each macro can put over an item given to it, by the macro's name. */
export function macroBuilds(
  files: readonly Pick<GraphFile, "text" | "result">[],
): (name: string) => MacroBuilds {
  const bodies = new Map<string, string[]>();
  for (const { text, result } of files)
    for (const { kind, name, range } of result.symbols)
      if (kind === "macro") {
        const body = text.slice(range.start, range.end);
        const same = bodies.get(name);
        if (same) same.push(body);
        else bodies.set(name, [body]);
      }
  const known = new Map<string, MacroBuilds>();
  return (name) => {
    let found = known.get(name);
    if (found) return found;
    const conditions = new Set<string>();
    let unread = false;
    const texts: string[] = [];
    const seen = new Set([name]);
    for (const each of seen) {
      const own = bodies.get(each);
      if (!own) {
        unread ||= !isScopeNeutralMacro(each);
        continue;
      }
      texts.push(...own);
      for (const body of own) {
        for (const { condition } of conditionsIn(body))
          if (condition.includes("$")) unread = true;
          else conditions.add(condition);
        // Only what is given a part of the call can declare its item.
        for (const m of body.matchAll(/(\w+)\s*!\s*(?=[([{])/g))
          if (
            body
              .slice(m.index, groupEnd(body, m.index + m[0].length))
              .includes("$")
          )
            seen.add(m[1]!);
      }
    }
    known.set(name, (found = { conditions, unread, bodies: texts }));
    return found;
  };
}
