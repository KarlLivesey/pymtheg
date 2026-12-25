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
/** Where the first bracketed group at or after an offset ends. */
export function groupEnd(text: string, from: number): number {
  const token = new RegExp(TOKEN);
  token.lastIndex = from;
  let depth = 0;
  let comment = 0;
  for (let m = token.exec(text); m; m = token.exec(text)) {
    const [found] = m;
    if (found === "/*") comment++;
    else if (found === "*/") comment = Math.max(0, comment - 1);
    if (comment) {
      // Quotes and brackets in a comment open nothing.
      if (found !== "/*") token.lastIndex = m.index + (found === "*/" ? 2 : 1);
    } else if (/^[([{]$/.test(found)) depth++;
    else if (/^[)\]}]$/.test(found) && --depth === 0) return token.lastIndex;
  }
  return from;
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
