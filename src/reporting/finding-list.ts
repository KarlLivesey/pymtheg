// SPDX-License-Identifier: MIT
// The findings of a run as a list one can read: the same title said once with
// its places below it, faults first. And which finding of a later run is the
// one that was open. No screen is needed for any of it.
import type { Finding } from "../shared/identity.js";
import type { ExplainedFinding } from "./explain.js";

export interface FindingPlace {
  /** Its own in the list, and the same after a check that finds it again. */
  name: string;
  finding: Finding;
  /** Null where its source is not kept. */
  line: number | null;
  column: number | null;
  /** What stands there, or what is said of it where there is nothing. */
  words: string;
  /** The line's text: it tells alike findings apart after an edit. */
  text: string;
  /** Another place of the group is on that line. */
  isShared: boolean;
}
export interface FindingGroup {
  isFault: boolean;
  title: string;
  places: FindingPlace[];
}

/** Of the same rule, in the same file, in the same words. */
const alike = ({ code, span, message }: Finding) =>
  JSON.stringify([code, span.file, message]);

export function groupFindings(
  findings: readonly Finding[],
  explain: (finding: Finding) => ExplainedFinding,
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
    const key = `${isFault} ${title}`;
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

/** The place in `after` of the finding `name` of `before`: alike, and on a line
 * of the same text wherever that stands now. If its own line was edited, it is
 * the one that no other finding from before explains. Null: it is gone. */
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
  const onText = (places: FindingPlace[]) =>
    places.filter(({ text }) => text === was.text);
  const there = onText(now);
  if (there.length)
    return there[Math.min(onText(then).indexOf(was), there.length - 1)]!.name;
  const others = new Set(
    then.filter((place) => place !== was).map(({ text }) => text),
  );
  return now.find(({ text }) => !others.has(text))?.name ?? null;
}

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
