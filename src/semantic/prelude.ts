// SPDX-License-Identifier: MIT
/** Built-in declarations every file can use without declaring them.
 *
 * `Option<T>` is a generic union, `Some(T) | None`, so matching, variant
 * construction, contract facts, behaviour and scaffolds all treat it as the
 * union a planner would otherwise declare. A file that sees its own `Option`
 * uses that one instead. The prelude is parsed from this constant, never
 * from a project file, and joins the IR only when a declaration writes
 * `Option` as a type, or uses the built-in `Map`, whose `get` returns it.
 * Comments and strings never count. */
import { parse } from "../language/parser.js";
import { typeNames, type Decl } from "../language/ast.js";
import type { Snapshot } from "../language/project.js";

export const preludeFile = "pymtheg:prelude.pym";
const preludeSource = "type Option<T> = Some(T) | None;\n";

/** The prelude declarations a snapshot needs: those its types name and it does not declare. */
export function preludeDeclarations(snapshot: Snapshot): Decl[] {
  const own = snapshot.sources.flatMap((s) => s.parsed.declarations);
  const declared = new Set(own.map((d) => d.name)),
    used = new Set(own.flatMap((d) => [...typeNames(d)]));
  // Map's get and a channel's recv give the built-in Option, even beside
  // a project's own.
  const builtin = (name: string) => used.has(name) && !declared.has(name);
  return parse(preludeFile, preludeSource).declarations.filter(
    (d) =>
      (!declared.has(d.name) && used.has(d.name)) ||
      (d.name === "Option" && (builtin("Map") || builtin("Channel"))),
  );
}
