// SPDX-License-Identifier: MIT
// The findings of a run as a list one can read: the same title said once with
// its places below it, faults first. And which finding of a later run is the
// one that was open. No screen is needed for any of it.
import type { Finding } from "../shared/finding.js";
import type { Span } from "../shared/identity.js";
import { findingPresenter, type ExplainedFinding } from "./explain.js";
import type { Report } from "./report.js";

export interface FindingPlace {
  /** Its own in the list, and the same after a check that finds it again. */
  name: string;
  finding: Finding;
  /** Null where its source is not kept. */
  line: number | null;
  column: number | null;
  /** What stands there, or what is said of it where there is nothing. */
  words: string;
  /** The line's text, and that of the whole file as it was checked: they tell
   * alike findings apart after an edit. */
  text: string;
  source: string;
  /** Another place of the group is on that line. */
  isShared: boolean;
}
export interface FindingGroup {
  isFault: boolean;
  title: string;
  places: FindingPlace[];
}

/** What the list shows as one row, wherever it is found: what is said of it,
 * and whether it is a fault. Whoever counts them counts these. */
const rowOf = ({ severity }: Finding, title: string) =>
  `${severity === "error"} ${title}`;
/** What the list says of each finding of a report. */
export function titlesOf(report: Report): (finding: Finding) => string {
  const explain = findingPresenter(report);
  return (finding) => explain({ ...finding, related: [] }).title;
}
/** What is no row of its own: it may follow from what is wrong, and something
 * is wrong in the same file. Without that nobody would see it. */
export function foldedOf({
  diagnostics,
  consumers,
}: Pick<Report, "diagnostics" | "consumers">): (one: Finding) => boolean {
  const wrong = new Set(
    [...diagnostics, ...(consumers?.diagnostics ?? [])]
      .filter(({ severity, follows }) => severity === "error" && !follows)
      .map(({ span }) => span.file),
  );
  return ({ follows, span }) => !!follows && wrong.has(span.file);
}
/** What counts as found: the rows of the list, without the one that says that
 * somebody stopped the check. */
export function foundOf(report: Report): (one: Finding) => boolean {
  const isFolded = foldedOf(report);
  return (one) => one.code !== "B130" && !isFolded(one);
}
/** What a check found in a file, also where that is another that uses what was
 * checked; null where that one was only met on the way and nothing is known of
 * the rest of it. */
export function foundIn(
  { diagnostics, consumers, snapshot }: Report,
  file: string,
): Finding[] | null {
  const found = [...diagnostics, ...(consumers?.diagnostics ?? [])].filter(
    ({ span }) => span.file === file,
  );
  const isChecked =
    consumers?.selectedFiles.includes(file) ??
    snapshot.files.some((one) => one.file === file);
  return found.length || isChecked ? found : null;
}
/** How many rows they are in the list: faults, and what else there is. */
export function countRows(
  findings: readonly Finding[],
  titleOf: (finding: Finding) => string,
) {
  const rows = { faults: new Set<string>(), looks: new Set<string>() };
  for (const one of findings)
    rows[one.severity === "error" ? "faults" : "looks"].add(
      rowOf(one, titleOf(one)),
    );
  return { faults: rows.faults.size, looks: rows.looks.size };
}

/** Of the same rule, in the same file, in the same words. */
const alike = ({ code, span, message }: Finding) =>
  JSON.stringify([code, span.file, message]);

export function groupFindings(
  findings: readonly Finding[],
  explain: (finding: Finding) => ExplainedFinding,
  sourceAt: (finding: Finding) => string | undefined,
): FindingGroup[] {
  const groups = new Map<string, FindingGroup>(),
    alikes = new Map<string, number>();
  const files = [...new Set(findings.map(({ span }) => span.file))];
  // Faults first, then as one reads.
  const sorted = [...findings].sort(
    (a, b) =>
      +(b.severity === "error") - +(a.severity === "error") ||
      files.indexOf(a.span.file) - files.indexOf(b.span.file) ||
      a.span.start - b.span.start,
  );
  for (const finding of sorted) {
    const { title, location } = explain({ ...finding, related: [] });
    const isFault = finding.severity === "error";
    const key = rowOf(finding, title);
    const group = groups.get(key) ?? { isFault, title, places: [] };
    groups.set(key, group);
    const same = alike(finding),
      n = alikes.get(same) ?? 0;
    alikes.set(same, n + 1);
    const { line, column, excerpt } = location;
    const from = (column ?? 1) - 1,
      { start, end } = finding.span;
    const words = excerpt?.slice(from, from + end - start).split("\n")[0];
    group.places.push({
      name: `${same} ${n}`,
      finding,
      line,
      column,
      words: words?.trim() || finding.message,
      text: excerpt?.split("\n")[0]?.trim() ?? "",
      source: sourceAt(finding) ?? "",
      isShared: false,
    });
  }
  for (const { places } of groups.values()) {
    const onLine = new Map<string, number>();
    const line = (place: FindingPlace) =>
      `${place.finding.span.file} ${place.line}`;
    for (const place of places)
      onLine.set(line(place), (onLine.get(line(place)) ?? 0) + 1);
    for (const place of places)
      place.isShared = place.line !== null && onLine.get(line(place))! > 1;
  }
  return [...groups.values()];
}

/** How much two texts have in common at their start, and then at their end. */
function common(before: string, after: string) {
  const most = Math.min(before.length, after.length);
  let start = 0,
    end = 0;
  while (start < most && before[start] === after[start]) start++;
  while (end < most - start && before.at(-1 - end) === after.at(-1 - end))
    end++;
  return { start, end };
}

/** The place in `after` of the finding `name` of `before`; null: it is gone.
 * What stands before or after all that was edited has only moved with its text.
 * In between it is told by the text of its line, or, if that was edited, by
 * the line's number. Told by neither, it is gone: no other takes its place. */
export function sameFinding(
  name: string,
  before: readonly FindingGroup[],
  after: readonly FindingGroup[],
): string | null {
  const all = (groups: readonly FindingGroup[]) =>
    groups.flatMap(({ places }) => places);
  const old = all(before),
    was = old.find((place) => place.name === name);
  if (!was) return null;
  const isAlike = ({ finding }: FindingPlace) =>
    alike(finding) === alike(was.finding);
  const then = old.filter(isAlike),
    now = all(after).filter(isAlike);
  if (!now[0]) return null;
  const { start, end } = common(was.source, now[0].source);
  const at = ({ finding }: FindingPlace) => finding.span.start;
  const isMoved = (place: FindingPlace) =>
    at(place) < start || at(place) >= place.source.length - end;
  if (isMoved(was)) {
    const by = at(was) < start ? 0 : now[0].source.length - was.source.length;
    return now.find((place) => at(place) === at(was) + by)?.name ?? null;
  }
  const edited = then.filter((place) => !isMoved(place)),
    found = now.filter((place) => !isMoved(place));
  /** Of those of its line, as many as before: the one in its place. */
  const told = (by: "text" | "line", there: readonly FindingPlace[]) => {
    const before = edited.filter((place) => place[by] === was[by]);
    return before.length === there.length
      ? there[before.indexOf(was)]!.name
      : null;
  };
  const sameText = found.filter(({ text }) => text === was.text);
  if (sameText.length) return told("text", sameText);
  // Its line was edited, where it stands: no line that was another's before.
  const others = new Set(edited.map(({ text }) => text));
  return told(
    "line",
    found.filter(({ line, text }) => line === was.line && !others.has(text)),
  );
}

/** The finding that `span` was taken from: that very one, or, when another
 * check has ended since, the one at the same place. */
export const findingAt = (
  findings: readonly Finding[],
  span: Span,
): Finding | undefined =>
  findings.find((one) => one.span === span) ??
  findings.find(
    ({ span: { file, start, end } }) =>
      file === span.file && start === span.start && end === span.end,
  );

/** The first `most` of a list, and one further down that has to be there. One
 * alone is not folded away: the line that says so takes as much room. */
export function firstOf<T>(
  list: readonly T[],
  most: number,
  isNeeded: (item: T) => boolean,
): T[] {
  if (list.length <= most + 1) return [...list];
  const needed = list.slice(most).find(isNeeded);
  return [...list.slice(0, most), ...(needed === undefined ? [] : [needed])];
}
