// SPDX-License-Identifier: MIT
// Expectation, note and fingerprint helpers shared by the steps.

import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Json, StepResult } from "./driver-record.ts";

/** One expectation: null (or undefined) when met, else what is wrong. */
export type Check = (r: StepResult) => string | null | undefined;

// ---------------------------------------------------------------- expectations

export const exit =
  (...codes: (number | null)[]): Check =>
  (r) =>
    r.timedOut
      ? "timed out (safety stop)"
      : codes.includes(r.exitCode as number | null)
        ? null
        : `exit ${r.exitCode}${r.signal ? " (" + r.signal + ")" : ""}, expected ${codes.join(" or ")}`;
export const all =
  (...checks: Check[]): Check =>
  (r) => {
    for (const c of checks) {
      const p = c(r);
      if (p) return p;
    }
    return null;
  };
export const includes =
  (needle: string, what = JSON.stringify(needle)): Check =>
  (r) =>
    (r.stdout + "\n" + r.stderr).includes(needle)
      ? null
      : `output lacks ${what}`;
/** Some output line equals `line` exactly (after trimming trailing spaces). */
export const hasLine =
  (line: string): Check =>
  (r) =>
    (r.stdout + "\n" + r.stderr).split("\n").some((l) => l.trimEnd() === line)
      ? null
      : `no output line equal to ${JSON.stringify(line)}`;
export const json =
  (check: (j: Json) => string | null | undefined): Check =>
  (r) =>
    r.json ? check(r.json) : "stdout is not JSON";
export const same = (actual: unknown, expected: unknown, what: string) =>
  JSON.stringify(actual) === JSON.stringify(expected)
    ? null
    : `${what}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`;

/** Exact callers: the set of (caller name, caller file, certainty) and the target name of every link. */
export function callers(symbol: string, expected: [string, string][]) {
  return all(
    exit(0),
    json((j) => {
      if (j.status !== "ok") return `status ${j.status}`;
      const links = j.data?.links ?? [];
      const got = links
        .map((l: Json) => `${l.source?.name}@${l.source?.file}:${l.certainty}`)
        .sort();
      const want = expected
        .map(([name, file]) => `${name}@${file}:definite`)
        .sort();
      const targets = [...new Set(links.map((l: Json) => l.target?.name))];
      return (
        same(got, want, `callers of ${symbol}`) ??
        same(targets, [symbol], "link targets")
      );
    }),
  );
}
export const linkSummary = (r: StepResult): string =>
  (r.json?.data?.links ?? [])
    .map((l: Json) => `${l.source?.name}@${l.source?.file}:${l.certainty}`)
    .join(", ");

/** Every file under `dir` (excluding .pymtheg and .git) with size and mtime. */
export function snapshotTree(dir: string) {
  const files: Record<string, string> = {};
  const walk = (d: string, rel: string) => {
    for (const e of readdirSync(d)) {
      if (!rel && (e === ".pymtheg" || e === ".git")) continue;
      const p = join(d, e),
        r = rel ? `${rel}/${e}` : e,
        st = lstatSync(p);
      if (st.isDirectory()) walk(p, r);
      else files[r] = `${st.size}:${st.mtimeMs}`;
    }
  };
  walk(dir, "");
  return files;
}
export function treeChanges(
  before: Record<string, string>,
  after: Record<string, string>,
) {
  const changed: string[] = [];
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)]))
    if (before[k] !== after[k]) changed.push(k);
  return changed.sort();
}

// ---------------------------------------------------------------- core steps

export function graphFingerprint(r: StepResult) {
  const j: Json = r.json;
  if (!j) return null;
  return {
    counts: j.counts,
    links: (j.data?.links ?? [])
      .map(
        (l: Json) =>
          `${l.source?.name}@${l.source?.file}->${l.target?.name}:${l.certainty}`,
      )
      .sort(),
    matches: (j.data?.matches ?? []).map((m: Json) => m.name).sort(),
    found: j.data?.found,
  };
}
export const behaviour = (j: Json): Json[] =>
  (j.results ?? []).filter((p: Json) => p.analysisKind === "behaviour");
export const propertyRows = (j: Json, fields: string[]) =>
  behaviour(j)
    .map((p) => [p.propertyId.split("/").pop(), ...fields.map((f) => p[f])])
    .sort();
