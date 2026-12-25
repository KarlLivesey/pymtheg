// SPDX-License-Identifier: MIT
/** What the last check of each design found, in short: one result for a file
 * and each kind of check (a verification of one flow is a kind of its own),
 * kept beside the few runs that are kept whole and over a restart. What it
 * says of a design now is decided where it is read, from the digests of what
 * the check read (`designsKnown`). */
import { z } from "zod";
import type { openDatabase } from "../storage/local.js";
import type { DesignKnown, StudioRun } from "./protocol.js";

type Database = ReturnType<typeof openDatabase>;

const digest = z.string().nullable();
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
  /** The digest of every file it read, and of those it found something in. */
  read: z.record(z.string(), digest),
  found: z.record(z.string(), z.object({ findings: z.number(), digest })),
  /** Checks of it that ended without an answer. */
  unsettled: z.number(),
});
export type DesignResult = z.infer<typeof resultSchema>;

/** The results by what they are the last of (`keyOf`). */
export type DesignResults = Map<string, DesignResult>;

export const keyOf = ({ file, check, entry, asked }: DesignResult) =>
  JSON.stringify([file, check, entry, asked]);

/** The result of a completed run in short; null when there is none.
 * `digestOf` gives a file's digest on disk, null where there is none. */
export async function resultOf(
  run: StudioRun,
  relative: (file: string) => string,
  digestOf: (file: string) => Promise<string | null>,
): Promise<DesignResult | null> {
  const { report, request } = run;
  if (run.status !== "completed" || !report) return null;
  const read: DesignResult["read"] = {};
  for (const { file, hash } of report.snapshot.files)
    read[relative(file)] = hash;
  const found: DesignResult["found"] = {};
  for (const { span } of report.diagnostics) {
    const file = relative(span.file);
    found[file] ??= {
      findings: 0,
      digest: read[file] ?? (await digestOf(file)),
    };
    found[file].findings++;
  }
  const { kind, cover, deadlockFree } = request;
  return {
    file: relative(request.file),
    check: kind,
    entry: kind === "check" ? "" : request.entry,
    asked: JSON.stringify([cover ?? null, deadlockFree ?? false]),
    run: run.id,
    at: new Date().toISOString(),
    read,
    found,
    // Samples never settle anything.
    unsettled:
      kind === "simulate"
        ? 0
        : report.results.filter((r) => r.completion !== "complete").length,
  };
}

/** What is known of each design with something to tell, by the results there
 * are: what they found in it, unless a file they read is another since. */
export async function designsKnown(
  results: Iterable<DesignResult>,
  digestOf: (file: string) => Promise<string | null>,
): Promise<DesignKnown[]> {
  const known = new Map<string, DesignKnown>();
  const of = (file: string) => {
    let one = known.get(file);
    if (!one)
      known.set(
        file,
        (one = { file, findings: 0, unsettled: 0, changed: [], run: null }),
      );
    return one;
  };
  // A file's own checks speak for it; another's only where it has none.
  const spoken = new Set<string>(),
    beside: DesignResult[] = [];
  for (const result of results) {
    const { file, check, read, found, unsettled, run } = result;
    if ((await digestOf(file)) === null) continue;
    beside.push(result);
    if (check === "check") spoken.add(file);
    let same = true;
    for (const [path, was] of Object.entries(read))
      same &&= (await digestOf(path)) === was;
    const own = of(file);
    if (!same) {
      // Samples of what is gone say nothing that has to be said again.
      if (check !== "simulate" && !own.changed.includes(check))
        own.changed.push(check);
      continue;
    }
    const findings = found[file]?.findings ?? 0;
    own.findings += findings;
    own.unsettled += unsettled;
    if (findings || unsettled) own.run = run;
  }
  const most = new Map<string, number>();
  for (const { file: checked, found, run } of beside)
    for (const [file, { findings, digest: was }] of Object.entries(found)) {
      if (file === checked || spoken.has(file)) continue;
      const now = await digestOf(file);
      if (now === null || now !== was) continue;
      if (findings <= (most.get(file) ?? 0)) continue;
      const one = of(file);
      one.findings += findings - (most.get(file) ?? 0);
      one.run = run;
      most.set(file, findings);
    }
  return [...known.values()]
    .filter((one) => one.findings || one.unsettled || one.changed.length)
    .sort(
      (a, b) =>
        Number(b.findings > 0) - Number(a.findings > 0) ||
        Number(b.unsettled > 0) - Number(a.unsettled > 0) ||
        a.file.localeCompare(b.file),
    );
}

export function readResults(db: Database | null): DesignResults {
  const results: DesignResults = new Map();
  if (!db) return results;
  db.exec(
    "CREATE TABLE IF NOT EXISTS design_results (key TEXT PRIMARY KEY, payload TEXT NOT NULL)",
  );
  for (const { payload } of db
    .prepare("SELECT payload FROM design_results")
    .all()) {
    const result = resultSchema.safeParse(JSON.parse(String(payload)));
    if (result.success) results.set(keyOf(result.data), result.data);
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
