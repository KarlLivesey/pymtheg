// SPDX-License-Identifier: MIT
// What an open link says of the callers the project shows: which targets they
// hand over, in the one sentence that the CLI, MCP and Studio print. It never
// says that these are all.
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const list = (value: unknown) =>
  Array.isArray(value) ? value.map(record) : [];
const text = (value: unknown) => (typeof value === "string" ? value : "");

/** The most targets the sentence names. */
const NAMED = 8;
const some = (names: readonly string[], more = 0) => {
  const left = Math.max(0, names.length - NAMED) + more;
  return `${names.slice(0, NAMED).join(", ")}${left ? ` and ${left} more` : ""}`;
};

/** The sentence for a link's `data`; undefined where it names no callers. */
export function knownCallers(data: unknown): string | undefined {
  const { callers, targets, possibleLibraries } = record(data);
  if (callers === undefined) return undefined;
  const { from, more, of } = record(callers);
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
    ? ` (${some(calls, typeof more === "number" ? more : 0)})`
    : "";
  const functions = Array.isArray(of) ? of.map(text).join(" and ") : "";
  return `Possible: ${some(known)}, by what the project shows${shown}. ${
    functions
      ? `Other code may call ${functions} too.`
      : "It may be something else too."
  }`;
}
