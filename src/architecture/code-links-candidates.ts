// SPDX-License-Identifier: MIT
/** Candidate code for planning records, found from the records' own words.
 *
 * A record's title and note are split into words and matched against each
 * declaration's name (camelCase and snake_case split into words) and its
 * documentation comment. Two words match when one begins with the other
 * (tab and tabs, normalize and normalized); an equal word weighs more than
 * one that only begins the same way. A rarer word weighs more: a name word
 * by how few names it matches, a doc word by how few doc comments it
 * matches, at six tenths of a name word's weight. A word in the rest
 * of the declaration's identity (a method's owner type) counts half a name
 * word, and one only in its folders or file name a quarter. Words are
 * compared singular (families, family), and a word most of the plan's
 * records share weighs less. A record whose title or note names a
 * declaration exactly (a compound identifier) points to it strongly.
 * A name the record's words fill
 * entirely ranks above one they only touch. Each candidate
 * names the words that matched, so an agent can judge it. Candidates are
 * suggestions to review; linking stays an explicit `add`.
 *
 * Declarations are streamed from the graph twice (once to weigh the words,
 * once to rank), so memory holds the records' words and a few candidates
 * per record, never the program. */
import type { FrozenEntity } from "./schema.js";
import { kindFits, namesCode } from "./code-links-select.js";
import { graphView, openGraph } from "./code-links-graph.js";
import { resolveAll } from "./code-links-resolve.js";
import {
  planningRecords,
  projectRoot,
  readLinks,
  selectRecord,
  withReadStore,
} from "./code-links-store.js";
import {
  CodeLinkError,
  codeLinkSchema,
  type CodeLinkOptions,
  type GraphSummary,
  type SymbolSummary,
} from "./code-links-types.js";
import * as graphStore from "../graph/store.js";
import { nearLinkedCode } from "./code-links-near.js";
import { planRecord, planRowsFresh } from "./plan-rows.js";
import { claimLanguage, discoverLanguages } from "../graph/registry.js";

/** Candidates kept per record. */
export const candidatesPerRecord = 5;
/** What the record's planned structure adds: a symbol it points to
 * directly (a member, caller or callee of linked code, or that code
 * itself), or a word match in the file of a linked part or sibling. */
const nearSymbolBonus = 8;
/** A record whose title or note names a declaration exactly (a compound
 * identifier such as `planItemsIn` or `tab_width_at`). */
const namedBonus = 8;

/** The compound identifiers a text names: camelCase, PascalCase with
 * more than one word, or snake_case; plain words are not names. */
function namedIn(text: string): Set<string> {
  const names = new Set<string>();
  for (const [token] of text.matchAll(/[\p{L}_$][\p{L}\p{N}_$]*/gu))
    if (/\p{Ll}\p{Lu}|[\p{L}\p{N}]_[\p{L}\p{N}]/u.test(token)) names.add(token);
  return names;
}
const nearFileBonus = 3;
/** Evidence about code that does not implement what a record describes
 * counts for less: test code (by its language's own rule) for a record
 * that is not a test, and a data member (a field, variable or constant)
 * for a record that names no code (a requirement, decision, …). */
const testCodeFactor = 0.4;
const dataMemberFactor = 0.5;
const dataMembers = new Set([
  "field",
  "property",
  "variant",
  "enum-member",
  "const",
  "constant",
  "static",
  "var",
  "variable",
]);
/** Words shorter than this are not compared. */
const shortest = 3;

/** A word's singular: `families` is `family`, `records` is `record`
 * (`class`, `status` and `analysis` keep their s). Other endings (ranking,
 * normalized) are left to the prefix match. */
function singular(word: string): string {
  if (word.length > 4 && word.endsWith("ies")) return word.slice(0, -3) + "y";
  if (word.length > 3 && /[^su]s$/.test(word) && !word.endsWith("is"))
    return word.slice(0, -1);
  return word;
}

/** The words of a text: split at camelCase and snake_case boundaries and at
 * anything that is not a letter or digit, lower-cased and singular. */
export function wordsOf(text: string): string[] {
  return text
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => [...word].length >= shortest)
    .map(singular);
}

export interface LinkCandidatesInput extends CodeLinkOptions {
  /** One record (ID or exact title); default the first records with no
   * link (`candidateRecordBound` of them), in plan order. */
  record?: string;
  /** Without `record`: start after this record (an ID a page named as
   * `nextAfter`) rather than at the first. */
  after?: string;
}
/** How many records with no link one call ranks, in plan order. */
export const candidateRecordBound = 100;
/** Where the next call starts (`nextAfter`): the last record ranked, by
 * its place in plan order and its ID. */
const cursorOf = (at: number, id: string) => `${at}:${id}`;
function readCursor(after: string) {
  const parts = /^(\d+):(plan:.+)$/.exec(after);
  if (!parts)
    throw new CodeLinkError(
      "invalid-input",
      `after “${after}” is not a nextAfter a candidates answer gave; call candidates without after to start again from the first record with no link.`,
    );
  return { at: Number(parts[1]), id: parts[2]! };
}
export interface LinkCandidate extends SymbolSummary {
  score: number;
  /** The record's words found in the declaration's name, the rest of its
   * identity (its owner) and its doc comment. */
  nameWords: string[];
  ownerWords: string[];
  docWords: string[];
  /** The record's words in the folders and file the declaration is in. */
  pathWords: string[];
  /** The record's title or note names the declaration exactly. */
  named: boolean;
  /** How the declaration meets the record's planned location, if it does:
   * named as planned, in the planned file, or under the planned folder. */
  planned: string | null;
  /** Why the record's planned structure points here, if it does. */
  near: string | null;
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
  /** Records with no link after those ranked, in plan order. */
  recordsLeft: number;
  /** The last record ranked, while records are left: `after` for the
   * next call. */
  nextAfter: string | null;
  graph: GraphSummary | null;
  message: string;
}

interface Ranked {
  id: string;
  /** The stable order of equal scores: path, qualified name, offset. */
  file: string;
  identity: string;
  start: number;
  score: number;
  nameWords: string[];
  ownerWords: string[];
  docWords: string[];
  pathWords: string[];
  named: boolean;
  planned: string | null;
  near: string | null;
}

/** Higher score first; equal scores by path, qualified name and offset,
 * so one commit always ranks the same way (graph IDs are not ordered). */
const ranking = (a: Ranked, b: Ranked) =>
  b.score - a.score ||
  (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) ||
  (a.identity < b.identity ? -1 : a.identity > b.identity ? 1 : 0) ||
  a.start - b.start;

/** A word that only begins like the record's word counts this much. */
const prefixFactor = 0.7;

/** The record words a declaration word matches (equal, or one begins with
 * the other), each with its factor: 1 when equal. */
function matcher(words: Iterable<string>) {
  const prefixes = new Map<string, { exact: boolean; longer: string[] }>();
  for (const word of new Set(words)) {
    let prefix = "";
    let length = 0;
    for (const letter of word) {
      prefix += letter;
      length++;
      if (length < shortest) continue;
      let entry = prefixes.get(prefix);
      if (!entry) {
        entry = { exact: false, longer: [] };
        prefixes.set(prefix, entry);
      }
      if (prefix === word) entry.exact = true;
      else entry.longer.push(word);
    }
  }
  return (token: string): Map<string, number> => {
    const found = new Map<string, number>();
    for (const word of prefixes.get(token)?.longer ?? [])
      found.set(word, prefixFactor);
    let prefix = "";
    let length = 0;
    for (const letter of token) {
      prefix += letter;
      length++;
      if (length < shortest) continue;
      const entry = prefixes.get(prefix);
      if (!entry) break;
      if (entry.exact) found.set(prefix, prefix === token ? 1 : prefixFactor);
      if (!entry.longer.length) break;
    }
    return found;
  };
}

/** The best factor of each record word found among `tokens`. */
function found(
  match: (token: string) => Map<string, number>,
  tokens: Iterable<string>,
) {
  const words = new Map<string, number>();
  let matchedTokens = 0;
  for (const token of tokens) {
    const hits = match(token);
    if (hits.size) matchedTokens++;
    for (const [word, factor] of hits)
      words.set(word, Math.max(words.get(word) ?? 0, factor));
  }
  return { words, matchedTokens };
}

/** A path without its folders and extension: a module named by its file
 * is named by the file, not by every folder above it. */
const baseName = (name: string) =>
  name.includes("/")
    ? name.slice(name.lastIndexOf("/") + 1).replace(/\.[^.]*$/, "")
    : name;

/** Only names and doc comments contribute to word frequencies. */
function matchedNameAndDoc(
  match: (token: string) => Map<string, number>,
  row: { name: string; doc: string },
) {
  const nameTokens = wordsOf(baseName(row.name));
  const name = found(match, nameTokens);
  const doc = found(match, row.doc ? new Set(wordsOf(row.doc)) : []);
  return { nameTokens, name, doc: doc.words };
}

/** Which record words a declaration's name, owner and doc comment hold. */
function matchedWords(
  match: (token: string) => Map<string, number>,
  row: { name: string; identity: string; doc: string },
  /** Whose words a name fills (`filled`): by default `match`'s. */
  fill?: (token: string) => Map<string, number>,
) {
  const { nameTokens, name, doc } = matchedNameAndDoc(match, row);
  const own = new Set(nameTokens);
  const ownerTokens = row.name.includes("/")
    ? []
    : wordsOf(row.identity).filter((token) => !own.has(token));
  const owner = found(match, ownerTokens);
  for (const word of name.words.keys()) owner.words.delete(word);
  return {
    name: name.words,
    owner: owner.words,
    doc,
    filled: nameTokens.length
      ? (fill
          ? nameTokens.filter((token) => fill(token).size).length
          : name.matchedTokens) / nameTokens.length
      : 0,
  };
}

export async function linkCandidates(
  input: LinkCandidatesInput = {},
): Promise<LinkCandidatesResult> {
  const root = await projectRoot(input.root);
  return withReadStore(root, input, async (store) => {
    const records = planningRecords(store);
    const links = readLinks(store);
    const recordWords = (r: FrozenEntity) =>
      new Set(wordsOf(`${r.name}\n${r.summary}`));
    let chosen: FrozenEntity[];
    let left = 0;
    // The last record ranked, by its place in plan order.
    let last = -1;
    let fillWords: Set<string> | undefined;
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
      // The first records with no link after the cursor, in plan order;
      // the rest are counted, not ranked: a call stays bounded however
      // large the design. A ranking is the one every record with no link
      // ranked together would give: what a name fills (`filled`) is read
      // against all their words, kept as a set of words alone.
      const linked = new Set(links.map((l) => l.record));
      const cursor =
        input.after === undefined ? undefined : readCursor(input.after);
      fillWords = new Set();
      // Where the cursor's record is now, and whether it names one
      // definition still (a duplicate's second is `conflictOf` it).
      let at: number | undefined;
      let twice = false;
      let position = 0;
      for (const r of records.each()) {
        if (cursor && r.id === cursor.id) at = position;
        if (cursor && r.conflictOf === cursor.id) twice = true;
        if (!linked.has(r.id) && !r.conflictOf)
          for (const word of recordWords(r)) fillWords.add(word);
        position++;
      }
      const from = !cursor ? -1 : at !== undefined && !twice ? at : cursor.at;
      chosen = [];
      position = 0;
      for (const r of records.each()) {
        const here = position++;
        if (here <= from || linked.has(r.id) || r.conflictOf) continue;
        if (chosen.length < candidateRecordBound) {
          chosen.push(r);
          last = here;
        } else left++;
      }
    }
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
                    c.named ? "the record names it" : "",
                    c.planned ?? "",
                    c.nameWords.length
                      ? `name has ${c.nameWords.join(", ")}`
                      : "",
                    c.ownerWords.length
                      ? `owner has ${c.ownerWords.join(", ")}`
                      : "",
                    c.near ?? "",
                    c.docWords.length
                      ? `doc comment has ${c.docWords.join(", ")}`
                      : "",
                    c.pathWords.length
                      ? `path has ${c.pathWords.join(", ")}`
                      : "",
                  ]
                    .filter(Boolean)
                    .join("; "),
                  score: Math.round(c.score * 100) / 100,
                  nameWords: c.nameWords,
                  ownerWords: c.ownerWords,
                  docWords: c.docWords,
                  pathWords: c.pathWords,
                  named: c.named,
                  planned: c.planned,
                  near: c.near,
                },
              ]
            : [];
        }),
      })),
      recordsLeft: left,
      nextAfter: left ? cursorOf(last, chosen.at(-1)!.id) : null,
      graph,
      message:
        "Candidates share words with each record's title and note; they are suggestions to review, never applied. Link the right one with add (record and the candidate's ref)." +
        (left
          ? ` These are the first ${chosen.length} records with no link, in plan order; ${left} more have none. Link the right ones with one add (links); the last page of this answer gives nextAfter, with which candidates ranks the next ${Math.min(left, candidateRecordBound)}.`
          : ""),
    });
    if (!chosen.length) return result([], null, () => undefined);
    // Each record's linked symbols as the graph has them now (a moved or
    // re-indexed symbol by its current ID), as check resolves them.
    const { resolved, graph: summary } = await resolveAll(
      root,
      links,
      records,
      input,
    );
    // Without a code index there is nothing to rank. Keep the page and
    // sync summary, but skip weighing the plan and loading the languages.
    const graph = openGraph(root);
    if (!graph) return result([], summary, () => undefined);
    try {
      const wordsOfRecord = chosen.map(recordWords);
      const namesOfRecord = chosen.map((r) =>
        namedIn(`${r.name}\n${r.summary}`),
      );
      // Where each record is planned to live (`location`): a symbol named as
      // planned counts as the record naming it; its planned file or folder
      // is evidence of place.
      const rows = store && planRowsFresh(store.db) ? store.db : null;
      const plannedAt = chosen.map((r) =>
        rows
          ? planRecord(rows, r.id.replace(/^plan:/, ""))?.location
          : undefined,
      );
      const plannedName = plannedAt.map((at) =>
        at?.symbol ? at.symbol.split(/[.:#]/).at(-1)! : undefined,
      );
      const namedBy = new Map<string, number[]>();
      namesOfRecord.forEach((names, index) => {
        for (const name of [...names, plannedName[index]])
          if (name) namedBy.set(name, [...(namedBy.get(name) ?? []), index]);
      });
      // A word most of the plan's records use (a phrase every note repeats)
      // tells none of them apart: it weighs less, down to a tenth.
      const inRecords = new Map<string, number>();
      let planned = 0;
      for (const r of records.each())
        if (!r.conflictOf) {
          planned++;
          for (const word of recordWords(r))
            inRecords.set(word, (inRecords.get(word) ?? 0) + 1);
        }
      const planWeight = (word: string) => {
        const share = (inRecords.get(word) ?? 0) / Math.max(planned, 1);
        return planned < 3 || share <= 0.5 ? 1 : Math.max(0.1, 2 * (1 - share));
      };
      // Each word, and the records that use it.
      const usedBy = new Map<string, number[]>();
      wordsOfRecord.forEach((words, index) => {
        for (const word of words)
          usedBy.set(word, [...(usedBy.get(word) ?? []), index]);
      });
      const linkedTo = new Map<string, Set<string>>();
      for (const r of resolved)
        linkedTo.set(
          r.link.record,
          (linkedTo.get(r.link.record) ?? new Set()).add(
            r.current?.graphId ?? r.link.hint.graphId,
          ),
        );
      // Which files are test code, by each language's own rule.
      const languages = await discoverLanguages();
      const tests = new Map<string, boolean>();
      const testCode = (file: string) => {
        let test = tests.get(file);
        if (test === undefined) {
          try {
            test = !!claimLanguage(languages, file)?.testFile?.(file);
          } catch {
            test = false;
          }
          tests.set(file, test);
        }
        return test;
      };
      return graphStore.readCommandSnapshot(graph, () => {
        const match = matcher(usedBy.keys());
        const fill = fillWords && matcher(fillWords);
        // Pass 1: how many declarations each word matches.
        const inNames = new Map<string, number>();
        const inDocs = new Map<string, number>();
        let names = 0;
        let docs = 0;
        for (const row of graphStore.symbolWordRows(graph)) {
          names++;
          if (row.doc) docs++;
          const { name, doc } = matchedNameAndDoc(match, row);
          for (const word of name.words.keys())
            inNames.set(word, (inNames.get(word) ?? 0) + 1);
          for (const word of doc.keys())
            inDocs.set(word, (inDocs.get(word) ?? 0) + 1);
        }
        const nameWeight = (word: string) =>
          Math.log((names + 1) / ((inNames.get(word) ?? 0) + 1));
        // A doc comment describes the declaration in prose, as a record
        // does: its words weigh nearly as much as name words.
        const docWeight = (word: string) =>
          Math.log((docs + 1) / ((inDocs.get(word) ?? 0) + 1)) * 0.6;
        // Pass 2: each record's best few declarations.
        // Code near each record's linked parent, parts, siblings and
        // planned connections (`code-links-near.ts`).
        const near = nearLinkedCode(
          store && planRowsFresh(store.db) ? store.db : null,
          graph,
          chosen,
          linkedTo,
        );
        const nearBy = new Map<string, number[]>();
        near.forEach((n, index) => {
          for (const id of n.symbols.keys())
            nearBy.set(id, [...(nearBy.get(id) ?? []), index]);
        });
        const ranked: Ranked[][] = chosen.map(() => []);
        for (const row of graphStore.symbolWordRows(graph)) {
          const hit = matchedWords(match, row, fill);
          const nearRecords = nearBy.get(row.id) ?? [];
          const naming = namedBy.get(row.name) ?? [];
          if (
            !hit.name.size &&
            !hit.owner.size &&
            !hit.doc.size &&
            !nearRecords.length &&
            !naming.length
          )
            continue;
          const touched = new Set<number>([...nearRecords, ...naming]);
          for (const word of [
            ...hit.name.keys(),
            ...hit.owner.keys(),
            ...hit.doc.keys(),
          ])
            for (const index of usedBy.get(word) ?? []) touched.add(index);
          let path: Map<string, number> | undefined;
          for (const index of touched) {
            const record = chosen[index]!;
            if (linkedTo.get(record.id)?.has(row.id)) continue;
            const words = wordsOfRecord[index]!;
            const nameWords = [...hit.name.keys()].filter((w) => words.has(w));
            const ownerWords = [...hit.owner.keys()].filter((w) =>
              words.has(w),
            );
            const docWords = [...hit.doc.keys()].filter(
              (w) => words.has(w) && !hit.name.has(w) && !hit.owner.has(w),
            );
            const named = namesOfRecord[index]!.has(row.name);
            const at = plannedAt[index];
            const planned =
              at?.symbol &&
              (row.name === plannedName[index] || row.identity === at.symbol)
                ? "named as planned"
                : at?.path && row.file === at.path
                  ? "in the planned file"
                  : at?.path &&
                      row.file.startsWith(at.path.replace(/\/+$/, "") + "/")
                    ? "under the planned folder"
                    : null;
            const nearSymbol = near[index]!.symbols.get(row.id);
            // Without a name word, two other words must match to count,
            // unless the record's planned structure points here.
            if (
              !nearSymbol &&
              !named &&
              planned !== "named as planned" &&
              !nameWords.length &&
              ownerWords.length + docWords.length < 2
            )
              continue;
            // A path can improve the score but cannot qualify a declaration.
            // Match it once, only when at least one record needs a score.
            if (!path) {
              path = found(
                match,
                wordsOf(row.file.replace(/\.[^./]*$/, "")),
              ).words;
              for (const word of hit.name.keys()) path.delete(word);
              for (const word of hit.owner.keys()) path.delete(word);
            }
            const pathWords = [...path.keys()].filter(
              (w) => words.has(w) && !hit.doc.has(w),
            );
            const nearFile = nearSymbol
              ? undefined
              : near[index]!.files.get(row.file);
            const sum = (
              list: string[],
              weight: (w: string) => number,
              factors: Map<string, number>,
            ) =>
              list.reduce(
                (total, w) =>
                  total + weight(w) * factors.get(w)! * planWeight(w),
                0,
              );
            const weight =
              (record.kind !== "test" && testCode(row.file)
                ? testCodeFactor
                : 1) *
              (!namesCode(record.kind) && dataMembers.has(row.kind)
                ? dataMemberFactor
                : 1);
            const score =
              weight *
              (sum(nameWords, nameWeight, hit.name) +
                sum(ownerWords, nameWeight, hit.owner) / 2 +
                sum(docWords, docWeight, hit.doc) +
                // Folders and file name: weak evidence of where it lives.
                sum(pathWords, nameWeight, path) / 4 +
                // Of two names with the same words, the one they fill.
                hit.filled +
                (namesCode(record.kind) && kindFits(record.kind, row.kind)
                  ? 0.5
                  : 0) +
                (nearSymbol ? nearSymbolBonus : nearFile ? nearFileBonus : 0) +
                (named || planned === "named as planned" ? namedBonus : 0) +
                (planned === "in the planned file"
                  ? nearFileBonus
                  : planned === "under the planned folder"
                    ? nearFileBonus / 2
                    : 0));
            const kept = ranked[index]!;
            const candidate: Ranked = {
              id: row.id,
              file: row.file,
              identity: row.identity,
              start: row.start,
              // Sums of the same weights in another order can differ in the
              // last bits; rounded, equal evidence ties.
              score: Math.round(score * 1e6) / 1e6,
              nameWords,
              ownerWords,
              docWords,
              pathWords,
              named,
              planned,
              near: nearSymbol ?? nearFile ?? null,
            };
            if (
              kept.length === candidatesPerRecord &&
              ranking(candidate, kept[kept.length - 1]!) >= 0
            )
              continue;
            kept.push(candidate);
            kept.sort(ranking);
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
