// SPDX-License-Identifier: MIT
// The text of a code_graph `explore` answer: call routes among the selected
// symbols, then each symbol's callers, callees and numbered source. It only
// prints the command's facts; every link keeps the certainty it is stored with.

import { shownName } from "../shared/symbol-names.js";
import { knownCallers } from "../graph/known-callers.js";

type Row = Record<string, unknown>;
const record = (v: unknown): Row =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {};
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string =>
  typeof v === "string"
    ? v
    : typeof v === "number" || typeof v === "boolean"
      ? String(v)
      : "";

/** What a symbol is called to a person. */
const named = (s: Row) =>
  shownName({ identity: text(s.identity), name: text(s.name) });
/** A symbol as `name (file:line)`. */
function place(value: unknown): string {
  const s = record(value);
  return `${named(s)} (${text(s.file)}:${text(s.line)})`;
}

/** Where a link leads, by its stored certainty; never a guessed target. */
function target(link: Row): string {
  switch (link.certainty) {
    case "definite":
      // One target, or every target of a call resolved to several.
      return link.target
        ? place(link.target)
        : `all of: ${[
            ...list(link.targets).map((t) => {
              const member = record(t);
              return member.symbol ? place(member.symbol) : text(member.id);
            }),
            ...list(link.libraries).map((l) => {
              const library = record(l);
              return `library ${text(library.unit)}${library.symbol === undefined ? "" : " " + text(library.symbol)}`;
            }),
          ].join(" | ")}`;
    case "library":
      return list(link.libraries)
        .map((l) => {
          const library = record(l);
          return `library ${text(library.unit)}${library.symbol === undefined ? "" : " " + text(library.symbol)} (outside the project)`;
        })
        .join(" | ");
    default: {
      const known = knownCallers(link.data);
      return `unknown${link.targetName ? ` (written ${text(link.targetName)})` : ""}${known ? `. ${known}` : ""}`;
    }
  }
}

function linkLine(
  link: Row,
  direction: "caller" | "callee",
  early: boolean,
): string {
  const at = `${text(link.file)}:${text(link.line)}`;
  if (early) return `  - ${at} → ${text(link.targetName)} [not checked yet]`;
  return direction === "caller"
    ? `  - ${at} in ${place(link.source)} [${text(link.certainty)}]`
    : link.local
      ? `  - ${at} → ${text(record(link.local).name)} (a ${text(record(link.local).through)})`
      : `  - ${at} → ${target(link)} [${text(link.certainty)}]`;
}

/** Project links before library ones, each in source order. */
function bySite(links: unknown[]): Row[] {
  const order = (l: Row) => [
    l.certainty === "library" ? 1 : 0,
    text(l.file),
    Number(l.line),
    Number(l.column),
  ];
  return links.map(record).sort((a, b) => {
    const [x, y] = [order(a), order(b)];
    for (let i = 0; i < x.length; i++)
      if (x[i] !== y[i]) return x[i]! < y[i]! ? -1 : 1;
    return 0;
  });
}

/** The whole explore answer as text; the MCP answer pages it. */
export function exploreText(
  explore: unknown,
  inputs: unknown,
  partial?: { indexedFiles: number; totalFiles: number },
  syntaxOnly?: string,
): string {
  const data = record(explore);
  const out: string[] = [];
  if (syntaxOnly) out.push(syntaxOnly);
  else if (partial)
    out.push(
      `Partial: ${partial.indexedFiles} of ${partial.totalFiles} files indexed, and no index has completed yet. Symbols, callers and callees in files not yet indexed or resolved are missing from this answer, not absent; counts below cover the indexed files only.`,
    );
  const selectors = list(inputs).map(record);
  for (const input of selectors.filter((i) => !list(i.matches).length))
    out.push(
      `Selector ${JSON.stringify(text(input.input))} selected nothing${partial ? " in the files indexed so far" : ""}.${list(input.nearMatches).length ? ` Similar names: ${list(input.nearMatches).map(place).join(", ")}.` : ""}`,
    );
  const symbols = list(data.symbols).map(record);
  if (!syntaxOnly)
    out.push(
      `Explored ${symbols.length} symbol(s). Link certainty: definite → its target, or all of its targets when it has several; library → outside the project; unresolved → unknown. Unresolved and possible calls are never definite.`,
    );
  const routes = list(data.routes).map(record);
  out.push(
    "",
    `## Call routes among the first ${text(record(data.bounds).routeSymbols)} symbols`,
  );
  if (!routes.length)
    out.push(syntaxOnly ? "Not checked yet." : "None within the depth.");
  for (const route of routes)
    out.push(
      `- [${text(route.certainty)}] ${list(route.symbols).map(place).join(" → ")}`,
    );
  for (const item of symbols) {
    const symbol = record(item.symbol);
    const counts = record(item.callerCounts);
    out.push(
      "",
      `## ${named(symbol)} — ${text(symbol.kind)} ${text(symbol.file)}:${text(symbol.line)}-${text(symbol.endLine)} (ref ${text(symbol.id)})`,
      syntaxOnly
        ? `Callers: ${text(counts.possible)}${item.possibleCallersTruncated ? "+" : ""} calls of this name, not checked yet (use action callers)`
        : `Callers: ${text(counts.definite)} definite, ${text(counts.possible)}${item.possibleCallersTruncated ? "+" : ""} possible (unresolved calls with this name; not shown, use action callers)`,
    );
    for (const link of bySite(list(item.callers)))
      out.push(linkLine(link, "caller", !!syntaxOnly));
    out.push(`Callees${item.calleesTruncated ? " (first ones only)" : ""}:`);
    for (const link of bySite(list(item.callees)))
      out.push(linkLine(link, "callee", !!syntaxOnly));
    const source = record(item.source);
    if (!item.source) {
      out.push("Source: not in the stored snapshot.");
      continue;
    }
    const start = Number(source.startLine);
    const width = String(source.endLine).length;
    out.push("```");
    list(source.lines).forEach((line, i) =>
      out.push(`${String(start + i).padStart(width)}  ${text(line)}`),
    );
    out.push("```");
    if (source.truncated)
      out.push(
        `Source cut at line ${text(source.endLine)} of ${text(symbol.endLine)}.`,
      );
  }
  return out.join("\n");
}
