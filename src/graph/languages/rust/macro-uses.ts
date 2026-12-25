// SPDX-License-Identifier: MIT
/**
 * The `use` declarations in macro calls and in what the called macros write,
 * with the conditions written there. No parse has them, and which of them a
 * build has is not worked out: each may be there with a condition or without.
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

const USES = /\buse\s+([^;()]+);/g;
const usesIn = (text: string) =>
  [...text.replace(/\/\/[^\n]*/g, "").matchAll(USES)].flatMap(([, tree]) =>
    bound(tree!.replace(/\s*(::|[{},])\s*/g, "$1")),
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
      const uses = /\buse\s/.test(call) ? usesIn(call) : [];
      for (const body of macro.bodies) {
        let known = written.get(body);
        if (!known) written.set(body, (known = usesIn(body)));
        uses.push(...known);
      }
      if (!uses.length) continue;
      const conditions = [
        ...new Set([
          ...conditionsIn(call).map(({ condition }) => condition),
          ...macro.conditions,
        ]),
      ].filter((condition) => !condition.includes("$"));
      if (!conditions.length) continue;
      const { scope } = (data ?? {}) as Record<string, Json>;
      for (const use of uses)
        own.push({
          ...use,
          scope: typeof scope === "string" ? scope : "",
          conditions,
        });
    }
    if (own.length) out[path] = own;
  }
  return out;
}
