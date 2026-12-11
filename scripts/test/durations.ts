// SPDX-License-Identifier: MIT
// Summarise a duration-reporter.ts log into the small JSON that
// heavy-list.ts reads.
//
//   node scripts/test/durations.ts <log.ndjson> <out.json> [--note <text>]
//
// A unit is a test whose ancestors are all suites (a test with subtests
// counts once, with its subtests' time). Per file the JSON keeps the unit
// count, the summed unit time, its wall time (wallMs, what shard.ts balances),
// and the units that took at least LIST_FLOOR_MS;
// faster units are only counted, which keeps the file small.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

export const LIST_FLOOR_MS = 1000;

/** One line of a duration-reporter.ts log. */
interface ReportedTest {
  file: string | null;
  name: string;
  nesting: number;
  ms: number;
  kind: string;
  status: string;
}

interface ReportedNode extends ReportedTest {
  children: ReportedNode[];
}

/** A test whose ancestors are all suites, with its full name. */
export interface Unit {
  file: string;
  name: string;
  suites: string[];
  ms: number;
  status: string;
}

/** A unit that took at least LIST_FLOOR_MS. */
export interface ListedUnit {
  name: string;
  suites: string[];
  ms: number;
}

/** One test file's line in the summary. */
export interface FileSummary {
  file: string;
  units: number;
  ms: number;
  listed: ListedUnit[];
  wallMs?: number;
}

/** The JSON this script writes (scripts/test/durations.json). */
export interface DurationsSummary {
  note?: string;
  listFloorMs: number;
  units: number;
  totalMs: number;
  files: FileSummary[];
}

/** Rebuild full names from events in completion order (children first). */
export function units(lines: string[]): Unit[] {
  const pending = new Map<string, ReportedNode[]>(); // file -> entries not yet claimed by a parent
  const out: Unit[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    const e = JSON.parse(line) as ReportedTest;
    if (!e.file) continue;
    const list = pending.get(e.file) ?? [];
    pending.set(e.file, list);
    const node: ReportedNode = { ...e, children: [] };
    while (list.length && list.at(-1)!.nesting > e.nesting)
      node.children.unshift(list.pop()!);
    list.push(node);
  }
  const visit = (node: ReportedNode, path: string[], file: string) => {
    const names = [...path, node.name];
    if (node.kind === "suite") {
      for (const child of node.children) visit(child, names, file);
      return;
    }
    out.push({
      file,
      name: names.join(" "),
      suites: path,
      ms: Math.round(node.ms),
      status: node.status,
    });
  };
  for (const [file, list] of pending)
    for (const node of list) visit(node, [], file);
  return out;
}

/** Each file's wall time: its top-level tests and suites, which run one
 * after another (a suite whose tests run at once counts as long as it took). */
export function walls(lines: string[]): Map<string, number> {
  const ms = new Map<string, number>();
  for (const line of lines) {
    if (!line.trim()) continue;
    const e = JSON.parse(line) as ReportedTest;
    if (!e.file || e.nesting !== 0) continue;
    const file = repoPath(e.file);
    ms.set(file, (ms.get(file) ?? 0) + e.ms);
  }
  return ms;
}

/** Repository-relative path of a test file (the log holds absolute ones). */
const repoPath = (file: string) => file.slice(file.lastIndexOf("/test/") + 1);

export function summarise(all: Unit[]): FileSummary[] {
  const files = new Map<string, FileSummary>();
  for (const u of all) {
    const file = repoPath(u.file);
    const f: FileSummary = files.get(file) ?? {
      file,
      units: 0,
      ms: 0,
      listed: [],
    };
    files.set(file, f);
    f.units += 1;
    f.ms += u.ms;
    if (u.ms >= LIST_FLOOR_MS)
      f.listed.push({ name: u.name, suites: u.suites, ms: u.ms });
  }
  const sorted = [...files.values()].sort((a, b) => b.ms - a.ms);
  for (const f of sorted) f.listed.sort((a, b) => b.ms - a.ms);
  return sorted;
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [input, output, flag, note] = process.argv.slice(2);
  if (!input || !output) {
    console.error(
      "usage: durations.ts <log.ndjson> <out.json> [--note <text>]",
    );
    process.exit(64);
  }
  const lines = readFileSync(input, "utf8").split("\n");
  const all = units(lines);
  const files = summarise(all);
  const wall = walls(lines);
  for (const f of files) f.wallMs = Math.round(wall.get(f.file) ?? f.ms);
  const totalMs = files.reduce((s, f) => s + f.ms, 0);
  const result = {
    note: flag === "--note" ? note : undefined,
    listFloorMs: LIST_FLOOR_MS,
    units: all.length,
    totalMs,
    files,
  };
  writeFileSync(output, `${JSON.stringify(result, null, 1)}\n`);
  console.log(
    `${all.length} units in ${files.length} files, ${(totalMs / 1000).toFixed(0)} s summed`,
  );
}
