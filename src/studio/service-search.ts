// SPDX-License-Identifier: MIT
/** The search over everything: the best few records, documents and design
 * declarations for what was typed. Nothing here is kept between searches:
 * records are matched in SQL over their rows, documents and their sections
 * in the revision's own index. Both go in short pieces and stop between them
 * once the caller has gone, so a search given up for the next letter costs
 * the next one nothing. */
import {
  beginningLength,
  type DocumentTitles,
} from "../shared/document-titles.js";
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
  plainText,
  searchWords,
} from "../shared/search-match.js";
import { ticketsOf } from "../shared/ticket-names.js";
import { exactBody, readFresh } from "../architecture/plan-rows.js";
import { planListing } from "../architecture/plan-entity.js";
import type { PlanItem } from "../architecture/schema.js";
import {
  storeActiveRevisionId,
  storeDocumentBeginnings,
  type ArchitectureStore,
} from "../architecture/store.js";
import type { ArchitectureView } from "../architecture/view.js";
import {
  open as openArchitecture,
  type ArchitectureAccess,
} from "../architecture/access.js";
import { outsideOf, type Outside } from "./outside-version.js";
import { recordPickerPage, repeatsRecordIds } from "./service-record-picker.js";
import { revisionView } from "./service-revision-index.js";
import { capture, type SourceCatalogues } from "./service-source-catalogue.js";
import type { SourceCatalogue } from "../architecture/source-contracts.js";

/** The most given of one kind. */
const foundLimit = 12;
/** Records read in one statement, a millisecond or a few. */
const recordsAtOnce = 1_000;
/** How long a search holds the server before anything else has its turn. */
const heldMs = 6;

/** Lets everything else have its turn once this has held the server for a
 * moment, and ends a search that was dropped meanwhile. */
function pauses(signal: AbortSignal) {
  let since = performance.now();
  return () => {
    signal.throwIfAborted();
    if (performance.now() - since < heldMs) return;
    return breathe().then(() => {
      signal.throwIfAborted();
      since = performance.now();
    });
  };
}

interface Ranked {
  rank: number;
  /** Among equals the shorter name first, then as they stand. */
  length: number;
}
const byRank = (a: Ranked, b: Ranked) => a.rank - b.rank || a.length - b.length;
/** Adds `next` to the best so far; one too many says that there are more. */
const keepBest = <T extends Ranked>(best: T[], next: readonly T[]): T[] =>
  [...best, ...next].sort(byRank).slice(0, foundLimit + 1);

type RankedRow = Ranked & {
  document: string;
  position: number;
  /** The ticket it was found by. */
  ticket?: string;
};

const place = (row: RankedRow) => `${row.position} ${row.document}`;

/** What was typed as a plan may have it written, in small letters: with its
 * accents as one letter or as two, and without them. */
function writtenForms(query: string): string[][] {
  const plain = searchWords(query);
  const typed = query
    .trim()
    .replace(/^plan:/i, "")
    .toLowerCase()
    .split(/\s+/)
    .slice(0, plain.length);
  // Taken apart into other words (`a¨b`), only those can be looked for.
  if (!plain.every((word, i) => plainText(typed[i] ?? "") === word))
    return [plain];
  const forms = [
    typed.map((word) => word.normalize("NFC")),
    typed.map((word) => word.normalize("NFD")),
    plain,
  ];
  return [...new Map(forms.map((words) => [words.join(" "), words])).values()];
}

/** Reads the best rows of a piece of the plan, ranked as `matchRank` ranks
 * them: `search_pre` begins with the lower-cased title. A word inside a
 * title (`placeOrder`) counts as within the name here; the page looks
 * closer. The rows as they are written, against every form; or only rows
 * with a letter outside ASCII, each put into the form without accents, which
 * costs a call for each: all they say, or their names alone. */
function rankRows(
  store: ArchitectureStore,
  forms: readonly (readonly string[])[],
  read: "written" | "plain" | "plain names",
  outside: Outside | undefined,
) {
  const plain = read !== "written",
    says = read === "plain names" ? "title" : "search_pre";
  const count = forms[0]!.length;
  const among = (test: (value: string) => string, value: string) =>
    `(${forms.map((_, form) => test(`:${value}_${form}`)).join(" OR ")})`;
  const each = (test: (word: string) => string) =>
    Array.from({ length: count }, (_, i) => among(test, "w" + i)).join(" AND ");
  // Several words can be an ID and its name; joining them costs each row.
  const both = count > 1 ? "lid || ' ' || name" : "name";
  // `LIMIT -1` keeps each step apart, so that a row's texts are made once,
  // and a title's only for a row that matches.
  const statement = store.db.prepare(
    `SELECT document, position, length(title) AS length, CASE
        WHEN ${among((t) => `lid = ${t} OR name = ${t} OR ${both} = ${t}`, "typed")} THEN ${matchRanks.exact}
        WHEN ${among((t) => `instr(lid, ${t}) = 1 OR instr(name, ${t}) = 1 OR instr(${both}, ${t}) = 1`, "typed")} THEN ${matchRanks.prefix}
        WHEN ${each((w) => `instr(' ' || lid || ' ' || name, ' ' || ${w})`)} THEN ${matchRanks.words}
        WHEN ${each((w) => `instr(lid || ' ' || name, ${w})`)} THEN ${matchRanks.name}
        ELSE ${matchRanks.text} END AS rank
     FROM (SELECT *, ${read === "plain names" ? "says" : plain ? "pym_plain(title)" : "substr(says, 1, length(title))"} AS name
        FROM (SELECT rowid AS at, document, position, id, title,
          ${plain ? `pym_plain(${says})` : says} AS says,
          ${plain ? "CASE WHEN length(id) = octet_length(id) THEN lower(id) ELSE pym_plain(id) END" : "lower(id)"} AS lid
          FROM plan_records WHERE rowid > :after AND rowid <= :to AND kind <> 'owner'
          ${plain ? `AND (length(${says}) <> octet_length(${says}) OR length(id) <> octet_length(id))` : ""}
          LIMIT -1) AS found
        WHERE ${each((w) => `instr(says, ${w}) OR instr(lid, ${w})`)}
          ${outside ? `AND ${outside.has("found")}` : ""} LIMIT -1)
     ORDER BY rank, length, at LIMIT :limit`,
  );
  const values: Record<string, string> = { ...outside?.values };
  forms.forEach((words, form) => {
    values[`typed_${form}`] = words.join(" ");
    words.forEach((word, i) => (values[`w${i}_${form}`] = word));
  });
  return (after: number) =>
    statement.all({
      ...values,
      after,
      to: after + recordsAtOnce,
      limit: foundLimit + 1,
    }) as unknown as RankedRow[];
}

/** What else leads to a record, in small letters: the IDs it had before, and
 * the tickets it names. Read once for a revision, as it looks at every
 * record. */
interface OtherNames {
  ids: Map<string, RankedRow[]>;
  tickets: { name: string; ticket: string; row: RankedRow }[];
}
const otherNames = new WeakMap<
  ArchitectureAccess,
  OtherNames & { revision: string }
>();
/** The rows of a piece of the plan that have such names, and these alone: a
 * record can be long. A plan can use a field of that name for something else,
 * which is no list. */
const namingRows = ({ db }: ArchitectureStore) => {
  const list = (field: string) =>
    `CASE json_type(body, '$.${field}') WHEN 'array' THEN json_extract(body, '$.${field}') END`;
  const rows = db.prepare(
    `SELECT document, position, length(title) AS length, ${list("previousIds")} AS ids, ${list("tickets")} AS tickets FROM plan_records WHERE rowid > ? AND rowid <= ? AND (instr(body, '"previousIds"') > 0 OR instr(body, '"tickets"') > 0)`,
  );
  return (after: number) => rows.all(after, after + recordsAtOnce);
};
function addNames(
  { ids, tickets }: OtherNames,
  rows: ReturnType<ReturnType<typeof namingRows>>,
) {
  const listed = (value: unknown) =>
    typeof value === "string" ? (JSON.parse(value) as unknown[]) : [];
  for (const { document, position, length, ...names } of rows) {
    const row = {
      document: String(document),
      position: Number(position),
      length: Number(length),
      rank: matchRanks.prefix,
    };
    for (const id of listed(names.ids)) {
      if (typeof id !== "string") continue;
      ids.set(id.toLowerCase(), [...(ids.get(id.toLowerCase()) ?? []), row]);
    }
    for (const ticket of ticketsOf({ tickets: listed(names.tickets) }))
      tickets.push({ name: ticket.toLowerCase(), ticket, row });
  }
}
/** Every record with such a name that is `query`, or a ticket that begins so. */
const leadingTo = ({ ids, tickets }: OtherNames, query: string) => {
  const typed = query.trim().toLowerCase();
  return [
    ...new Set([
      ...(ids.get(typed) ?? []),
      ...tickets.flatMap(({ name, row }) =>
        name.startsWith(typed) ? row : [],
      ),
    ]),
  ];
};
/** The records that `query` leads to by such a name: the whole of one, or the
 * beginning of a ticket, which comes after the names it is in. */
function namedBy(
  { ids, tickets }: OtherNames,
  query: string,
  /** Whether it is one of those that are looked for at all. */
  isAsked: (row: RankedRow) => boolean,
): RankedRow[] {
  const typed = query.trim().toLowerCase();
  const found = (ids.get(typed) ?? []).filter(isAsked);
  let begun: RankedRow[] = [],
    last: RankedRow | undefined;
  for (const { name, ticket, row } of tickets) {
    if (!name.startsWith(typed) || !isAsked(row)) continue;
    if (name === typed) found.push({ ...row, rank: matchRanks.exact, ticket });
    // A record's tickets follow each other: it takes one place, by the first
    // that begins so.
    else if (row !== last) {
      last = row;
      // Very many can: a longer title than the best have is no better.
      if (begun.length <= foundLimit || row.length < begun.at(-1)!.length)
        begun = keepBest(begun, [{ ...row, rank: matchRanks.name, ticket }]);
    }
  }
  // Each once, by the best of its names.
  const best = new Map<string, RankedRow>();
  for (const row of [...found, ...begun].sort(byRank))
    if (!best.has(place(row))) best.set(place(row), row);
  return [...best.values()];
}

/** One search of records at a time: the next begins when the one before has
 * ended or was dropped, and one dropped while it waited costs nothing. */
const turns = new WeakMap<ArchitectureAccess, Promise<unknown>>();
async function inTurn<T>(
  access: ArchitectureAccess,
  signal: AbortSignal,
  search: () => Promise<T>,
): Promise<T> {
  const before = turns.get(access);
  const mine = (async () => {
    await before?.catch(() => {});
    signal.throwIfAborted();
    return search();
  })();
  turns.set(access, mine);
  return mine;
}

/** The records of the current plan from its rows, or undefined when those
 * cannot answer (they are behind, or an ID is there twice). */
async function searchRows(
  access: ArchitectureAccess,
  { view, store }: { view: ArchitectureView; store: ArchitectureStore },
  query: string,
  signal: AbortSignal,
  notInVersion: string | undefined,
): Promise<Found<FoundRecord> | undefined> {
  const { db } = store;
  const words = searchWords(query);
  /** `read` over the rows of `view`, unless a save has come between. */
  const current = <T>(read: () => T) =>
    readFresh(db, (fresh) =>
      fresh && storeActiveRevisionId(store) === view.id ? read() : undefined,
    );
  const last = current(() =>
    // Of an ID that is there twice only the one that counts is outside.
    notInVersion === undefined && repeatsRecordIds(db, view)
      ? undefined
      : Number(db.prepare("SELECT max(rowid) AS n FROM plan_records").get()!.n),
  );
  if (last === undefined) return;
  const rest = pauses(signal);
  let names = otherNames.get(access);
  if (names?.revision !== view.id) {
    names = { revision: view.id, ids: new Map(), tickets: [] };
    const naming = namingRows(store);
    for (let after = 0; after < last; after += recordsAtOnce) {
      const pause = rest();
      if (pause) await pause;
      const rows = current(() => naming(after));
      if (!rows) return;
      addNames(names, rows);
    }
    otherNames.set(access, names);
  }
  const outside =
    notInVersion === undefined
      ? undefined
      : current(() => outsideOf(store, view, notInVersion));
  if (notInVersion !== undefined && !outside) return;
  let isAsked: (row: RankedRow) => boolean = () => true;
  if (outside) {
    // Before the best are taken: all the best could be in the version.
    const rows = leadingTo(names, query),
      taken = new Set<string>(),
      read = db.prepare(
        `SELECT record.document, record.position FROM json_each(:rows) AS asked CROSS JOIN plan_records AS record ON record.document = asked.value ->> 0 AND record.position = asked.value ->> 1 WHERE ${outside.has("record")}`,
      );
    for (let at = 0; at < rows.length; at += recordsAtOnce) {
      const pause = rest();
      if (pause) await pause;
      const some = rows
        .slice(at, at + recordsAtOnce)
        .map(({ document, position }) => [document, position]);
      const found = current(() =>
        read.all({ ...outside.values, rows: JSON.stringify(some) }),
      );
      if (!found) return;
      for (const { document, position } of found)
        taken.add(`${Number(position)} ${String(document)}`);
    }
    isAsked = (row) => taken.has(place(row));
  }
  let best = keepBest(namedBy(names, query, isAsked), []);
  const search = async (rows: ReturnType<typeof rankRows>) => {
    for (let after = 0; after < last; after += recordsAtOnce) {
      const pause = rest();
      if (pause) await pause;
      const found = current(() => rows(after));
      if (!found) return false;
      // Found again without its accents, a record counts by the better.
      const known = new Set(found.map(place));
      best = keepBest(
        best.filter((row) => {
          if (!known.has(place(row))) return true;
          const again = found.find((other) => place(other) === place(row))!;
          if (row.rank < again.rank) {
            again.rank = row.rank;
            if (row.ticket) again.ticket = row.ticket;
          }
          return false;
        }),
        found,
      );
    }
    return true;
  };
  // As it is written first. Then the rows with accents without them: all they
  // say when little was found, else their names, which come before what many
  // others only say.
  if (!(await search(rankRows(store, writtenForms(query), "written", outside))))
    return;
  const more = best.length > foundLimit ? "plain names" : "plain";
  if (!(await search(rankRows(store, [words], more, outside)))) return;
  return current(() => {
    const body = db.prepare(
      `SELECT ${exactBody("plan_records")} AS body FROM plan_records WHERE document = ? AND position = ?`,
    );
    return {
      items: best
        .slice(0, foundLimit)
        .map(({ document, position, ticket, rank }) => {
          const item = JSON.parse(
            String(body.get(document, position)!.body),
          ) as PlanItem;
          const { id, name, kind, status, summary } = planListing(
            item,
            document,
            position,
          );
          const text = matchPassage(summary, words);
          const found = { id, name, kind, status, text };
          if (!ticket) return found;
          return rank === matchRanks.exact
            ? { ...found, ticket, exact: true as const }
            : { ...found, ticket };
        }),
      more: best.length > foundLimit,
    };
  });
}

export async function searchRecords(
  access: ArchitectureAccess,
  query: string,
  signal: AbortSignal,
  /** Only those that this version does not have, and could. */
  notInVersion?: string,
): Promise<Found<FoundRecord>> {
  const words = searchWords(query);
  if (!words.length) return { items: [], more: false };
  // A save in the middle of it: the plan as it is now is asked again.
  for (let attempt = 0, before = ""; attempt < 4; attempt++) {
    const read = await revisionView(access);
    if (!read) return { items: [], more: false };
    if (!read.view.nativeRows || read.view.id === before) break;
    before = read.view.id;
    const found = await inTurn(access, signal, () =>
      searchRows(access, read, query, signal, notInVersion),
    );
    if (found) return found;
  }
  const page = await recordPickerPage(access, {
    query: words.join(" "),
    scope: "planning",
    exactFirst: true,
    ...(notInVersion === undefined ? {} : { notInVersion }),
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

/** The title of each document that has one, by its path: its first heading; and
 * how each Markdown document begins. */
export async function documentTitles(
  access: ArchitectureAccess,
  revision: string,
  signal: AbortSignal,
): Promise<DocumentTitles> {
  const titles: Record<string, string> = {},
    beginnings: Record<string, string> = {};
  const read = await revisionView(access, revision),
    store = read && (await openArchitecture(access));
  if (!store) return { titles, beginnings };
  const { view } = read;
  const rest = pauses(signal);
  for (const { kind, document, name } of view.residentEntities?.() ??
    view.entities()) {
    const pause = rest();
    if (pause) await pause;
    if (kind === "heading" && !Object.hasOwn(titles, document))
      titles[document] = name.slice(0, longestTitle);
  }
  for (let after: string | null = ""; after !== null; ) {
    const some = storeDocumentBeginnings(
      store,
      view.id,
      after,
      beginningLength,
    );
    for (const [path, text] of some.beginnings) beginnings[path] = text;
    after = some.next;
    const pause = rest();
    if (pause) await pause;
  }
  return { titles, beginnings };
}
const longestTitle = 300;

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
    fragments = new Set<string>();
  const rest = pauses(signal);
  for (const entity of view.residentEntities?.() ?? view.entities()) {
    const pause = rest();
    if (pause) await pause;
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
