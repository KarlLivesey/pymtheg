// SPDX-License-Identifier: MIT
/**
 * The `use` declarations in macro calls and in what the called macros write,
 * with the conditions over them. No parse has them. An attribute of its own is
 * what a `use` needs; which branch of a call it is in is not worked out, so it
 * may be there with a condition of the call's blocks or without.
 */
import type { GraphFile, Json } from "../../types.js";
import { conditionsIn, groupEnd, macroBuilds } from "./macro-builds.js";

export interface MacroUse {
  scope: string;
  /** What it binds; `*` for a glob. */
  name: string;
  /** The path it names, a glob's module. */
  path: string;
  conditions: string[];
}

/** The names that the tree of a `use` binds, with their paths. */
function bound(tree: string, prefix = ""): Pick<MacroUse, "name" | "path">[] {
  const text = tree.trim();
  const open = text.indexOf("{");
  if (open >= 0) {
    const within = prefix + text.slice(0, open);
    const parts: string[] = [];
    let depth = 0;
    let from = open + 1;
    for (let i = from; i < text.length; i++) {
      if (text[i] === "{") depth++;
      if ((text[i] === "," && !depth) || (text[i] === "}" && !depth--)) {
        parts.push(text.slice(from, i));
        from = i + 1;
      }
      if (depth < 0) break;
    }
    return parts.flatMap((part) => bound(part, within));
  }
  const [, written, alias] =
    /^([\w$:*]+)(?:\s+as\s+(\w+))?$/.exec(prefix + text) ?? [];
  if (!written) return [];
  const path = written.replace(/^::/, "").replace(/::(?:\*|self)$/, "");
  const name = written.endsWith("*")
    ? "*"
    : (alias ?? path.split("::").at(-1)!);
  return name === "_" ? [] : [{ name, path }];
}

/** The attributes before a `use`, and its tree. */
const USES =
  /((?:#\s*\[(?:[^[\]]|\[[^\]]*\])*\]\s*)*)(?:pub\s*(?:\([^)]*\)\s*)?)?\buse\s+([^;()]+);/g;
/** Each `use` in a text, with the conditions of its own attributes. */
const usesIn = (text: string) =>
  [...text.replace(/\/\/[^\n]*/g, "").matchAll(USES)].flatMap(
    ([, attributes, tree]) => {
      const own = conditionsIn(attributes!).map(({ condition }) => condition);
      return bound(tree!.replace(/\s*(::|[{},])\s*/g, "$1")).map((each) => ({
        ...each,
        own,
      }));
    },
  );
/** A call without what has a scope of its own there, and without its texts. */
function outermost(call: string): string {
  let text = call.replace(
    /\/\/[^\n]*|\/\*[\s\S]*?\*\/|(?<!=\s*)"(?:\\[\s\S]|[^"\\])*"/g,
    " ",
  );
  const body = /\b(?:fn|mod|impl|trait)\b[^{};]*(?=\{)/g;
  for (let m = body.exec(text); m; m = body.exec(text)) {
    const from = m.index + m[0].length;
    text = `${text.slice(0, from)}{}${text.slice(groupEnd(text, from))}`;
  }
  return text;
}
/** The conditions of a call's blocks: `#[cfg(…)] { … }`. */
const overBlocks = (call: string) =>
  conditionsIn(call).flatMap(({ at, condition }) =>
    /^\s*\]\s*\)?\s*(?:=>\s*)?\{/.test(call.slice(groupEnd(call, at)))
      ? [condition]
      : [],
  );

/** By file, those that a condition can take away or bring. */
export function macroUses(
  files: readonly Pick<GraphFile, "path" | "text" | "result">[],
): Record<string, MacroUse[]> {
  const out: Record<string, MacroUse[]> = {};
  const builds = macroBuilds(files);
  const written = new Map<string, ReturnType<typeof usesIn>>();
  for (const { path, text, result } of files) {
    const own: MacroUse[] = [];
    let after = 0;
    for (const { range, targetName, data } of result.links
      .filter(({ kind }) => kind === "macros")
      .sort((a, b) => a.range.start - b.range.start)) {
      // In the arguments of the call before it, or a derive or an attribute.
      if (
        range.start < after ||
        !/^\s*!/.test(text.slice(range.end, range.end + 20))
      )
        continue;
      after = groupEnd(text, range.end);
      const call = text.slice(range.start, after);
      const macro = builds(
        targetName.replace(/!$/, "").split("::").at(-1)!.trim(),
      );
      const { scope } = (data ?? {}) as Record<string, Json>;
      const take = (
        { name, path: to, own: needs }: ReturnType<typeof usesIn>[number],
        around: readonly string[],
      ) => {
        const conditions = needs.filter((each) => !each.includes("$"));
        const turns = around.flatMap((each) => [each, `not(${each})`]);
        for (const turn of turns.length ? turns : conditions.length ? [""] : [])
          own.push({
            ...{ name, path: to },
            scope: typeof scope === "string" ? scope : "",
            conditions: turn ? [...conditions, turn] : conditions,
          });
      };
      if (/\buse\s/.test(call)) {
        const around = [...new Set([...overBlocks(call), ...macro.conditions])];
        for (const use of usesIn(outermost(call))) take(use, around);
      }
      for (const body of macro.bodies) {
        let known = written.get(body);
        if (!known) written.set(body, (known = usesIn(body)));
        for (const use of known) take(use, []);
      }
    }
    if (own.length) out[path] = own;
  }
  return out;
}
