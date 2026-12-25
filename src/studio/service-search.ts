// SPDX-License-Identifier: MIT
/** The search over everything: the best few records, documents and design
 * declarations for what was typed. Nothing here is kept between searches:
 * records are matched in SQL over their rows, documents and their sections
 * in the revision's own index. Both go in short pieces and stop between them
 * once the caller has gone, so a search given up for the next letter costs
 * the next one nothing. */
import { setImmediate as breathe } from "node:timers/promises";
import type {
  Found,
  FoundDeclaration,
  FoundDocument,
  FoundRecord,
} from "../shared/search-found.js";
import {
  matchPassage,
  matchRank,
  matchRanks,
  searchWords,
} from "../shared/search-match.js";
import { exactBody, readFresh } from "../architecture/plan-rows.js";
import { planListing } from "../architecture/plan-entity.js";
import type { PlanItem } from "../architecture/schema.js";
import {
  storeActiveRevisionId,
  type ArchitectureStore,
} from "../architecture/store.js";
import type { ArchitectureView } from "../architecture/view.js";
import type { ArchitectureAccess } from "./service-architecture-access.js";
import { recordPickerPage, repeatsRecordIds } from "./service-record-picker.js";
import { revisionView } from "./service-revision-index.js";
import { capture, type SourceCatalogues } from "./service-source-catalogue.js";
import type { SourceCatalogue } from "../architecture/source-contracts.js";

/** The most given of one kind. */
const foundLimit = 12;
/** Records matched before the server looks at anything else. */
const recordsAtOnce = 10_000;
/** Sections matched before it does. */
const sectionsAtOnce = 500;

interface Ranked {
  rank: number;
  /** Among equals the shorter name first, then as they stand. */
  length: number;
}
const byRank = (a: Ranked, b: Ranked) => a.rank - b.rank || a.length - b.length;
/** Adds `next` to the best so far; one too many says that there are more. */
const keepBest = <T extends Ranked>(best: T[], next: readonly T[]): T[] =>
  [...best, ...next].sort(byRank).slice(0, foundLimit + 1);

/** Whether a plan's text is all ASCII, asked once for each revision. */
const asciiPlans = new WeakMap<ArchitectureView, boolean>();
function isAscii(store: ArchitectureStore, view: ArchitectureView) {
  let ascii = asciiPlans.get(view);
  if (ascii === undefined) {
    const other = "length(search_pre) <> octet_length(search_pre)";
    ascii = !store.db
      .prepare(
        `SELECT 1 FROM plan_records WHERE ${other} OR length(id) <> octet_length(id) OR length(title) <> octet_length(title) LIMIT 1`,
      )
      .get();
    asciiPlans.set(view, ascii);
  }
  return ascii;
}

type RankedRow = Ranked & { document: string; position: number };

/** Each row's rank as `matchRank` gives it: `search_pre` begins with the
 * lower-cased title. A word inside a title (`placeOrder`) counts as within
 * the name here; the page looks closer. Text outside ASCII is put into the
 * form that is compared, a call for each; a plan without any is read as it
 * is (`ascii`). */
function rankRows(
  store: ArchitectureStore,
  words: readonly string[],
  ascii: boolean,
) {
  const typed = words.join(" ");
  const plain = (text: string, lower = text) =>
    ascii
      ? lower
      : `CASE WHEN length(${text}) = octet_length(${text}) THEN ${lower} ELSE pym_plain(${text}) END`;
  // Several words can be an ID and its name; joining them costs each row.
  const both = words.length > 1 ? "lid || ' ' || name" : "name";
  const each = (test: (word: string) => string) =>
    words.map((_, i) => test(`:w${i}`)).join(" AND ");
  const statement = store.db.prepare(
    `SELECT document, position, length(title) AS length, CASE
        WHEN lid = :typed OR name = :typed OR ${both} = :typed THEN ${matchRanks.exact}
        WHEN instr(lid, :typed) = 1 OR instr(name, :typed) = 1 OR instr(${both}, :typed) = 1 THEN ${matchRanks.prefix}
        WHEN ${each((w) => `instr(' ' || lid || ' ' || name, ' ' || ${w})`)} THEN ${matchRanks.words}
        WHEN ${each((w) => `instr(lid || ' ' || name, ${w})`)} THEN ${matchRanks.name}
        ELSE ${matchRanks.text} END AS rank
     FROM (SELECT rowid AS at, document, position, title,
        ${plain("search_pre")} AS says, ${plain("id", "lower(id)")} AS lid,
        ${plain("title", "substr(search_pre, 1, length(title))")} AS name
        FROM plan_records WHERE rowid > :after AND rowid <= :to AND kind <> 'owner')
     WHERE ${each((w) => `(instr(says, ${w}) OR instr(lid, ${w}))`)}
     ORDER BY rank, length, at LIMIT :limit`,
  );
  const values = Object.fromEntries(words.map((word, i) => ["w" + i, word]));
  return (after: number) =>
    statement.all({
      ...values,
      typed,
      after,
      to: after + recordsAtOnce,
      limit: foundLimit + 1,
    }) as unknown as RankedRow[];
}

/** The records of the current plan from its rows, or undefined when those
 * cannot answer (they are behind, or an ID is there twice). */
async function searchRows(
  { view, store }: { view: ArchitectureView; store: ArchitectureStore },
  words: readonly string[],
  signal: AbortSignal,
): Promise<Found<FoundRecord> | undefined> {
  const { db } = store;
  /** `read` over the rows of `view`, unless a save has come between. */
  const current = <T>(read: () => T) =>
    readFresh(db, (fresh) =>
      fresh && storeActiveRevisionId(store) === view.id ? read() : undefined,
    );
  const last = current(() =>
    repeatsRecordIds(db, view)
      ? undefined
      : Number(db.prepare("SELECT max(rowid) AS n FROM plan_records").get()!.n),
  );
  if (last === undefined) return;
  const ascii = current(() => isAscii(store, view));
  if (ascii === undefined) return;
  const read = rankRows(store, words, ascii);
  let best: RankedRow[] = [];
  for (let after = 0; after < last; after += recordsAtOnce) {
    if (after) await breathe();
    signal.throwIfAborted();
    const rows = current(() => read(after));
    if (!rows) return;
    best = keepBest(best, rows);
  }
  return current(() => {
    const body = db.prepare(
      `SELECT ${exactBody("plan_records")} AS body FROM plan_records WHERE document = ? AND position = ?`,
    );
    return {
      items: best.slice(0, foundLimit).map(({ document, position }) => {
        const item = JSON.parse(
          String(body.get(document, position)!.body),
        ) as PlanItem;
        const { id, name, kind, status, summary } = planListing(
          item,
          document,
          position,
        );
        return { id, name, kind, status, text: matchPassage(summary, words) };
      }),
      more: best.length > foundLimit,
    };
  });
}

export async function searchRecords(
  access: ArchitectureAccess,
  query: string,
  signal: AbortSignal,
): Promise<Found<FoundRecord>> {
  const words = searchWords(query);
  const read = await revisionView(access);
  if (!read || !words.length) return { items: [], more: false };
  signal.throwIfAborted();
  const found = read.view.nativeRows && (await searchRows(read, words, signal));
  if (found) return found;
  const page = await recordPickerPage(access, {
    query: words.join(" "),
    scope: "planning",
    exactFirst: true,
    offset: 0,
    limit: foundLimit,
  });
  return {
    items: page.items.map(({ id, name, kind, status }) => ({
      id,
      name,
      kind,
      status,
      text: "",
    })),
    more: page.nextOffset !== null,
  };
}

/** Records by ID, for what was opened last: each as it is now, and none for
 * one that is gone. */
export async function namedRecords(
  access: ArchitectureAccess,
  ids: readonly string[],
): Promise<Found<FoundRecord>> {
  const read = await revisionView(access);
  const items = (read ? ids : []).flatMap((id) => {
    const entity = read!.view.entity(id);
    if (!entity?.planning) return [];
    const { name, kind, status, summary } = entity;
    return [{ id, name, kind, status, text: matchPassage(summary, []) }];
  });
  return { items, more: false };
}

/** The name the document reader gives a heading (DocumentReader.tsx). */
const slugOf = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-|-$/g, "") || "section";

/** Documents by path and by their sections: the title, or what it says. */
export async function searchDocuments(
  access: ArchitectureAccess,
  query: string,
  signal: AbortSignal,
): Promise<Found<FoundDocument>> {
  const words = searchWords(query);
  const read = await revisionView(access);
  if (!read || !words.length) return { items: [], more: false };
  const { view } = read;
  let best: (Ranked & FoundDocument)[] = [];
  // Sections of one document follow each other.
  let document = "",
    fragments = new Set<string>(),
    seen = 0;
  for (const entity of view.residentEntities?.() ?? view.entities()) {
    if (++seen % sectionsAtOnce === 0) {
      await breathe();
      signal.throwIfAborted();
    }
    const { kind, document: path, name } = entity;
    if (kind !== "heading" && kind !== "document") continue;
    // Planning records and Studio's own lists are no reading matter.
    if (path.startsWith(".pymtheg") || path.endsWith(".json")) continue;
    if (kind === "document") {
      const file = path.split("/").at(-1)!;
      const rank = matchRank(words, { names: [path, file], path });
      if (rank !== null)
        best = keepBest(best, [
          { rank, length: path.length, path, name: file, text: "" },
        ]);
      continue;
    }
    if (path !== document) {
      document = path;
      fragments = new Set();
    }
    // Sections of the same title are told apart as the reader does it.
    const base = slugOf(name);
    let fragment = base;
    for (let n = 2; fragments.has(fragment); n++) fragment = `${base}-${n}`;
    fragments.add(fragment);
    const rank = matchRank(words, {
      names: [name],
      text: entity.searchText,
    });
    if (rank === null) continue;
    const text = entity.summary.slice(entity.summary.indexOf("\n") + 1);
    best = keepBest(best, [
      {
        rank,
        length: name.length,
        path,
        name,
        fragment,
        text: rank === matchRanks.text ? matchPassage(text, words) : "",
      },
    ]);
  }
  return {
    items: best.slice(0, foundLimit).map(({ path, name, fragment, text }) => ({
      path,
      name,
      text,
      ...(fragment === undefined ? {} : { fragment }),
    })),
    more: best.length > foundLimit,
  };
}

/** The declarations of the design files being read, for every search that
 * waits for them: one given up does not begin the reading again. */
const reading = new WeakMap<SourceCatalogues, Promise<SourceCatalogue>>();
function declarations(sources: SourceCatalogues, signal: AbortSignal) {
  let shared = reading.get(sources);
  if (!shared) {
    shared = capture(sources, new AbortController().signal).finally(() =>
      reading.delete(sources),
    );
    reading.set(sources, shared);
  }
  return new Promise<SourceCatalogue>((resolve, reject) => {
    const stop = () => reject(signal.reason as Error);
    signal.addEventListener("abort", stop, { once: true });
    shared
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", stop));
  });
}

export async function searchDeclarations(
  sources: SourceCatalogues,
  query: string,
  signal: AbortSignal,
): Promise<Found<FoundDeclaration>> {
  const words = searchWords(query);
  const { entries } = await declarations(sources, signal);
  signal.throwIfAborted();
  const best = entries
    .flatMap((entry) => {
      const { name, file, signature: text } = entry;
      const rank = matchRank(words, { names: [name], path: file, text });
      return rank === null ? [] : [{ rank, length: name.length, entry }];
    })
    .sort(byRank);
  return {
    items: best
      .slice(0, foundLimit)
      .map(({ entry: { name, kind, file, signature, start } }) => ({
        name,
        kind,
        file,
        signature,
        start,
      })),
    more: best.length > foundLimit,
  };
}
