// SPDX-License-Identifier: MIT
/** Candidate code for planning records, found from the records' own words.
 *
 * A record's title and note are split into words and matched against each
 * declaration's name (camelCase and snake_case split into words) and its
 * documentation comment. Two words match when one begins with the other
 * (tab and tabs, normalize and normalized). A rarer word weighs more: its
 * weight is the inverse of how many declarations it matches. A word found
 * in a name weighs twice one found only in a doc comment. Each candidate
 * names the words that matched, so an agent can judge it. Candidates are
 * suggestions to review; linking stays an explicit `add`.
 *
 * Declarations are streamed from the graph twice (once to weigh the words,
 * once to rank), so memory holds the records' words and a few candidates
 * per record, never the program. */
import type { ArchitectureEntity } from "./schema.js";
import { kindFits, namesCode } from "./code-links-select.js";
import { graphView, openGraph, syncGraph } from "./code-links-graph.js";
import {
  planningRecords,
  projectRoot,
  readLinks,
  selectRecord,
  withStore,
} from "./code-links-store.js";
import {
  CodeLinkError,
  codeLinkSchema,
  type CodeLinkOptions,
  type GraphSummary,
  type SymbolSummary,
} from "./code-links-types.js";
import * as graphStore from "../graph/store.js";

/** Candidates kept per record. */
export const candidatesPerRecord = 5;
/** Words shorter than this are not compared. */
const shortest = 3;

/** The words of a text: split at camelCase and snake_case boundaries and at
 * anything that is not a letter or digit, lower-cased. */
export function wordsOf(text: string): string[] {
  return text
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => [...word].length >= shortest);
}

export interface LinkCandidatesInput extends CodeLinkOptions {
  /** One record (ID or exact title); default every record with no link. */
  record?: string;
}
export interface LinkCandidate extends SymbolSummary {
  score: number;
  /** The record's words found in the declaration's name and doc comment. */
  nameWords: string[];
  docWords: string[];
}
export interface RecordCandidates {
  id: string;
  title: string;
  kind: string;
  candidates: LinkCandidate[];
}
export interface LinkCandidatesResult {
  schema: typeof codeLinkSchema;
  candidateRecords: RecordCandidates[];
  graph: GraphSummary | null;
  message: string;
}

interface Ranked {
  id: string;
  score: number;
  nameWords: string[];
  docWords: string[];
}

/** The record words a declaration word matches: equal, or one begins with
 * the other. */
function matcher(words: Iterable<string>) {
  const exact = new Set(words);
  const longer = new Map<string, string[]>();
  for (const word of exact) {
    const letters = [...word];
    for (let n = shortest; n < letters.length; n++) {
      const prefix = letters.slice(0, n).join("");
      longer.set(prefix, [...(longer.get(prefix) ?? []), word]);
    }
  }
  return (token: string): string[] => {
    const found = new Set(longer.get(token) ?? []);
    const letters = [...token];
    for (let n = shortest; n <= letters.length; n++) {
      const prefix = letters.slice(0, n).join("");
      if (exact.has(prefix)) found.add(prefix);
    }
    return [...found];
  };
}

/** Which record words a declaration's name and doc comment hold. */
function matchedWords(
  match: (token: string) => string[],
  row: { name: string; doc: string },
) {
  const name = new Set<string>();
  const doc = new Set<string>();
  const nameTokens = wordsOf(row.name);
  let namedTokens = 0;
  for (const token of nameTokens) {
    const found = match(token);
    if (found.length) namedTokens++;
    for (const word of found) name.add(word);
  }
  if (row.doc)
    for (const token of new Set(wordsOf(row.doc)))
      for (const word of match(token)) if (!name.has(word)) doc.add(word);
  return { name, doc, nameTokens: nameTokens.length, namedTokens };
}

export async function linkCandidates(
  input: LinkCandidatesInput = {},
): Promise<LinkCandidatesResult> {
  const root = await projectRoot(input.root);
  return withStore(root, false, input.writer, async (store) => {
    const records = planningRecords(store);
    const links = readLinks(store);
    let chosen: ArchitectureEntity[];
    if (input.record !== undefined) {
      const one = selectRecord(records, input.record);
      if (!one.ok)
        throw new CodeLinkError(
          "invalid-input",
          one.matches.length
            ? `“${input.record}” names several planning records; use a record ID.`
            : `No planning record “${input.record}”.`,
        );
      chosen = [one.record];
    } else {
      const linked = new Set(links.map((l) => l.record));
      chosen = [];
      for (const r of records.each())
        if (!linked.has(r.id) && !r.conflictOf) chosen.push(r);
    }
    const wordsOfRecord = chosen.map(
      (r) => new Set(wordsOf(`${r.name}\n${r.summary}`)),
    );
    // Each word, and the records that use it.
    const usedBy = new Map<string, number[]>();
    wordsOfRecord.forEach((words, index) => {
      for (const word of words)
        usedBy.set(word, [...(usedBy.get(word) ?? []), index]);
    });
    const result = (
      ranked: Ranked[][],
      graph: GraphSummary | null,
      summarize: (id: string) => SymbolSummary | undefined,
    ): LinkCandidatesResult => ({
      schema: codeLinkSchema,
      candidateRecords: chosen.map((r, index) => ({
        id: r.id,
        title: r.name,
        kind: r.kind,
        candidates: (ranked[index] ?? []).flatMap((c) => {
          const symbol = summarize(c.id);
          return symbol
            ? [
                {
                  ...symbol,
                  reason: [
                    c.nameWords.length
                      ? `name has ${c.nameWords.join(", ")}`
                      : "",
                    c.docWords.length
                      ? `doc comment has ${c.docWords.join(", ")}`
                      : "",
                  ]
                    .filter(Boolean)
                    .join("; "),
                  score: Math.round(c.score * 100) / 100,
                  nameWords: c.nameWords,
                  docWords: c.docWords,
                },
              ]
            : [];
        }),
      })),
      graph,
      message:
        "Candidates share words with each record's title and note; they are suggestions to review, never applied. Link the right one with add (record and the candidate's ref).",
    });
    if (!chosen.length || !usedBy.size)
      return result([], null, () => undefined);
    const { summary } = await syncGraph(root, input);
    const graph = openGraph(root);
    if (!graph) return result([], summary, () => undefined);
    try {
      return graphStore.readCommandSnapshot(graph, () => {
        const match = matcher(usedBy.keys());
        // Pass 1: how many declarations each word matches.
        const matches = new Map<string, number>();
        let declarations = 0;
        for (const row of graphStore.symbolWordRows(graph)) {
          declarations++;
          const { name, doc } = matchedWords(match, row);
          for (const word of [...name, ...doc])
            matches.set(word, (matches.get(word) ?? 0) + 1);
        }
        const weight = (word: string) =>
          Math.log((declarations + 1) / ((matches.get(word) ?? 0) + 1));
        // Pass 2: each record's best few declarations.
        const linkedTo = new Map<string, Set<string>>();
        for (const l of links)
          linkedTo.set(
            l.record,
            (linkedTo.get(l.record) ?? new Set()).add(l.hint.graphId),
          );
        const ranked: Ranked[][] = chosen.map(() => []);
        for (const row of graphStore.symbolWordRows(graph)) {
          const found = matchedWords(match, row);
          if (!found.name.size && !found.doc.size) continue;
          const touched = new Set<number>();
          for (const word of [...found.name, ...found.doc])
            for (const index of usedBy.get(word) ?? []) touched.add(index);
          for (const index of touched) {
            const record = chosen[index]!;
            if (linkedTo.get(record.id)?.has(row.id)) continue;
            const words = wordsOfRecord[index]!;
            const nameWords = [...found.name].filter((w) => words.has(w));
            const docWords = [...found.doc].filter((w) => words.has(w));
            // A doc comment alone must share two words to count.
            if (!nameWords.length && docWords.length < 2) continue;
            const score =
              nameWords.reduce((sum, w) => sum + weight(w), 0) +
              docWords.reduce((sum, w) => sum + weight(w) / 2, 0) +
              // Of two names with the same words, the one they fill.
              (found.nameTokens
                ? (0.5 * found.namedTokens) / found.nameTokens
                : 0) +
              (namesCode(record.kind) && kindFits(record.kind, row.kind)
                ? 0.5
                : 0);
            const kept = ranked[index]!;
            if (
              kept.length === candidatesPerRecord &&
              score <= kept[kept.length - 1]!.score
            )
              continue;
            kept.push({ id: row.id, score, nameWords, docWords });
            kept.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
            if (kept.length > candidatesPerRecord) kept.pop();
          }
        }
        const view = graphView(graph, summary.failedFiles);
        return result(ranked, summary, (id) => {
          const symbol = graphStore.getSymbol(graph, id);
          return symbol ? view.summarize(symbol) : undefined;
        });
      });
    } finally {
      graphStore.close(graph);
    }
  });
}
