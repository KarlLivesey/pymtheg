// SPDX-License-Identifier: MIT
/** What the last check of each design found, in short: one result for a file
 * and each kind of check (a verification of one flow is a kind of its own),
 * kept beside the few runs that are kept whole and over a restart. Only the
 * same check of the same thing takes the place of a result. What the results
 * say of a design now is decided where it is told (`designsKnown`), from the
 * digests of the files it reaches through its imports. */
import { z } from "zod";
import { findingsByFile, questionsOf } from "../shared/design-findings.js";
import { hash } from "../shared/identity.js";
import type { openDatabase } from "../storage/local.js";
import type { DesignKnown, StudioRun } from "./protocol.js";

type Database = ReturnType<typeof openDatabase>;

/** Text by what it reads: a file, those it imports, and the digest of all. */
const readSchema = z.object({
  own: z.string().nullable(),
  imports: z.array(z.string()),
  as: z.string(),
});
type Read = z.infer<typeof readSchema>;
const resultSchema = z.object({
  /** The file that was checked, and how. */
  file: z.string(),
  check: z.enum(["check", "simulate", "verify"]),
  /** The flow or machine that was run; "" for a check of the file. */
  entry: z.string(),
  /** What else was asked of it, as it was asked. */
  asked: z.string(),
  run: z.string(),
  at: z.string(),
  read: readSchema,
  /** The findings by the file they are in; those a check of the file met in
   * others with what these read. */
  found: z.record(
    z.string(),
    z.object({ ids: z.array(z.string()), read: readSchema.optional() }),
  ),
  /** The questions that have no answer, and those that got one here. */
  open: z.array(z.string()),
  settled: z.array(z.string()),
});
export type DesignResult = z.infer<typeof resultSchema>;

/** The results by what they are the last of (`keyOf`). */
export type DesignResults = Map<string, DesignResult>;

type Asked = Pick<DesignResult, "file" | "check" | "entry" | "asked">;
export const keyOf = ({ file, check, entry, asked }: Asked) =>
  JSON.stringify([file, check, entry, asked]);
/** "#Checkout" */
const nameOf = (entry: string) => entry.slice(entry.indexOf("#"));
/** What a run was of. */
export function askedOf(
  { request }: StudioRun,
  relative: (file: string) => string,
): Asked {
  const { file, kind: check, entry, cover, deadlockFree } = request;
  return {
    file: relative(file),
    check,
    // By the file's name in the project, which may be moved.
    entry:
      check === "check"
        ? ""
        : relative(entry.slice(0, entry.indexOf("#"))) + nameOf(entry),
    asked: JSON.stringify([cover ?? null, deadlockFree ?? false]),
  };
}

/** What is at a path on disk: the digest of a design, "" for what is there and
 * can be none (a folder, a note, a file that is not text or is outside the
 * project), null where nothing is. */
export type DigestOf = (file: string) => string | null;

/** The same as the run found it. Of what it did not read it says only where
 * nothing was; anything else was there and is what `digestOf` says of it. */
export function digestAtRun(
  { report, absent }: StudioRun,
  relative: (file: string) => string,
  digestOf: DigestOf,
): DigestOf {
  const read = new Map<string, string | null>(
    absent?.map((file) => [relative(file), null]),
  );
  for (const { file, hash } of report!.snapshot.files)
    read.set(relative(file), hash);
  return (file) => {
    const found = read.get(file);
    return found === undefined ? digestOf(file) : found;
  };
}

const short = (text: string) => hash(text).slice(0, 16);
/** The digest of several files together. Many designs import the same ones:
 * each list is gone through once for a look. */
export function digestsOf(digestOf: DigestOf) {
  const known = new Map<string, string>();
  return (files: readonly string[]) => {
    if (!files.length) return "";
    const list = files.join("\n");
    let digest = known.get(list);
    if (digest === undefined)
      known.set(list, (digest = short(JSON.stringify(files.map(digestOf)))));
    return digest;
  };
}

/** The result of a completed run in short; null when there is none. */
export function resultOf(
  run: StudioRun,
  relative: (file: string) => string,
  digestOf: DigestOf,
): DesignResult | null {
  const { report } = run;
  if (run.status !== "completed" || !report) return null;
  const reaches = new Map(
    Object.entries(run.reaches ?? {}).map(([file, others]) => [
      relative(file),
      others.map(relative),
    ]),
  );
  const asked = askedOf(run, relative),
    { file, check } = asked;
  const atRun = digestAtRun(run, relative, digestOf);
  const digests = digestsOf(atRun);
  const readOf = (path: string): Read => {
    // A run kept by an earlier version does not say what it reaches.
    const imports = (
      reaches.get(path) ??
      (path === file ? report.snapshot.files.map((f) => relative(f.file)) : [])
    )
      .filter((other) => other !== path)
      .sort();
    return {
      own: atRun(path),
      imports,
      as: digests(imports),
    };
  };
  const found: DesignResult["found"] = {};
  for (const [path, ids] of findingsByFile(report, relative))
    found[path] = {
      ids: [...ids].map(short),
      ...(check === "check" && path !== file ? { read: readOf(path) } : {}),
    };
  const { open, settled } = questionsOf(report, file, relative);
  return {
    ...asked,
    run: run.id,
    at: new Date().toISOString(),
    read: readOf(file),
    found,
    // Samples leave everything open.
    open: check === "simulate" ? [] : [...open],
    settled: check === "verify" ? [...settled] : [],
  };
}

/** What is known of each design with something to tell, by the results there
 * are: what they found, unless what they read is another text since. */
export function designsKnown(
  results: Iterable<DesignResult>,
  digestOf: DigestOf,
): DesignKnown[] {
  const digests = digestsOf(digestOf);
  const isAs = (file: string, { own, imports, as }: Read) =>
    digestOf(file) === own && digests(imports) === as;
  interface Told {
    here: Set<string>;
    elsewhere: Map<string, { ids: Set<string>; files: Set<string> }>;
    open: Set<string>;
    settled: Set<string>;
    changed: DesignKnown["changed"];
    run: string | null;
  }
  const told = new Map<string, Told>();
  const of = (file: string) => {
    let one = told.get(file);
    if (!one)
      told.set(
        file,
        (one = {
          here: new Set(),
          elsewhere: new Map(),
          open: new Set(),
          settled: new Set(),
          changed: [],
          run: null,
        }),
      );
    return one;
  };
  // A file's own check sees all that another's meets in it.
  const checked = new Set<string>(),
    met: [file: string, ids: string[], run: string][] = [];
  for (const result of results) {
    const { file, check, entry, found, open, settled, run } = result;
    if (digestOf(file) === null) continue;
    if (check === "check") checked.add(file);
    const one = of(file);
    if (isAs(file, result.read)) {
      const here = found[file]?.ids ?? [];
      for (const id of here) one.here.add(id);
      for (const id of open) one.open.add(id);
      for (const id of settled) one.settled.add(id);
      if (here.length || open.length) one.run = run;
    } else if (check !== "simulate") {
      // Samples of what is gone need not be taken again.
      if (!one.changed.includes(check)) one.changed.push(check);
      if (check !== "check") continue;
    } else continue;
    for (const [other, { ids, read }] of Object.entries(found)) {
      if (other === file) continue;
      if (read) {
        if (digestOf(other) !== null && isAs(other, read))
          met.push([other, ids, run]);
        continue;
      }
      const way = JSON.stringify([check, nameOf(entry).slice(1)]);
      let there = one.elsewhere.get(way);
      if (!there)
        one.elsewhere.set(way, (there = { ids: new Set(), files: new Set() }));
      for (const id of ids) there.ids.add(other + "\n" + id);
      there.files.add(other);
      one.run = run;
    }
  }
  for (const [file, ids, run] of met) {
    if (checked.has(file)) continue;
    const one = of(file);
    for (const id of ids) one.here.add(id);
    one.run ??= run;
  }
  return [...told]
    .map(([file, one]): DesignKnown => {
      const told = new Set<string>();
      return {
        file,
        findings: one.here.size,
        // One that a simulation and a verification met is told of once.
        elsewhere: [...one.elsewhere].flatMap(([way, { ids, files }]) => {
          const fresh = [...ids].filter((id) => !told.has(id));
          for (const id of fresh) told.add(id);
          const [check, entry] = JSON.parse(way) as ["simulate", string];
          return fresh.length
            ? [{ check, entry, findings: fresh.length, files: [...files] }]
            : [];
        }),
        unsettled: [...one.open].filter((id) => !one.settled.has(id)).length,
        changed: one.changed,
        run: one.run,
      };
    })
    .filter(
      (one) =>
        one.findings ||
        one.elsewhere.length ||
        one.unsettled ||
        one.changed.length,
    )
    .sort(
      (a, b) =>
        Number(!!(b.findings || b.elsewhere.length)) -
          Number(!!(a.findings || a.elsewhere.length)) ||
        Number(b.unsettled > 0) - Number(a.unsettled > 0) ||
        (a.file < b.file ? -1 : 1),
    );
}

const table =
  "CREATE TABLE IF NOT EXISTS design_results (key TEXT PRIMARY KEY, payload TEXT NOT NULL)";

/** The results that are kept. One that cannot be read is as if it had never
 * been: the next check makes it anew. */
export function readResults(db: Database | null): DesignResults {
  const results: DesignResults = new Map();
  if (!db) return results;
  const read = () =>
    db.prepare("SELECT key, payload FROM design_results").all();
  let rows;
  try {
    db.exec(table);
    rows = read();
  } catch {
    // A table of that name with other columns.
    db.exec(`DROP TABLE IF EXISTS design_results; ${table}`);
    rows = read();
  }
  for (const { payload } of rows)
    try {
      const result = resultSchema.parse(JSON.parse(String(payload)));
      results.set(keyOf(result), result);
    } catch {
      // Cut short, or of another version.
    }
  return results;
}

export function keepResult(db: Database | null, result: DesignResult) {
  db?.prepare(
    "INSERT INTO design_results VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET payload = excluded.payload",
  ).run(keyOf(result), JSON.stringify(result));
}
export function dropResult(db: Database | null, key: string) {
  db?.prepare("DELETE FROM design_results WHERE key = ?").run(key);
}
