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

/** The sentence for a link's `data`; undefined where it names no callers. */
export function knownCallers(data: unknown): string | undefined {
  const { callers, targets, possibleLibraries } = record(data);
  if (callers === undefined) return undefined;
  const known = [
    ...list(targets).map(({ key }) => text(key).replace(/^[a-z]+:/, "")),
    ...list(possibleLibraries).map(({ unit, symbol }) =>
      [text(symbol), `(${text(unit)})`].filter(Boolean).join(" "),
    ),
  ].join(", ");
  const from = list(record(callers).from).map(({ file, symbol }) =>
    [text(file), text(symbol)].filter(Boolean).join("#"),
  );
  return from.length
    ? `Possible: ${known}, by the calls the project shows (${from.join(", ")}). Other code may call it too.`
    : `Possible: ${known}, by what the project shows. It may be something else too.`;
}
