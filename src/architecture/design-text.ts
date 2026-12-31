// SPDX-License-Identifier: MIT
/** The committed text form of a project's design data, `.pymtheg/design/`.
 *
 * It is the copy teammates share through Git: the head documents, plan
 * versions, code links and the recorded changes of both, one fact per file
 * so that edits to different records, versions or links merge cleanly:
 *
 *   documents/<path>           each head document, verbatim, except the native plan
 *   plan/document.json         the native plan without its records (`items: []`)
 *   plan/order                 its record IDs in plan order, one per line (union merge)
 *   plan/records/<id>.json     one planning record
 *   versions/<id>/version.json a plan version (its record identity, no digest)
 *   versions/<id>/entries/<item>.json  one item in that version
 *   links/<id>.json            one code link (removed ones too)
 *   history/<id>.json          one recorded change (never edited)
 *
 * The native plan is split only when its text is the canonical
 * `JSON.stringify(plan, null, 2)`, so it is rebuilt byte for byte; any other
 * text is kept verbatim under `documents/`. The planning store is a local
 * copy of this folder. */
import {
  mkdirSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  readdirSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join, sep } from "node:path";
import { hash } from "../shared/identity.js";
import { compareText } from "../shared/order.js";
import { compareRecordedChanges } from "../storage/recorded-history.js";
import { designDataSchema, type DesignData } from "./history.js";
import { jsonProblem } from "../shared/json-problem.js";
import { invalidPlanProblem } from "./plan-text.js";
import { designFolder, designFolderFiles } from "../storage/layout.js";
import { fileDigest, folderDigest, readFolderText } from "./design-folder.js";
import {
  ArchitectureConflict,
  nativePlanDocuments,
  nativePlanPath,
  pageRecords,
  planPagePath,
  sourceRegistryPath,
} from "./import-merge.js";
import type { z } from "zod";
import {
  canonicalFrom,
  canonicalPlanItem,
  planItemSchema,
  planSchema,
  type ArchitectureDocument,
} from "./schema.js";

/** Relative path in the design folder → file text. */
export type DesignText = Map<string, string>;
export interface DesignContent {
  documents: ArchitectureDocument[];
  design: DesignData;
}

/** Record IDs and version IDs as portable file names: [A-Za-z0-9_-] kept, other UTF-8 bytes as %XX. */
const plainName = /^[A-Za-z0-9_-]*$/;
export const fileName = (id: string) =>
  plainName.test(id)
    ? id
    : [...Buffer.from(id, "utf8")]
        .map((b) =>
          /[A-Za-z0-9_-]/.test(String.fromCharCode(b))
            ? String.fromCharCode(b)
            : "%" + b.toString(16).toUpperCase().padStart(2, "0"),
        )
        .join("");
/** Why `id` cannot name a design file or folder (with `suffix` added), or
 * null: its encoded name must fit the common 255-byte file name limit, so
 * it is refused before anything is saved rather than when the design text
 * is written. */
export function fileNameProblem(id: string, what: string, suffix = "") {
  const bytes = Buffer.byteLength(fileName(id) + suffix);
  return bytes > 255
    ? `${what} is too long to name a design file: encoded, it takes ${bytes} bytes and the limit is 255. Choose a shorter name; letters, digits, "-" and "_" take one byte each, other characters three to twelve.`
    : null;
}
/** Why a native plan record of this index cannot name its design file
 * (`plan/records/<ID>.json`), or null. The native plan is `plan.json` or
 * its pages among `documents` (plan-pages.ts). */
export function planRecordNameProblem(
  entities: Iterable<{
    id: string;
    conflictOf?: string | undefined;
    document: string;
  }>,
  documents: readonly ArchitectureDocument[],
): string | null {
  const native = new Set(
    nativePlanDocuments(
      documents.map((d) => d.path),
      () => documents.find((d) => d.path === sourceRegistryPath)?.text,
    ),
  );
  for (const entity of entities) {
    const id = entity.conflictOf ?? entity.id;
    if (!native.has(entity.document) || !id.startsWith("plan:")) continue;
    const record = id.slice("plan:".length);
    const problem = fileNameProblem(
      record,
      `The record ID ${JSON.stringify(record)}`,
      ".json",
    );
    if (problem) return problem;
  }
  return null;
}
const pretty = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
const line = (value: unknown) => JSON.stringify(value) + "\n";
const parseJson = (value: string | null) =>
  value === null ? undefined : (JSON.parse(value) as unknown);

export const designText = (
  content: DesignContent,
  /** The native plan already split from `documents` (a load's, as
   * `parseDesignText` made it), so it is not split again. */
  plan = splitNativePlan(content.documents),
): DesignText => new Map(designTextFiles(content, plan));

/** `designText`'s files one at a time, in its order: the plan's record
 * files are made as they are read, so a reader that needs each only once
 * (a comparison, a digest) holds none of them. */
export function* designTextFiles(
  { documents, design }: DesignContent,
  plan: (SplitPlan & { paths: string[] }) | null,
  /** Without the plan's record files (a caller that has them already). */
  records = true,
): Generator<[string, string]> {
  yield* Object.entries(designFolderFiles);
  const split = new Set(plan?.paths);
  for (const document of documents)
    if (!split.has(document.path))
      yield ["documents/" + document.path, document.text];
  if (plan) yield* planFileEntries(plan, records);
  yield* designDataText(design);
}

/** The files of one head document: the native plan in one document
 * (`plan.json`) split into its record files when its text is canonical,
 * any other document verbatim. */
export function documentText(document: ArchitectureDocument): DesignText {
  const plan =
    document.path === nativePlanPath ? splitPlan(document.text) : null;
  return plan
    ? planFiles(plan)
    : new Map([["documents/" + document.path, document.text]]);
}

/** A native plan as its files hold it: its own fields (`items: []`) and
 * its records in plan order. */
export interface SplitPlan {
  document: Record<string, unknown>;
  items: { id: string }[];
}

/** The plan files of a split plan. */
export const planFiles = (plan: SplitPlan): DesignText =>
  new Map(planFileEntries(plan));
/** `planFiles` one at a time. */
function* planFileEntries(
  plan: SplitPlan,
  records = true,
): Generator<[string, string]> {
  yield ["plan/document.json", pretty(plan.document)];
  yield ["plan/order", planOrder(plan.items)];
  if (records)
    for (const item of plan.items) yield [recordFile(item), recordText(item)];
}
/** A record's file in the text form. */
export const recordFile = (item: { id: string }) =>
  `plan/records/${fileName(item.id)}.json`;
/** A record's file's text, as every write makes it. */
export const recordText = (item: { id: string }) =>
  pretty(canonicalPlanItem(item));
/** Whether two records make the same file (`recordText`): one that differs
 * only in the order of its fields is the same record. A record the plan-item
 * schema refuses keeps its own text, so two such are the same only when
 * their JSON is. */
export const sameRecordFile = (a: { id: string }, b: { id: string }) =>
  JSON.stringify(a) === JSON.stringify(b) || recordText(a) === recordText(b);
/** The `plan/order` text of records in plan order. */
export const planOrder = (items: readonly { id: string }[]) =>
  items.map((i) => fileName(i.id) + "\n").join("");

/**
 * The native plan of a revision's `documents` (plan-pages.ts), split as one
 * plan whether it is kept in `plan.json` or in pages, with the paths it was
 * read from; null when it has none or is not split: a document not in its
 * canonical text, pages whose own fields differ, or a record ID twice. The
 * folder never holds page boundaries; loading it makes pages again
 * (`nativePlanText`).
 */
export function splitNativePlan(
  documents: readonly ArchitectureDocument[],
): (SplitPlan & { paths: string[] }) | null {
  const text = new Map(documents.map((d) => [d.path, d.text]));
  const paths = nativePlanDocuments([...text.keys()], () =>
    text.get(sourceRegistryPath),
  );
  if (!paths.length) return null;
  const plan = joinPlans(paths.map((path) => splitPlan(text.get(path)!)));
  return plan && { ...plan, paths };
}

/** One plan of the splits of a native plan's documents, in plan order;
 * null unless each is split with the same own fields and no record ID
 * repeats. */
export function joinPlans(splits: readonly (SplitPlan | null)[]) {
  if (!splits.length || splits.some((s) => !s)) return null;
  const fields = JSON.stringify(splits[0]!.document);
  if (splits.some((s) => JSON.stringify(s!.document) !== fields)) return null;
  const items = splits.flatMap((s) => s!.items);
  if (new Set(items.map((i) => fileName(i.id))).size !== items.length)
    return null;
  return { document: splits[0]!.document, items };
}

/** The native plan documents a split plan is kept in: `plan.json` up to
 * one page of records, else pages of `pageRecords` in plan order, skipping
 * page paths other documents (`taken`) hold. */
export function nativePlanText(
  plan: SplitPlan,
  taken: ReadonlySet<string>,
): (ArchitectureDocument & { value: unknown })[] {
  const page = (path: string, items: readonly unknown[]) => {
    const value = { ...plan.document, items };
    return { path, text: JSON.stringify(value, null, 2), value };
  };
  if (plan.items.length <= pageRecords)
    return [page(nativePlanPath, plan.items)];
  const pages = [];
  for (let at = 0, n = 1; at < plan.items.length; at += pageRecords, n++) {
    while (taken.has(planPagePath(n))) n++;
    pages.push(page(planPagePath(n), plan.items.slice(at, at + pageRecords)));
  }
  return pages;
}

/** The files of the design data: plan versions, code links and history. */
export function designDataText(design: DesignData): DesignText {
  const files: DesignText = new Map();
  const records = new Map(design.records.map((r) => [r.id, r]));
  // One file per entry, and a header without the record's digest (it is
  // the last recorded change's), so adding different items merges cleanly.
  // An entry's file is its own: it is made without its version's.
  for (const version of design.planVersions) {
    const record = design.records.find(
      (r) => r.kind === "plan-version" && r.key === version.id,
    );
    files.set(
      `versions/${fileName(version.id)}/version.json`,
      pretty({ ...version, ...(record ? { record: record.id } : {}) }),
    );
  }
  for (const e of design.planVersionEntries)
    files.set(
      `versions/${fileName(e.version)}/entries/${fileName(e.item)}.json`,
      line({
        item: e.item,
        position: e.position,
        group: e.group,
        state: e.state,
        reason: e.reason,
        baseline: parseJson(e.baseline),
        links: parseJson(e.links),
      }),
    );
  for (const link of design.codeLinks) {
    const previous = records.get(link.id)?.previous;
    files.set(
      `links/${fileName(link.id)}.json`,
      pretty({
        id: link.id,
        key: link.key,
        removed: link.removed,
        ...(previous === undefined ? {} : { previous }),
        body: JSON.parse(link.body) as unknown,
      }),
    );
  }
  for (const change of design.changes)
    files.set(`history/${fileName(change.id)}.json`, line(change));
  return files;
}

export function splitPlan(text: string): SplitPlan | null {
  let plan: { items?: unknown };
  try {
    plan = JSON.parse(text) as { items?: unknown };
  } catch {
    return null;
  }
  if (
    !plan ||
    typeof plan !== "object" ||
    !Array.isArray(plan.items) ||
    JSON.stringify(plan, null, 2) !== text
  )
    return null;
  const items = plan.items as { id: string }[];
  const ids = items.map((i) =>
    i && typeof i.id === "string" ? fileName(i.id) : "",
  );
  if (ids.includes("") || new Set(ids).size !== ids.length) return null;
  return { document: { ...plan, items: [] }, items };
}

/**
 * The plan files that differ between two plan texts, each split as
 * `documentText` splits it: the files to make (`made`) and the record files
 * that go (`gone`). A record file is made from its item alone, so only the
 * items whose JSON differs are made again; the output is the same as
 * splitting `after` in full. Null when either text is not split
 * (`splitPlan`).
 */
export function planTextChanges(
  before: string,
  after: string,
): { made: DesignText; gone: Set<string> } | null {
  const a = splitPlan(before),
    b = splitPlan(after);
  if (!a || !b) return null;
  const made: DesignText = new Map();
  if (JSON.stringify(a.document) !== JSON.stringify(b.document))
    made.set("plan/document.json", pretty(b.document));
  if (planOrder(a.items) !== planOrder(b.items))
    made.set("plan/order", planOrder(b.items));
  const held = new Map(a.items.map((i) => [i.id, i]));
  for (const item of b.items) {
    const was = held.get(item.id);
    if (!was || !sameRecordFile(was, item))
      made.set(`plan/records/${fileName(item.id)}.json`, recordText(item));
  }
  const now = new Set(b.items.map((i) => i.id));
  const gone = new Set(
    a.items
      .filter((i) => !now.has(i.id))
      .map((i) => `plan/records/${fileName(i.id)}.json`),
  );
  return { made, gone };
}

/** Where `plan/order` and `plan/records/` disagree: a record file the order
 * does not name (a hand-resolved merge that dropped its line), a name in
 * the order with no file, or a file holding another record's ID. Each is
 * a sentence naming the file and how to fix it; none when they agree. */
/** Record files parsed once for a folder's text, by path: the check of the
 * plan's files and its parse read each record file once. A folder's text
 * is not changed once read (each load reads it into a new map), so the
 * parses kept for a map stay its own. */
const parsedFiles = new WeakMap<DesignText, Map<string, unknown>>();

export function planFileProblems(files: DesignText): string[] {
  const parsed = new Map<string, unknown>();
  parsedFiles.set(files, parsed);
  const records = [...files.keys()]
    .filter((p) => /^plan\/records\/[^/]+\.json$/.test(p))
    .map((p) => p.slice("plan/records/".length, -".json".length));
  const order = (files.get("plan/order") ?? "").split("\n").filter(Boolean);
  if (!records.length && !files.has("plan/order")) return [];
  const listed = new Set(order),
    present = new Set(records);
  const problems: string[] = [];
  for (const name of records.sort(compareText)) {
    if (!listed.has(name))
      problems.push(
        `plan/records/${name}.json is not in plan/order (add the line "${name}" to keep the record, or delete the file to drop it)`,
      );
    let id: unknown;
    try {
      const path = `plan/records/${name}.json`;
      const record = JSON.parse(files.get(path)!) as { id?: unknown };
      parsed.set(path, record);
      id = record?.id;
    } catch {
      id = undefined;
    }
    if (typeof id === "string" && fileName(id) !== name)
      problems.push(
        `plan/records/${name}.json holds record ${JSON.stringify(id)} (rename the file to ${fileName(id)}.json, or fix its id)`,
      );
  }
  for (const name of order)
    if (!present.has(name))
      problems.push(
        `plan/order names ${name} but plan/records/${name}.json is missing (restore the file, or remove the line)`,
      );
  return problems;
}

/** A version entry as stored: its baseline and links as JSON text. */
const entry = (
  version: string,
  e: Record<string, unknown>,
): DesignData["planVersionEntries"][number] => ({
  ...(e as unknown as DesignData["planVersionEntries"][number]),
  version,
  baseline: e.baseline === undefined ? null : JSON.stringify(e.baseline),
  links: e.links === undefined ? null : JSON.stringify(e.links),
});

/** A version entry row as the design data holds it. */
const entrySchema = designDataSchema.shape.planVersionEntries.element;

/** Refuses design file `path` when `schema` refuses its value, naming the
 * file and the first problem. */
function validFile(path: string, schema: z.ZodType, value: unknown) {
  const valid = schema.safeParse(value);
  if (valid.success) return valid;
  const issue = valid.error.issues[0]!;
  const field = issue.path.join(".");
  throw Error(
    `${designFolder}/${path} is not valid: ${field ? `${field}: ` : ""}${issue.message}. Nothing was loaded.`,
  );
}

/** Rebuilds documents and design data from the text form. Throws on text
 * that is not a whole design (unreadable JSON, a missing record). */
export const parseDesignText = (
  files: DesignText,
  taken?: ReadonlySet<string>,
): DesignContent => parseDesignWithPlan(files, taken).content;

/** A native plan joined from its record files: its documents' paths, and
 * each document's text with the value it was made from (`withKnownJson`). */
export type JoinedPlan = SplitPlan & {
  paths: string[];
  values: (readonly [string, unknown])[];
};

/** `parseDesignText`, with the native plan it joined from the record files
 * (as `splitNativePlan` would split its documents again; null with none),
 * so a load renders it without splitting it again (`designText`). */
export function parseDesignWithPlan(
  files: DesignText,
  /** Paths the folder cannot show (a private source's documents): a plan
   * loaded in pages skips them as it skips the folder's own. */
  taken: ReadonlySet<string> = new Set(),
  /** Give `recordDigests` too. */
  recordDigests = false,
): {
  content: DesignContent;
  plan: JoinedPlan | null;
  /** Asked for (a load's render), with a joined plan: each of its
   * records' file in the store's own text (`planFileEntries`), as its
   * digest, or null where it is the folder's file; made from the schema's
   * reading of the record that checks it. */
  recordDigests?: (string | null)[];
} {
  const documents: ArchitectureDocument[] = [];
  const read = (path: string) => {
    const text = files.get(path);
    if (text === undefined) throw Error(`Design text is missing ${path}`);
    return text;
  };
  const json = (path: string) => {
    const text = read(path);
    const parsed = parsedFiles.get(files)?.get(path);
    if (parsed !== undefined) return parsed as Record<string, unknown>;
    try {
      return JSON.parse(text) as Record<string, unknown>;
    } catch (error) {
      throw Error(
        `${designFolder}/${path} is not valid JSON${jsonProblem(text, error)}. Nothing was loaded.`,
        { cause: error },
      );
    }
  };
  for (const [path, text] of files)
    if (path.startsWith("documents/")) {
      const document = path.slice("documents/".length);
      // A document naming the plan schema is a plan: one invalid record
      // would hide the rest.
      const problem = invalidPlanProblem(path, text);
      if (problem)
        throw Error(`${designFolder}/${problem} Nothing was loaded.`);
      documents.push({ path: document, text });
    }
  // Record files without the plan's own document would be no plan at all.
  if (
    !files.has("plan/document.json") &&
    [...files.keys()].some((p) => p.startsWith("plan/"))
  )
    throw Error(
      `${designFolder}/plan/document.json is missing, so the plan's records in ${designFolder}/plan/ cannot be read. Nothing was loaded.`,
    );
  let plan: JoinedPlan | null = null;
  let digestsOut: (string | null)[] | undefined;
  if (files.has("plan/document.json")) {
    const own = json("plan/document.json");
    const order = read("plan/order").split("\n").filter(Boolean);
    if (new Set(order).size !== order.length)
      throw Error("Design text plan/order names a record twice");
    // Each file is checked here, by its name: a record the plan schema
    // refuses would make the whole plan document read as no plan.
    validFile("plan/document.json", planSchema, { ...own, items: [] });
    const digests: (string | null)[] = [];
    const items = order.map((name) => {
      const path = `plan/records/${name}.json`;
      const record = json(path) as { id: string };
      const valid = validFile(path, planItemSchema, record);
      // The store holds each record in the form every writer gives it
      // (`recordText`), whatever form its file has: what a load stores does
      // not depend on the folder's bytes.
      const own = canonicalFrom(record, valid);
      if (recordDigests) {
        const text = pretty(own);
        digests.push(
          text === files.get(recordFile(record)) ? null : fileDigest(text),
        );
      }
      return own;
    });
    if (recordDigests) digestsOut = digests;
    const native = nativePlanText(
      { document: own, items },
      new Set([...taken, ...documents.map((d) => d.path)]),
    );
    documents.push(...native.map(({ path, text }) => ({ path, text })));
    // As `splitNativePlan` would split those documents again.
    plan = {
      document: { ...own, items: [] },
      items,
      paths: native.map((d) => d.path),
      values: native.map(({ text, value }) => [text, value] as const),
    };
  }
  documents.sort((a, b) => compareText(a.path, b.path));
  const design: DesignData = {
    planVersions: [],
    planVersionEntries: [],
    codeLinks: [],
    records: [],
    changes: [],
  };
  // Version folders: their version IDs, their entry files, and the
  // version records whose digest comes from the history.
  const versionIn = new Map<string, string>();
  const entryFiles: [string, Record<string, unknown>, string][] = [];
  const derived = new Set<string>();
  for (const path of [...files.keys()].sort(compareText)) {
    if (path.startsWith("history/"))
      design.changes.push(
        json(path) as unknown as DesignData["changes"][number],
      );
    else if (path.startsWith("links/")) {
      const link = json(path) as {
        id: string;
        key: string;
        removed: boolean;
        previous?: string;
        body: unknown;
      };
      const body = JSON.stringify(link.body);
      design.codeLinks.push({
        id: link.id,
        key: link.key,
        body,
        removed: link.removed,
      });
      design.records.push({
        id: link.id,
        kind: "code-link",
        key: link.key,
        hash: link.removed ? null : hash(body),
        ...(link.previous === undefined ? {} : { previous: link.previous }),
      });
    } else if (/^versions\/[^/]+\/version\.json$/.test(path)) {
      const { record, ...version } = json(
        path,
      ) as unknown as DesignData["planVersions"][number] & {
        record?: string;
      };
      design.planVersions.push(version);
      versionIn.set(dirname(path), version.id);
      if (record !== undefined) {
        design.records.push({
          id: record,
          kind: "plan-version",
          key: version.id,
          hash: null,
        });
        derived.add(record);
      }
    } else if (/^versions\/[^/]+\/entries\/[^/]+\.json$/.test(path))
      entryFiles.push([dirname(dirname(path)), json(path), path]);
    else if (path.startsWith("versions/")) {
      // Before version folders: a header line, then one entry per line.
      const [head, ...entries] = read(path)
        .split("\n")
        .filter(Boolean)
        .map((l, i) => {
          try {
            return JSON.parse(l) as Record<string, unknown>;
          } catch (error) {
            throw Error(`Design text ${path} line ${i + 1} is not valid JSON`, {
              cause: error,
            });
          }
        });
      if (!head) throw Error(`Design text ${path} is empty`);
      const { record, ...version } =
        head as DesignData["planVersions"][number] & {
          record?: { id: string; hash: string | null };
        };
      design.planVersions.push(version);
      if (record)
        design.records.push({
          id: record.id,
          kind: "plan-version",
          key: version.id,
          hash: record.hash,
        });
      for (const e of entries)
        design.planVersionEntries.push(entry(version.id, e));
    }
  }
  for (const [folder, e, path] of entryFiles) {
    const version = versionIn.get(folder);
    if (version === undefined)
      throw Error(`Design text is missing ${folder}/version.json`);
    const row = entry(version, e);
    validFile(path, entrySchema, row);
    design.planVersionEntries.push(row);
  }
  // Versions and links in the order they were made: by the first recorded
  // change to each (the store's own insertion order), then by ID.
  design.changes.sort(compareRecordedChanges);
  // A version record's digest is its last recorded change's.
  for (const change of design.changes)
    for (const d of change.changes)
      if (derived.has(d.record))
        for (const r of design.records) if (r.id === d.record) r.hash = d.after;
  const first = new Map<string, number>();
  design.changes.forEach((change, i) => {
    for (const d of change.changes)
      if (!first.has(d.record)) first.set(d.record, i);
  });
  const made = (record: string | undefined) =>
    (record === undefined ? undefined : first.get(record)) ?? Infinity;
  const versionRecord = new Map(
    design.records
      .filter((r) => r.kind === "plan-version")
      .map((r) => [r.key, r.id]),
  );
  const byMade = <T>(
    rows: T[],
    record: (row: T) => string | undefined,
    id: (row: T) => string,
  ) =>
    rows.sort(
      (a, b) => made(record(a)) - made(record(b)) || compareText(id(a), id(b)),
    );
  byMade(
    design.planVersions,
    (v) => versionRecord.get(v.id),
    (v) => v.id,
  );
  const versionOrder = new Map(design.planVersions.map((v, i) => [v.id, i]));
  design.planVersionEntries.sort(
    (a, b) =>
      versionOrder.get(a.version)! - versionOrder.get(b.version)! ||
      a.position - b.position ||
      compareText(a.item, b.item),
  );
  byMade(
    design.codeLinks,
    (l) => l.id,
    (l) => l.id,
  );
  design.records.sort((a, b) => compareText(a.id, b.id));
  // Hand-edited values (a version status "opne") are refused, never read
  // as some other value.
  const valid = designDataSchema.safeParse(design);
  if (!valid.success) {
    const issue = valid.error.issues[0]!;
    const [table, index] = issue.path;
    const row = (design as Record<string, unknown[]>)[String(table)]?.[
      Number(index)
    ] as { id?: unknown; item?: unknown } | undefined;
    const name = row?.id ?? row?.item;
    throw Error(
      `${designFolder} holds an invalid ${issue.path.slice(2).join(".") || String(table)}${name === undefined ? "" : ` for ${JSON.stringify(name)}`}: ${issue.message}. Nothing was loaded.`,
    );
  }
  return {
    content: { documents, design },
    plan,
    ...(digestsOut ? { recordDigests: digestsOut } : {}),
  };
}

/** One digest of the whole text form: each file's path and digest. */
export const designTextHash = (files: Iterable<readonly [string, string]>) =>
  folderDigest(
    Array.from(files, ([path, text]) => [path, fileDigest(text)] as const),
  );

/** The design folder's files, or null when there is none. Symbolic links are refused. */
export const readDesignText = readFolderText;

/** Files written, or checked, before the thread's other work has a turn: a
 * few milliseconds. The calls are synchronous: a plan of thousands of
 * records is thousands of files, and a small file's write costs a third of
 * the processor time without a thread-pool round trip per call. */
const filesPerTurn = 32;

/** Runs `each` for every one of `paths`, in order, letting this thread's
 * other work run every `filesPerTurn`; false once `each` gives false. */
export async function eachFile(
  paths: Iterable<string>,
  each: (path: string) => boolean | void,
): Promise<boolean> {
  let done = 0;
  for (const path of paths) {
    if (each(path) === false) return false;
    if (++done % filesPerTurn === 0)
      await new Promise((resolve) => setImmediate(resolve));
  }
  return true;
}

/** Writes the files of `next` (path → digest) whose digest differs from
 * `current` (the folder's, path → digest), each atomically with its text
 * from `textOf`, and removes the ones that went. Returns the paths written. */
export async function writeDesignText(
  root: string,
  next: ReadonlyMap<string, string>,
  textOf: (path: string) => string,
  current: ReadonlyMap<string, string> | null,
  asRead?: (path: string) => boolean,
): Promise<string[]> {
  const written = [...next]
    .filter(([path, digest]) => current?.get(path) !== digest)
    .map(([path]) => path);
  return writeDesignChanges(
    root,
    written,
    [...(current?.keys() ?? [])].filter((path) => !next.has(path)),
    textOf,
    () => next.keys(),
    !current,
    asRead,
  );
}

/** `writeDesignText` by its changes: the files `written` (their texts from
 * `textOf`) and `removed`, with every key of the next folder (`keys`) read
 * only to refuse two keys naming one file. */
export async function writeDesignChanges(
  root: string,
  written: readonly string[],
  removed: readonly string[],
  textOf: (path: string) => string,
  keys: () => Iterable<string>,
  /** No folder is held: every key is compared. */
  whole = false,
  /** Whether a file is still as the caller read it, asked right before it is
   * removed or replaced; false stops the write with `ChangedOutside`, which
   * leaves that file. What is written to it between that look and the next
   * instruction is still lost: no file system replaces a file only if it is
   * the one that was read. */
  asRead?: (path: string) => boolean,
): Promise<string[]> {
  const top = join(root, designFolder);
  // Two keys naming one file ("a/b.md", "a//b.md") would leave only the
  // last written: refuse before anything is written. Keys already in the
  // folder are its own files' names; only a written one can be spelled
  // another way, so the keys are all compared only then.
  const spelled = (path: string) => join(top, path) !== top + sep + path;
  const targets = new Map<string, string>();
  if (whole || written.some(spelled))
    for (const path of keys()) {
      const file = join(top, path),
        other = targets.get(file);
      if (other !== undefined)
        throw new ArchitectureConflict(
          `Design files ${JSON.stringify(other)} and ${JSON.stringify(path)} name the same file; the design text was not written.`,
        );
      targets.set(file, path);
    }
  // Removed first, each checked again just before (a deletion is the one
  // change that cannot keep an edit made meanwhile). A removed key spelling
  // a file about to be written ("a//b.md" beside "a/b.md") is not deleted.
  let done = 0;
  await eachFile(removed, (path) => {
    if (targets.has(join(top, path))) return;
    if (asRead?.(path) === false) throw new ChangedOutside(done > 0);
    unlinkSync(join(top, path));
    done++;
  });
  // Each directory made once, then each file staged, and each renamed into
  // place right after a last look at the one it replaces.
  for (const directory of new Set(written.map((p) => dirname(join(top, p)))))
    mkdirSync(directory, { recursive: true });
  const staged = new Map<string, string>();
  try {
    await eachFile(written, (path) => {
      const at = join(dirname(join(top, path)), `.${randomUUID()}.tmp`);
      writeFileSync(at, textOf(path), { flag: "wx" });
      staged.set(path, at);
    });
    await eachFile(written, (path) => {
      if (asRead?.(path) === false) throw new ChangedOutside(done > 0);
      renameSync(staged.get(path)!, join(top, path));
      staged.delete(path);
      done++;
    });
  } catch (error) {
    for (const at of staged.values()) rmSync(at, { force: true });
    throw error;
  }
  return [...written];
}

const stagedName = /^\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.tmp$/;
/** Removes what a write of the design that was killed had staged. Under the
 * design lock: no other write is on its way. */
export function removeStaged(root: string) {
  const top = join(root, designFolder);
  let entries;
  try {
    entries = readdirSync(top, { recursive: true, withFileTypes: true });
  } catch {
    // No folder, or one that cannot be read: the write says so.
    return;
  }
  for (const entry of entries)
    if (entry.isFile() && stagedName.test(entry.name))
      rmSync(join(entry.parentPath, entry.name), { force: true });
}

/** A file to remove or replace was changed outside since the save read it. */
export class ChangedOutside extends Error {
  /** `partly`: others are written or removed already. */
  constructor(readonly partly: boolean) {
    super();
  }
}
