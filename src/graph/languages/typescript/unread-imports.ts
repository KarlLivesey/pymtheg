// SPDX-License-Identifier: MIT
// What a file that is no source of this module imports, read from its text:
// a page with a script in it, a component, a document with code. By what the
// text says and never by the file's name, so a format nobody has thought of
// counts as well. Text that only looks like an import counts too: that can
// withhold a definite answer, never give a wrong one.

import type { Lead } from "./handed-leads.js";

const QUOTED = String.raw`["'\x60]([^"'\x60\n]+)["'\x60]`;
const IMPORT = new RegExp(
  [
    // `import a, { b as c } from "…"`, `export * from "…"`
    String.raw`\b(?:import|export)\s+(?:type\s+)?([\w$*{][^"'\x60;]*?)\bfrom\s*${QUOTED}`,
    // `import("…")`, `require("…")`
    String.raw`\b(?:import|require)\s*\(\s*(?:/\*[^]*?\*/\s*)?${QUOTED}`,
    // `import "…"`
    String.raw`\bimport\s*${QUOTED}`,
    // `<script src="…">`, `<script src=…>`
    String.raw`<script\b[^>]*?\bsrc\s*=\s*["']?([^"'\s>]+)`,
  ].join("|"),
  "gi",
);
const MEMBER = /[.{,[]\s*["'`]?([\p{ID_Start}$_][\p{ID_Continue}$]*)/gu;

/** The names in `{ a, b as c }`; null for a clause that takes more. */
function namesIn(clause: string): string[] | null {
  const inner = /^\{([^}]*)\}\s*$/.exec(clause.trim())?.[1];
  if (inner === undefined) return null;
  return inner
    .split(",")
    .map((item) => item.trim().replace(/^type\s+/, ""))
    .flatMap((item) => item.split(/\s+as\s+/)[0] || []);
}

/** What a text imports, as the resolver is given it (`readLeads`); undefined
 * where it imports nothing. A name in the place of a member (`all.run`,
 * `{ run }`, `all["run"]`) can be one of a module taken as a whole. */
export function mentionedIn(text: string): string | undefined {
  if (!/\bimport\b|\brequire\b|\bfrom\b|<script\b/i.test(text))
    return undefined;
  const taken = new Map<string, Lead>();
  let members: string[] | undefined;
  for (const [, clause, from, loaded, bare, script] of text.matchAll(IMPORT)) {
    const written = from ?? loaded ?? bare ?? script;
    if (written === undefined) continue;
    const names = clause === undefined ? null : namesIn(clause);
    members ??= names
      ? undefined
      : [...new Set(Array.from(text.matchAll(MEMBER), ([, name]) => name!))];
    taken.set(
      JSON.stringify([written, names]),
      names
        ? [written, names, false]
        : [written, ["default", ...members!], false],
    );
  }
  return taken.size ? JSON.stringify([...taken.values()]) : undefined;
}
export const readLeads = (text: string): Lead[] => JSON.parse(text) as Lead[];
