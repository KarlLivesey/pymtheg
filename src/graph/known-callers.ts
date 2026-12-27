// SPDX-License-Identifier: MIT
// What an open link says of the targets it may have: those that the callers
// the project shows hand over, or what the compiler names, in the one sentence
// that the CLI, MCP and Studio print. It never says that these are all.
import { NAMED_BY_COMPILER } from "./target-lists.js";

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const list = (value: unknown) =>
  Array.isArray(value) ? value.map(record) : [];
const text = (value: unknown) => (typeof value === "string" ? value : "");

/** The most targets the sentence names. */
const NAMED = 8;
/** A function that other code cannot call by the name it has in the graph: an
 * unnamed default export, or one inside another. */
const isUnnamed = (name: string) => name === "default" || name.includes("[");

/** The sentence for a link's `data`; undefined where it names neither. */
export function knownCallers(data: unknown): string | undefined {
  const { callers, targets, possibleLibraries, reason } = record(data);
  const byCompiler = callers === undefined && NAMED_BY_COMPILER.has(reason);
  if (callers === undefined && !byCompiler) return undefined;
  const { from, more, of, entry } = record(callers);
  const known = [
    ...list(targets).map(({ key }) => text(key).replace(/^[a-z]+:/, "")),
    ...list(possibleLibraries).map(({ unit, symbol }) =>
      [text(symbol), `(${text(unit)})`].filter(Boolean).join(" "),
    ),
  ];
  const calls = list(from).map(({ file, symbol }) =>
    [text(file), text(symbol)].filter(Boolean).join("#"),
  );
  const shown = calls.length
    ? ` (${calls.join(", ")}${more ? " and more" : ""})`
    : "";
  const left = known.length - NAMED;
  const targetsNamed = `${known.slice(0, NAMED).join(", ")}${left > 0 ? ` and ${left} more` : ""}`;
  if (byCompiler)
    return known.length
      ? `Possible: ${targetsNamed}, which the compiler names. It may be something else too.`
      : undefined;
  if (entry)
    return `Possible: ${targetsNamed}, which the source of the package's entry exports by this name. Build the package for a definite link.`;
  const names = Array.isArray(of) ? of.map(text) : [];
  const functions = names.some(isUnnamed) ? "it" : names.join(" and ");
  return `Possible: ${targetsNamed}, by what the project shows${shown}. ${
    functions
      ? `Other code may call ${functions} too.`
      : "It may be something else too."
  }`;
}
