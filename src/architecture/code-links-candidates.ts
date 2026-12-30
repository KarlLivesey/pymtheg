// SPDX-License-Identifier: MIT
/** Candidate code for planning records, found from the records' own words.
 *
 * A record's title and note are split into words and looked for in what each
 * declaration says of itself: its name (camelCase and snake_case split into
 * words), the rest of its identity (a method's owner), its documentation
 * comment, its folders and file, and its own text, without that of the
 * declarations it holds: a module is not whatever is in it. A word weighs by
 * how few declarations have it, so that words found everywhere say next to
 * nothing without any list of them; one more time says less than the first;
 * and a long text has to say a word more often than a short one (the BM25F
 * measure of text search). The words of the title weigh twice those of the
 * note, and a word most of the plan's records share weighs less. A record
 * whose title or note names a declaration exactly (a compound identifier)
 * points to it strongly, and so does what the plan says of its place.
 * Each candidate names the words that matched, the strongest first, so that
 * whoever reads it can judge it. Candidates are suggestions to review; linking
 * stays an explicit `add`.
 *
 * Declarations are streamed from the graph a file at a time, twice (once to
 * weigh the words, once to rank; of a project of ordinary size the counts are
 * kept in between), so memory holds the records' words and a few candidates
 * per record, never the program. */
import type { FrozenEntity } from "./schema.js";
import { kindFits, namesCode } from "../shared/plan-code-kinds.js";
import { graphView } from "./code-links-graph.js";
import { openGraph } from "./stored-graph.js";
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
import { namedIn, wordCounter, wordsOf, type WordCount } from "./code-words.js";

/** Candidates kept per record. */
export const candidatesPerRecord = 5;
/** What the record's planned structure adds: a symbol it points to
 * directly (a member, caller or callee of linked code, or that code
 * itself), or a word match in the file of a linked part or sibling. */
const nearSymbolBonus = 2;
/** A record whose title or note names a declaration exactly (a compound
 * identifier such as `planItemsIn` or `tab_width_at`). */
const namedBonus = 4;

const nearFileBonus = 1;
/** Evidence about code that does not implement what a record describes
 * counts for less: test code (by its language's own rule) for a record
 * that is not a test, and a data member (a field, variable or constant)
 * for a record that names no code (a requirement, decision, …). */
const testCodeFactor = 0.25;
const dataMemberFactor = 0.25;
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
/** What a declaration says of itself, by where it says it: how much a word
 * weighs there, and how far a longer one has to say it more often (0 not at
 * all, 1 in proportion). */
const places = {
  name: { weight: 3, long: 0.3 },
  owner: { weight: 2, long: 0.5 },
  doc: { weight: 1, long: 0.75 },
  body: { weight: 0.5, long: 0.75 },
  path: { weight: 0.5, long: 0.3 },
};
type Place = keyof typeof places;
const placeNames = Object.keys(places) as Place[];
/** How soon saying a word again adds little. */
const enoughSaid = 2;
/** What the note's words weigh beside the title's. */
const noteFactor = 0.5;
/** A suggestion fits clearly from this much on, one word of the title that a
 * single declaration has being 1. On six projects the right one was among
 * the first five of 58 in 100 lists from here on, of 23 in 100 below. */
const clearFit = 0.7;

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
  /** The record's words in the declaration's own text. */
  bodyWords: string[];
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
  /** Whether the first of them fits clearly; else they are only what comes
   * nearest. */
  clear: boolean;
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
  /** The record's words by where they were found, the strongest first. */
  words: Record<Place, string[]>;
  /** The same as the declaration writes them. */
  written: Record<Place, string[]>;
  /** Those places, the strongest first. */
  strongest: Place[];
  named: boolean;
  planned: string | null;
  near: string | null;
}

/** Higher score first; equal scores by path, qualified name and offset,
 * so one commit always ranks the same way (graph IDs are not ordered). */
type Placed = Pick<Ranked, "score" | "file" | "identity" | "start">;
const ranking = (a: Placed, b: Placed) =>
  b.score - a.score ||
  (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) ||
  (a.identity < b.identity ? -1 : a.identity > b.identity ? 1 : 0) ||
  a.start - b.start;

/** A path without its folders and extension: a module named by its file
 * is named by the file, not by every folder above it. */
const baseName = ({ name, file }: { name: string; file: string }) =>
  name.includes("/") || name === file
    ? name.slice(name.lastIndexOf("/") + 1).replace(/\.[^.]*$/, "")
    : name;

interface Declaration {
  row: graphStore.SymbolWords;
  /** Its text without that of the declarations it holds. */
  own: string[];
}
/** Every declaration with its own text, a file at a time. */
function* declarations(
  graph: graphStore.SqliteGraphStore,
): Generator<Declaration> {
  let file: graphStore.SymbolWords[] = [];
  for (const row of graphStore.symbolWordRows(graph)) {
    if (file.length && file[0]!.file !== row.file) {
      yield* ownTexts(graph, file);
      file = [];
    }
    file.push(row);
  }
  if (file.length) yield* ownTexts(graph, file);
}
function* ownTexts(
  graph: graphStore.SqliteGraphStore,
  rows: graphStore.SymbolWords[],
): Generator<Declaration> {
  const text = graphStore.fileSnapshot(graph, rows[0]!.file)?.text ?? "";
  // Each before what it holds.
  rows.sort((a, b) => a.start - b.start || b.end - a.end);
  for (const [i, row] of rows.entries()) {
    const own: string[] = [];
    let at = row.start;
    for (let j = i + 1; j < rows.length && rows[j]!.start < row.end; j++) {
      const held = rows[j]!;
      if (held.start < at || held.end > row.end) continue;
      own.push(text.slice(at, held.start));
      at = held.end;
    }
    own.push(text.slice(at, row.end));
    yield { row, own };
  }
}

/** What a declaration says of the counted words, by place. */
function saidBy(
  count: (texts: Iterable<string>) => WordCount,
  { row, own }: Declaration,
): Record<Place, WordCount> {
  const name = baseName(row);
  const inName = new Set(wordsOf(name));
  // Its text begins with its name: that is said already.
  const [head = "", ...rest] = own;
  // A module is named by its file, and its identity is its path.
  const module = row.name.includes("/") || row.name === row.file;
  const path = row.file.replace(/\.[^./]*$/, "");
  return {
    name: count([name]),
    owner: count(
      module ? [] : wordsOf(row.identity).filter((word) => !inName.has(word)),
    ),
    doc: count([row.doc]),
    body: count([head.replace(row.name, " "), ...rest]),
    path: count([module ? path.slice(0, path.lastIndexOf("/") + 1) : path]),
  };
}

interface Counted {
  row: graphStore.SymbolWords;
  said: Record<Place, WordCount>;
}
/** Some megabytes. */
const countedAtMost = 10_000;
function* countedAgain(
  graph: graphStore.SqliteGraphStore,
  count: (texts: Iterable<string>) => WordCount,
): Generator<Counted> {
  for (const declaration of declarations(graph))
    yield { row: declaration.row, said: saidBy(count, declaration) };
}

const placeSaid: Record<Place, string> = {
  name: "its name has",
  owner: "what it belongs to has",
  doc: "its comment has",
  body: "its text has",
  path: "its path has",
};
/** Why it is suggested: the two strongest reasons, each with the words that
 * say most. */
function reasonOf(c: Ranked): string {
  return [
    ...(c.named ? ["the record names it"] : []),
    ...(c.planned ? [c.planned] : []),
    ...(c.near ? [c.near] : []),
    ...c.strongest.map(
      (place) =>
        `${placeSaid[place]} ${c.written[place].slice(0, 3).join(", ")}`,
    ),
  ]
    .slice(0, 2)
    .join("; ");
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
      // ranked together would give.
      const linked = new Set(links.map((l) => l.record));
      const cursor =
        input.after === undefined ? undefined : readCursor(input.after);
      // Where the cursor's record is now, and whether it names one
      // definition still (a duplicate's second is `conflictOf` it).
      let at: number | undefined;
      let twice = false;
      let position = 0;
      for (const r of records.each()) {
        if (cursor && r.id === cursor.id) at = position;
        if (cursor && r.conflictOf === cursor.id) twice = true;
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
      clear = Infinity,
    ): LinkCandidatesResult => ({
      schema: codeLinkSchema,
      candidateRecords: chosen.map((r, index) => ({
        id: r.id,
        title: r.name,
        kind: r.kind,
        clear: (ranked[index]?.[0]?.score ?? 0) >= clear,
        candidates: (ranked[index] ?? []).flatMap((c) => {
          const symbol = summarize(c.id);
          return symbol
            ? [
                {
                  ...symbol,
                  reason: reasonOf(c),
                  score: Math.round(c.score * 100) / 100,
                  nameWords: c.words.name,
                  ownerWords: c.words.owner,
                  docWords: c.words.doc,
                  pathWords: c.words.path,
                  bodyWords: c.words.body,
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
      const inTitle = chosen.map((r) => new Set(wordsOf(r.name)));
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
      // A word other records of the plan use as well (a phrase every note
      // repeats) tells them apart the less, the more of them do.
      const inRecords = new Map<string, number>();
      let planned = 0;
      for (const r of records.each())
        if (!r.conflictOf) {
          planned++;
          for (const word of recordWords(r))
            inRecords.set(word, (inRecords.get(word) ?? 0) + 1);
        }
      const planWeight = (word: string) =>
        planned < 3
          ? 1
          : 1 - (Math.max(1, inRecords.get(word) ?? 0) - 1) / planned;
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
        const count = wordCounter(usedBy.keys());
        // Pass 1: how many declarations have each word, and how much they say
        // in each place.
        const having = new Map<string, number>();
        const total = { name: 0, owner: 0, doc: 0, body: 0, path: 0 };
        const saying = { ...total };
        let all = 0;
        // What is counted is kept for the second pass, up to so many: reading
        // the text again takes as long as the first time.
        let counted: Counted[] | undefined = [];
        for (const declaration of declarations(graph)) {
          all++;
          const { row } = declaration;
          const said = saidBy(count, declaration);
          const has = new Set<string>();
          for (const place of placeNames) {
            const { found, length } = said[place];
            if (!length) continue;
            total[place] += length;
            saying[place]++;
            for (const word of found.keys()) has.add(word);
          }
          for (const word of has) having.set(word, (having.get(word) ?? 0) + 1);
          if (has.size || nearBy.has(row.id) || namedBy.has(row.name))
            counted?.push({ row, said });
          if (counted && counted.length > countedAtMost) counted = undefined;
        }
        const usual = (place: Place) => total[place] / (saying[place] || 1);
        /** How much a word weighs that so many declarations have. */
        const rare = (n: number) => Math.log(1 + (all - n + 0.5) / (n + 0.5));
        const rarity = new Map(
          [...having].map(([word, n]) => [word, rare(n) * planWeight(word)]),
        );
        // Pass 2: each record's best few declarations.
        const ranked: Ranked[][] = chosen.map(() => []);
        for (const { row, said } of counted ?? countedAgain(graph, count)) {
          /** How much it says of each word, in each place and in all. */
          const says = new Map<string, Partial<Record<Place, number>>>();
          const sums = new Map<string, number>();
          for (const place of placeNames) {
            const { found, length } = said[place];
            const { weight, long } = places[place];
            const by = weight / (1 - long + (long * length) / usual(place));
            for (const [word, times] of found) {
              const much = times * by;
              const at = says.get(word);
              if (at) at[place] = much;
              else says.set(word, { [place]: much });
              sums.set(word, (sums.get(word) ?? 0) + much);
            }
          }
          const nearRecords = nearBy.get(row.id) ?? [];
          const naming = namedBy.get(row.name) ?? [];
          const touched = new Set<number>([...nearRecords, ...naming]);
          for (const word of says.keys())
            for (const index of usedBy.get(word) ?? []) touched.add(index);
          for (const index of touched) {
            const record = chosen[index]!;
            if (linkedTo.get(record.id)?.has(row.id)) continue;
            const words = [...wordsOfRecord[index]!].filter((word) =>
              says.has(word),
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
            // unless the record's planned structure points here. A path can
            // improve the score but cannot qualify a declaration.
            if (
              !nearSymbol &&
              !named &&
              planned !== "named as planned" &&
              !words.some((word) => says.get(word)!.name) &&
              words.filter((word) => {
                const { path = 0 } = says.get(word)!;
                return sums.get(word)! > path;
              }).length < 2
            )
              continue;
            const nearFile = nearSymbol
              ? undefined
              : near[index]!.files.get(row.file);
            const weight =
              (record.kind !== "test" && testCode(row.file)
                ? testCodeFactor
                : 1) *
              (!namesCode(record.kind) && dataMembers.has(row.kind)
                ? dataMemberFactor
                : 1);
            /** What a word adds: the less, the more is said of it. */
            const worth = (word: string) =>
              (rarity.get(word)! *
                (inTitle[index]!.has(word) ? 1 : noteFactor)) /
              (enoughSaid + sums.get(word)!);
            const score =
              weight *
              (words.reduce(
                (sum, word) => sum + worth(word) * sums.get(word)!,
                0,
              ) +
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
            const place = {
              file: row.file,
              identity: row.identity,
              start: row.start,
              // Sums of the same weights in another order can differ in the
              // last bits; rounded, equal evidence ties.
              score: Math.round(score * 1e6) / 1e6,
            };
            if (
              kept.length === candidatesPerRecord &&
              ranking(place, kept[kept.length - 1]!) >= 0
            )
              continue;
            const adds = (word: string, where: Place) =>
              worth(word) * (says.get(word)![where] ?? 0);
            const found = Object.fromEntries(
              placeNames.map((where) => [
                where,
                words
                  .filter((word) => adds(word, where) > 0)
                  .sort((a, b) => adds(b, where) - adds(a, where)),
              ]),
            ) as Ranked["words"];
            const inAll = (where: Place) =>
              found[where].reduce((sum, word) => sum + adds(word, where), 0);
            kept.push({
              ...place,
              id: row.id,
              words: found,
              written: Object.fromEntries(
                placeNames.map((where) => [
                  where,
                  [
                    ...new Set(
                      found[where].map((word) => said[where].as.get(word)!),
                    ),
                  ],
                ]),
              ) as Ranked["written"],
              strongest: placeNames
                .filter((where) => found[where].length)
                .sort((a, b) => inAll(b) - inAll(a)),
              named,
              planned,
              near: nearSymbol ?? nearFile ?? null,
            });
            kept.sort(ranking);
            if (kept.length > candidatesPerRecord) kept.pop();
          }
        }
        const view = graphView(graph, summary.failedFiles);
        return result(
          ranked,
          summary,
          (id) => {
            const symbol = graphStore.getSymbol(graph, id);
            return symbol ? view.summarize(symbol) : undefined;
          },
          clearFit * rare(1),
        );
      });
    } finally {
      graphStore.close(graph);
    }
  });
}
