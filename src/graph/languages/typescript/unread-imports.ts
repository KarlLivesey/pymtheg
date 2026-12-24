// SPDX-License-Identifier: MIT
// What a file that is no source of this module imports, read from its text:
// a page with a script in it, a component, a document with code. By what the
// text says and never by the file's name, so a format nobody has thought of
// counts as well. Text that only looks like an import counts too: that can
// withhold a definite answer, never give a wrong one.

/** One import: where it leads as written, and the names it takes (null: the
 * module as a whole). */
export type TextImport = readonly [from: string, names: readonly string[] | null];
export interface TextImports {
  imports: TextImport[];
  /** Names the text uses as members of something (`all.run`, `{ run }`,
   * `all["run"]`), where it takes a module as a whole. */
  members: string[];
}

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

/** What a text imports, as the resolver is given it (`readImports`);
 * undefined where it imports nothing. */
export function mentionedIn(text: string): string | undefined {
  if (!/\bimport\b|\brequire\b|\bfrom\b|<script\b/i.test(text)) return undefined;
  const imports = new Map<string, TextImport>();
  for (const [, clause, from, loaded, bare, script] of text.matchAll(IMPORT)) {
    const place = from ?? loaded ?? bare ?? script;
    if (place === undefined) continue;
    const names = clause === undefined ? null : namesIn(clause);
    imports.set(JSON.stringify([place, names]), [place, names]);
  }
  if (!imports.size) return undefined;
  const taken = [...imports.values()];
  const members = taken.some(([, names]) => !names)
    ? [...new Set(Array.from(text.matchAll(MEMBER), ([, name]) => name!))].sort()
    : [];
  return JSON.stringify({ imports: taken, members } satisfies TextImports);
}
export const readImports = (text: string): TextImports =>
  JSON.parse(text) as TextImports;
