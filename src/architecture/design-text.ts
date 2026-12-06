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
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, join, relative, sep } from "node:path";
import { hash, hashParts } from "../shared/identity.js";
import { compareText } from "../shared/order.js";
import { compareRecordedChanges } from "../storage/recorded-history.js";
import { designDataSchema, type DesignData } from "./history.js";
import { architectureLimits } from "./limits.js";
import {
  designFolder,
  designFolderFiles,
  designStagingName,
} from "../storage/layout.js";
import { ArchitectureConflict, nativePlanPath } from "./import-merge.js";
import { planItemSchema, type ArchitectureDocument } from "./schema.js";

/** Relative path in the design folder → file text. */
export type DesignText = Map<string, string>;
export interface DesignContent {
  documents: ArchitectureDocument[];
  design: DesignData;
}

/** Record IDs and version IDs as portable file names: [A-Za-z0-9_-] kept, other UTF-8 bytes as %XX. */
export const fileName = (id: string) =>
  [...Buffer.from(id, "utf8")]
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
 * (`plan/records/<ID>.json`), or null. */
export function planRecordNameProblem(
  entities: readonly {
    id: string;
    conflictOf?: string | undefined;
    document: string;
  }[],
): string | null {
  for (const entity of entities) {
    const id = entity.conflictOf ?? entity.id;
    if (entity.document !== nativePlanPath || !id.startsWith("plan:")) continue;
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

export function designText({ documents, design }: DesignContent): DesignText {
  const files: DesignText = new Map();
  for (const [path, text] of Object.entries(designFolderFiles))
    files.set(path, text);
  for (const document of documents) {
    const plan =
      document.path === nativePlanPath ? splitPlan(document.text) : null;
    if (!plan) {
      files.set("documents/" + document.path, document.text);
      continue;
    }
    files.set("plan/document.json", pretty(plan.document));
    files.set(
      "plan/order",
      plan.items.map((i) => fileName(i.id) + "\n").join(""),
    );
    for (const item of plan.items)
      files.set(
        `plan/records/${fileName(item.id)}.json`,
        pretty(canonicalPlanItem(item)),
      );
  }
  const records = new Map(design.records.map((r) => [r.id, r]));
  for (const version of design.planVersions) {
    const record = design.records.find(
      (r) => r.kind === "plan-version" && r.key === version.id,
    );
    const entries = design.planVersionEntries
      .filter((e) => e.version === version.id)
      .map((e) => ({
        item: e.item,
        position: e.position,
        group: e.group,
        state: e.state,
        reason: e.reason,
        baseline: parseJson(e.baseline),
        links: parseJson(e.links),
      }));
    // One file per entry, and a header without the record's digest (it is
    // the last recorded change's), so adding different items merges cleanly.
    const folder = `versions/${fileName(version.id)}`;
    files.set(
      `${folder}/version.json`,
      pretty({ ...version, ...(record ? { record: record.id } : {}) }),
    );
    for (const entry of entries)
      files.set(`${folder}/entries/${fileName(entry.item)}.json`, line(entry));
  }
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

/** A record in the plan-item schema's key order, the order Pymtheg's own
 * writes give it, so a record file changes only when the record does. A
 * record the schema would change keeps its own order. */
function canonicalPlanItem(item: { id: string }) {
  const parsed = planItemSchema.safeParse(item);
  return parsed.success && sortedJson(parsed.data) === sortedJson(item)
    ? parsed.data
    : item;
}
const sortedJson = (value: unknown): string =>
  JSON.stringify(value, (_, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v).sort(([a], [b]) => compareText(a, b)),
        )
      : v,
  );

function splitPlan(text: string) {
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

/** Where `plan/order` and `plan/records/` disagree: a record file the order
 * does not name (a hand-resolved merge that dropped its line), a name in
 * the order with no file, or a file holding another record's ID. Each is
 * a sentence naming the file and how to fix it; none when they agree. */
export function planFileProblems(files: DesignText): string[] {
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
      id = (
        JSON.parse(files.get(`plan/records/${name}.json`)!) as { id?: unknown }
      ).id;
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

/** Rebuilds documents and design data from the text form. Throws on text
 * that is not a whole design (unreadable JSON, a missing record). */
export function parseDesignText(files: DesignText): DesignContent {
  const documents: ArchitectureDocument[] = [];
  const read = (path: string) => {
    const text = files.get(path);
    if (text === undefined) throw Error(`Design text is missing ${path}`);
    return text;
  };
  const json = (path: string) => {
    try {
      return JSON.parse(read(path)) as Record<string, unknown>;
    } catch (error) {
      throw Error(`Design text ${path} is not valid JSON`, { cause: error });
    }
  };
  for (const [path, text] of files)
    if (path.startsWith("documents/"))
      documents.push({ path: path.slice("documents/".length), text });
  if (files.has("plan/document.json")) {
    const plan = json("plan/document.json");
    const order = read("plan/order").split("\n").filter(Boolean);
    if (new Set(order).size !== order.length)
      throw Error("Design text plan/order names a record twice");
    plan.items = order.map((name) => json(`plan/records/${name}.json`));
    documents.push({
      path: nativePlanPath,
      text: JSON.stringify(plan, null, 2),
    });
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
  const entryFiles: [string, Record<string, unknown>][] = [];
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
      entryFiles.push([dirname(dirname(path)), json(path)]);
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
  for (const [folder, e] of entryFiles) {
    const version = versionIn.get(folder);
    if (version === undefined)
      throw Error(`Design text is missing ${folder}/version.json`);
    design.planVersionEntries.push(entry(version, e));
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
  return { documents, design };
}

/** The paths the text form reads and writes. Any other file in the folder
 * is not the design's: it is never read, digested or removed. */
const designPath = (path: string) =>
  Object.hasOwn(designFolderFiles, path) ||
  /^(documents|versions|links|history)\//.test(path) ||
  /^plan\/(document\.json|order|records\/[^/]+\.json)$/.test(path);

/** One digest of the whole text form. */
export const designTextHash = (files: DesignText) =>
  hashParts(...[...files].sort(([a], [b]) => compareText(a, b)).flat());

/** The design folder's files, or null when there is none. Symbolic links are refused. */
export async function readDesignText(root: string): Promise<DesignText | null> {
  const top = join(root, designFolder);
  try {
    await lstat(top);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const files: DesignText = new Map();
  // Sizes are checked before any file is read, so an oversized file is
  // refused rather than held in memory.
  let total = 0;
  const walk = async (directory: string) => {
    const info = await lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw Error(`${relative(root, directory)} must be a real directory`);
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name),
        name = relative(top, path).split(sep).join("/");
      if (entry.isDirectory()) await walk(path);
      // Only the writer's own staging files are skipped, never a document.
      else if (designStagingName.test(entry.name) || !designPath(name))
        continue;
      else {
        const file = await lstat(path);
        if (!file.isFile())
          throw Error(`${relative(root, path)} must be a regular file`);
        if (file.size > architectureLimits.documentBytes)
          throw new ArchitectureConflict(
            `${relative(root, path)} is larger than the 16 MiB limit for a design file. Nothing was loaded; move it out of ${designFolder} and run the command again.`,
          );
        total += file.size;
        if (total > architectureLimits.retainedBytes)
          throw new ArchitectureConflict(
            `${designFolder} holds more than the 512 MiB a design can retain. Nothing was loaded.`,
          );
        files.set(name, await readFile(path, "utf8"));
      }
    }
  };
  await walk(top);
  return files;
}

/** Writes the files that differ from `current` (each atomically) and removes the ones that went. */
export async function writeDesignText(
  root: string,
  next: DesignText,
  current: DesignText | null,
) {
  const top = join(root, designFolder);
  // Two keys naming one file ("a/b.md", "a//b.md") would leave only the
  // last written: refuse before anything is written.
  const targets = new Map<string, string>();
  for (const path of next.keys()) {
    const file = join(top, path),
      other = targets.get(file);
    if (other !== undefined)
      throw new ArchitectureConflict(
        `Design files ${JSON.stringify(other)} and ${JSON.stringify(path)} name the same file; the design text was not written.`,
      );
    targets.set(file, path);
  }
  for (const [path, text] of next) {
    if (current?.get(path) === text) continue;
    const file = join(top, path);
    await mkdir(dirname(file), { recursive: true });
    const staged = join(dirname(file), `.${randomUUID()}.tmp`);
    await writeFile(staged, text, { flag: "wx" });
    await rename(staged, file);
  }
  // A removed key spelling a file just written ("a//b.md" after "a/b.md")
  // must not delete it.
  for (const path of current?.keys() ?? [])
    if (!next.has(path) && !targets.has(join(top, path)))
      await unlink(join(top, path));
}
