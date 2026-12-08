// SPDX-License-Identifier: MIT
/**
 * Planning records from a design document's headings: each heading that
 * carries an ID of its own (`## R1 Back up files`, `## REQ-12 …`) is the
 * record with that ID, its title and its section's text, and a `supports`
 * link to the heading's identity (heading-identities.ts), so the record
 * keeps pointing at its section through edits. A heading with no ID is a
 * section, not a record.
 *
 * Planning the same document again changes only what changed: a record
 * made from a heading (`fromHeading`) is updated, kind, title and note,
 * only when that heading changed; a record that existed before is adopted,
 * gets the link and keeps its own fields for good; and a record whose
 * heading is gone is reported, never deleted.
 */
import { hash } from "../shared/identity.js";
import { headingIdentifier } from "./headings.js";
import {
  headingRegistryPath,
  identifiedHeadings,
} from "./heading-identities.js";
import type { PlanRecordInput } from "./plan-records.js";
import { PlanVersionError } from "./plan-versions.js";
import {
  planKinds,
  type ArchitectureDocument,
  type PlanItem,
  type PlanKind,
} from "./schema.js";

/** An RST adornment line (`=====`), part of a heading. */
const adornment = /^([\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e])\1+\s*$/;

/** The connection from a record to the heading it was planned from. */
export const headingConnection = "supports" as const;

export interface DocumentRecords {
  document: string;
  /** Records made from headings. */
  created: string[];
  /** Records made from their heading, updated because it changed. */
  updated: string[];
  /** Records their heading leaves as they are. */
  unchanged: string[];
  /** Records that existed before, now linked to their heading (their own
   * title and text kept). */
  linked: string[];
  /** Headings with no ID of their own, or repeating one: not records. */
  skipped: number;
  /** Records linked to a heading that is no longer in the design, or made
   * from a heading that no longer declares their ID: kept as they are, for
   * you to drop, replan or relink. */
  removed: { item: string; heading: string }[];
  /** Records made from a heading whose ID changed (its anchor kept):
   * renamed with their version entries and code links. */
  renamed: { from: string; to: string }[];
  /** Set when the document is a private source's: the records made or
   * updated from it are shared and carry its text. */
  privateText?: string;
}

/** The record's title and kind from its heading: `R1 Title`, or `D1
 * Decision: Title` for a kind other than requirement. */
function titleOf(heading: string, id: string) {
  let rest = heading
    .slice(id.length)
    .replace(/^[\s:.—–-]+/, "")
    .trim();
  let kind: PlanKind | undefined;
  const named = /^([A-Za-z][A-Za-z-]*)\s*:\s*/.exec(rest);
  const word = named?.[1]!.toLowerCase();
  if (named && planKinds.includes(word as PlanKind)) {
    kind = word as PlanKind;
    rest = rest.slice(named[0].length).trim();
  }
  return { title: (rest || id).slice(0, 240), kind };
}

/**
 * The record inputs that plan `document`'s headings, and what they do.
 * `registry` is the design's heading identity document; `items` the
 * records now; `exists` whether an entity ID is in the design.
 */
export function documentRecordInputs(
  document: ArchitectureDocument,
  registry: ArchitectureDocument | undefined,
  items: readonly PlanItem[],
  exists: (id: string) => boolean,
): { inputs: PlanRecordInput[]; report: DocumentRecords } {
  if (!/\.(md|rst)$/i.test(document.path))
    throw new PlanVersionError(
      "invalid-input",
      `${document.path} is not a Markdown or reStructuredText document; only their headings become records.`,
    );
  const headings =
    identifiedHeadings(
      registry ? [document, registry] : [document],
    ).headings.get(document.path) ?? [];
  const byId = new Map(items.map((i) => [i.id, i]));
  // The record each heading made, and every record linked to a heading.
  const madeFrom = new Map<string, PlanItem>();
  const linkedTo = new Map<string, PlanItem[]>();
  for (const item of items) {
    if (item.fromHeading) madeFrom.set(item.fromHeading.heading, item);
    for (const l of item.links)
      if (l.kind === headingConnection)
        linkedTo.set(l.target, [...(linkedTo.get(l.target) ?? []), item]);
  }
  const report: DocumentRecords = {
    document: document.path,
    created: [],
    updated: [],
    unchanged: [],
    linked: [],
    skipped: 0,
    removed: [],
    renamed: [],
  };
  const inputs: PlanRecordInput[] = [];
  const seen = new Set<string>();
  for (const heading of headings) {
    const id = headingIdentifier(heading.title);
    if (!id || seen.has(id)) {
      report.skipped++;
      // A heading that no longer declares the ID of the record it made.
      const made = madeFrom.get(heading.id);
      if (!id && made)
        report.removed.push({ item: made.id, heading: heading.id });
      continue;
    }
    seen.add(id);
    const { title, kind } = titleOf(heading.title, id);
    // The section's text below its heading (its subsections included): an
    // RST title's adornment lines are part of the heading.
    const section = heading.text.split("\n");
    let start = 1;
    while (
      start < section.length &&
      start < 3 &&
      adornment.test(section[start]!)
    )
      start++;
    const note = section.slice(start).join("\n").trim().slice(0, 100000);
    // The heading's ID changed while it kept its identity (an anchor): the
    // record it made follows the new ID; never a second record for it.
    const made = madeFrom.get(heading.id);
    const other = (linkedTo.get(heading.id) ?? []).find((i) => i.id !== id);
    if (!byId.has(id) && other) {
      if (made !== other)
        throw new PlanVersionError(
          "invalid-input",
          `The heading now named ${id} is the one record ${other.id} is linked to, and ${other.id} was not made from it; nothing was saved. Rename ${other.id} to ${id} yourself, or give the heading back its ID.`,
          [other.id, id],
        );
      report.renamed.push({ from: other.id, to: id });
    } else if (made && made.id !== id && byId.has(id))
      throw new PlanVersionError(
        "invalid-input",
        `The heading that made ${made.id} now names ${id}, and ${id} is already a record; nothing was saved. Choose another ID for the heading, or remove ${id}.`,
        [made.id, id],
      );
    const renamedFrom = report.renamed.find((r) => r.to === id)?.from;
    const record = byId.get(renamedFrom ?? id);
    const given = { kind: kind ?? "requirement", title, note };
    // What the heading gives its record, to tell later whether it changed.
    const fromHeading = {
      heading: heading.id,
      hash: hash(JSON.stringify([given.kind, title, note])),
    };
    const link = {
      heading: heading.id,
      ...(renamedFrom ? { renameFrom: renamedFrom } : {}),
    };
    if (!record) {
      inputs.push({ item: id, ...given, ...link, fromHeading });
      report.created.push(id);
    } else if (
      !record.links.some(
        (l) => l.kind === headingConnection && l.target === heading.id,
      )
    ) {
      // An existing record is adopted: linked, its own fields kept for good.
      inputs.push({ item: id, ...link });
      report.linked.push(id);
    } else if (
      record.fromHeading?.heading === heading.id &&
      record.fromHeading.hash !== fromHeading.hash
    ) {
      // Made from this heading, and the heading changed since.
      inputs.push({ item: id, ...given, ...link, fromHeading });
      report.updated.push(id);
    } else {
      inputs.push({
        item: id,
        ...(renamedFrom ? { renameFrom: renamedFrom } : {}),
      });
      if (!renamedFrom) report.unchanged.push(id);
    }
  }
  for (const item of items)
    for (const l of item.links)
      if (
        l.kind === headingConnection &&
        l.target.startsWith("heading:") &&
        !exists(l.target)
      )
        report.removed.push({ item: item.id, heading: l.target });
  return { inputs, report };
}

export { headingRegistryPath };
