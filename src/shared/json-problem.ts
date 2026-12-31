// SPDX-License-Identifier: MIT
/** Why `JSON.parse` refused `text`, as " at line L, column C: reason":
 * the reason without the parser's own position wording, so a message that
 * names a file reads as that file's problem wherever it is shown. */
export function jsonProblem(text: string, error: unknown): string {
  const message = String((error as Error)?.message ?? error);
  const reason = message
    .replace(/\s*in JSON at position \d+.*$/s, "")
    .replace(/\s*\(line \d+ column \d+\)/, "")
    // Of a short text it quotes the whole, and says once more what is wrong.
    .replace(/, (\.\.\.)?".*"(\.\.\.)? is not valid JSON$/s, "");
  const at = /position (\d+)/.exec(message);
  if (!at) return `: ${reason}`;
  const before = text.replace(/^\uFEFF/, "").slice(0, Number(at[1]));
  const line = before.split("\n").length;
  const column = before.length - before.lastIndexOf("\n");
  return ` at line ${line}, column ${column}: ${reason}`;
}
