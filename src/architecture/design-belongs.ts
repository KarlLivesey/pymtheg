// SPDX-License-Identifier: MIT
/** What is decided whole when a design changed in two places is put together
 * (design-together.ts), because file by file it would become a plan nobody
 * wrote: a record one side deleted while the other changed or used it, with
 * all that belongs to it; which version is open, with what is planned in the
 * versions; and one code link that both made. */
import type { DesignSide } from "../shared/design-questions.js";
import { fileName, type DesignText } from "./design-text.js";
import { ArchitectureConflict } from "./import-merge.js";

export const orderFile = "plan/order";
const recordFolder = "plan/records/",
  versionFolder = "versions/";
const versionFile = /^versions\/[^/]+\/version\.json$/;
export const isVersion = (path: string) => versionFile.test(path);
/** The file of a record, by its name there. */
export const recordFile = (name: string) => `${recordFolder}${name}.json`;
/** What a person says for the choice between the versions of both. */
export const versionsChoice = "versions";

/** Which of the two texts of a file goes on: the one Pymtheg saved, or the
 * one in the folder. */
export type Side = DesignSide;
/** The side chosen for a file both changed; undefined while none is. */
export type Choose<Answer = Side> = (path: string) => Answer | undefined;

/** What a design file is of, by its ID: a record, or a version; the file's
 * path for any other. */
export function changedName(path: string): string {
  const record =
    /^(?:plan\/records|versions\/[^/]+\/entries)\/(.+)\.json$/.exec(
      path,
    )?.[1] ?? /^versions\/([^/]+)\/version\.json$/.exec(path)?.[1];
  try {
    return record === undefined ? path : decodeURIComponent(record);
  } catch {
    return path;
  }
}

/** A record one side deleted while the other changed or used it. */
export interface DeletedRecord {
  /** Its file. */
  path: string;
  name: string;
  /** The side that deleted it: to keep that side deletes the record. */
  by: Side;
  /** What the other side did with it. */
  other: "changed" | "used";
}

/** Both changed what is planned, and not the same version is open. */
export interface OtherVersions {
  /** The open version of each side, by ID; null where none is. */
  saved: string | null;
  files: string | null;
}

const sideWords = { saved: "here", files: "in the files" } as const;
/** "R1 was deleted in the files and changed here" */
export const deletedWords = ({ name, by, other }: DeletedRecord) =>
  `${name} was deleted ${sideWords[by]} and ${other} ${sideWords[by === "saved" ? "files" : "saved"]}`;

/** One side of the comparison. */
export interface OneSide {
  digests: ReadonlyMap<string, string>;
  textOf: (path: string) => string;
}
const read = (text: string) => JSON.parse(text) as Record<string, unknown>;
const recordNamed = (id: unknown) =>
  typeof id === "string" && id.startsWith("plan:")
    ? fileName(id.slice("plan:".length))
    : undefined;
/** The records a design file belongs to or leads to, by their file names: a
 * record's own, its parent's and those it is connected with; that of a
 * version's entry; that of a code link. */
export function recordsIn(path: string, side: OneSide): (string | undefined)[] {
  const own = /^(?:plan\/records|versions\/[^/]+\/entries)\/(.+)\.json$/.exec(
    path,
  )?.[1];
  if (own !== undefined && !path.startsWith(recordFolder)) return [own];
  try {
    if (own !== undefined) {
      const { parent, links } = read(side.textOf(path));
      const targets = Array.isArray(links)
        ? links.map((link: { target?: unknown }) => link.target)
        : [];
      return [own, ...[parent, ...targets].map(recordNamed)];
    }
    if (path.startsWith("links/")) {
      const key = read(side.textOf(path)).key;
      return [recordNamed((JSON.parse(String(key)) as unknown[])[0])];
    }
  } catch {
    // Unreadable: refused where it is loaded.
  }
  return [];
}

/** A record by its title and ID: "Mail (M1)". */
function nameIn(path: string, { digests, textOf }: OneSide) {
  const title = digests.has(path) && read(textOf(path)).title;
  return typeof title === "string" && title
    ? `${title} (${changedName(path)})`
    : changedName(path);
}
/** What a side changed that leads to a record, in words. */
export const usersOf = (
  record: string,
  base: ReadonlyMap<string, string>,
  side: OneSide,
): string[] => [
  ...new Set(
    [...side.digests].flatMap(([path, digest]) => {
      if (path === record || digest === base.get(path)) return [];
      const name = record.slice(recordFolder.length, -".json".length);
      if (!recordsIn(path, side).includes(name)) return [];
      const version = /^versions\/([^/]+)\//.exec(path)?.[1];
      return version
        ? [`version ${decodeURIComponent(version)}`]
        : path.startsWith("links/")
          ? ["a code link"]
          : [nameIn(path, side)];
    }),
  ),
];

/** A record one side deleted and the other changed, or used in another record,
 * a version or a code link, is one choice with all that belongs to it: its
 * file, its place in the order, its entries in versions and its code links are
 * those of the side that is kept. Puts them into `both`, and returns the
 * records without a choice and the files that are settled. */
export function settleDeleted(
  base: ReadonlyMap<string, string>,
  sides: Readonly<Record<Side, OneSide>>,
  paths: ReadonlySet<string>,
  both: DesignText,
  settled: Set<string>,
  sideOf: Choose,
) {
  const deleted: DeletedRecord[] = [];
  let isKept = false;
  for (const by of ["files", "saved"] as const) {
    const from = by === "files" ? "saved" : "files";
    const gone = new Set(
      [...base.keys()].filter(
        (path) =>
          path.startsWith(recordFolder) &&
          !sides[by].digests.has(path) &&
          sides[from].digests.has(path),
      ),
    );
    if (!gone.size) continue;
    /** What either changed of each record. */
    const belongs = new Map<string, Set<string>>();
    const inQuestion = new Set<string>();
    for (const path of paths)
      for (const side of [from, by] as const) {
        const now = sides[side].digests.get(path);
        if (now === base.get(path) || path === orderFile) continue;
        // What a side deleted says nothing any more; the other has its text.
        const named = now === undefined ? sides[from] : sides[side];
        if (!named.digests.has(path)) continue;
        const [own, ...leadsTo] = recordsIn(path, named);
        if (
          !settled.has(path) &&
          own !== undefined &&
          gone.has(recordFile(own))
        )
          belongs.set(own, (belongs.get(own) ?? new Set()).add(path));
        if (side === from)
          for (const name of [own, ...leadsTo])
            if (name !== undefined && gone.has(recordFile(name)))
              inQuestion.add(name);
      }
    // A record that may stay needs those it leads to: they are asked for, too.
    for (const name of inQuestion)
      for (const other of recordsIn(recordFile(name), sides[from]))
        if (other !== undefined && gone.has(recordFile(other)))
          inQuestion.add(other);
    for (const name of inQuestion) {
      const path = recordFile(name),
        side = sideOf(path);
      if (!side) {
        const isChanged = sides[from].digests.get(path) !== base.get(path);
        deleted.push({
          path,
          name: changedName(path),
          by,
          other: isChanged ? "changed" : "used",
        });
      }
      isKept ||= side === from;
      if (side === by) settleUsers(name, base, sides, by, paths, both, settled);
      for (const one of belongs.get(name) ?? []) {
        settled.add(one);
        if (!side) continue;
        take(one, sides[side], both);
      }
    }
  }
  return { deleted, isKept };
}

/** What the other side changed so that it needs a record that is deleted goes
 * with it: it is as the side has it that deleted the record, and one that is
 * not there takes what needs it with it, too. */
function settleUsers(
  deleted: string,
  base: ReadonlyMap<string, string>,
  sides: Readonly<Record<Side, OneSide>>,
  by: Side,
  paths: ReadonlySet<string>,
  both: DesignText,
  settled: Set<string>,
) {
  const other = sides[by === "saved" ? "files" : "saved"];
  const gone = new Set([deleted]);
  for (const name of gone)
    for (const path of paths) {
      if (settled.has(path) || !other.digests.has(path)) continue;
      if (other.digests.get(path) === base.get(path)) continue;
      if (path === `${recordFolder}${name}.json`) continue;
      if (!recordsIn(path, other).includes(name)) continue;
      settled.add(path);
      take(path, sides[by], both);
      const user = path.startsWith(recordFolder)
        ? path.slice(recordFolder.length, -".json".length)
        : undefined;
      if (user !== undefined && !sides[by].digests.has(path)) gone.add(user);
    }
}

/** Records put under each other, some here and some in the files. */
export interface Circle {
  /** "R2 under R4" of each side. */
  saved: readonly string[];
  files: readonly string[];
  /** Their files. */
  paths: readonly string[];
}
/** Records that would be part of themselves, as each side put some of them
 * under others: all of them are as the side chosen has them. */
export function settleCircles(
  base: ReadonlyMap<string, string>,
  sides: Readonly<Record<Side, OneSide>>,
  paths: ReadonlySet<string>,
  both: DesignText,
  sideOf: Choose,
): Circle[] {
  const open: Circle[] = [];
  const parentOf = (path: string, text: string | undefined) => {
    try {
      const parent = text && recordNamed(read(text).parent);
      return parent ? `${recordFolder}${parent}.json` : undefined;
    } catch {
      return undefined;
    }
  };
  const circleOf = (start: string) => {
    const members = [start];
    for (;;) {
      const next = parentOf(members.at(-1)!, both.get(members.at(-1)!));
      if (next === start) return members;
      if (!next || members.includes(next)) return null;
      members.push(next);
    }
  };
  const told = new Set<string>();
  for (const path of paths) {
    if (!path.startsWith(recordFolder) || told.has(path)) continue;
    if (
      both.get(path) === undefined ||
      sides.saved.digests.get(path) === base.get(path)
    )
      continue;
    const members = circleOf(path);
    if (!members) continue;
    for (const member of members) told.add(member);
    const put = (side: Side, other: Side) =>
      members.flatMap((member) => {
        const text = (from: Side) =>
          sides[from].digests.has(member)
            ? sides[from].textOf(member)
            : undefined;
        const parent = parentOf(member, text(side));
        return parent && parent !== parentOf(member, text(other))
          ? [
              `${nameIn(member, sides[side])} under ${nameIn(parent, sides[side])}`,
            ]
          : [];
      });
    const circle = {
      saved: put("saved", "files"),
      files: put("files", "saved"),
      paths: members,
    };
    // One side alone made it: no choice of the person's between two.
    if (!circle.saved.length || !circle.files.length) continue;
    const side = members.map(sideOf).find((chosen) => chosen);
    if (!side) open.push(circle);
    else for (const member of members) take(member, sides[side], both);
  }
  return open;
}

/** Whether a design file is a record's or a document's: what the history has
 * each text of. Pymtheg's own lists are none. */
export const isContent = (path: string) =>
  path.startsWith(recordFolder) || /^documents\/(?!\.pymtheg-)/.test(path);

/** Whether the revisions of the history have a design file's text: those of
 * the plan and of the documents. */
export const isInHistory = (path: string) => /^(?:plan|documents)\//.test(path);

/** What a design file says that is in no revision, in words: a version, an
 * entry of one, or a code link. Throws for a file nothing is known of: what it
 * says would go without a word. */
export function inWords(path: string, text: string): string {
  const [, version, name] =
    /^versions\/([^/]+)\/entries\/(.+)\.json$/.exec(path) ?? [];
  if (!isVersion(path) && name === undefined && !path.startsWith("links/"))
    throw new ArchitectureConflict(
      `${path} in the design files would be lost by this choice. Nothing was changed. Move it out of the folder, then choose again.`,
    );
  const said = read(text);
  if (version !== undefined && name !== undefined) {
    const { state, group, reason } = said;
    return [
      `${changedName(path)} in ${decodeURIComponent(version)}: ${String(state)}`,
      group ? `in the group ${JSON.stringify(group)}` : "",
      reason ? `because of ${JSON.stringify(reason)}` : "",
    ]
      .filter(Boolean)
      .join(", ");
  }
  if (versionFile.test(path)) {
    const { title, note } = said;
    return [
      `Version ${changedName(path)}`,
      title ? `with the title ${JSON.stringify(title)}` : "",
      note ? `with the note ${JSON.stringify(note)}` : "",
    ]
      .filter(Boolean)
      .join(", ");
  }
  const { record, symbol, note } = (said.body ?? {}) as {
    record?: string;
    symbol?: { identity?: string; path?: string };
    note?: string;
  };
  return `the code link of ${record?.replace(/^plan:/, "")} with ${symbol?.identity} in ${symbol?.path}${note ? `, with the note ${JSON.stringify(note)}` : ""}`;
}

/** The versions, and what is planned in them, of one side where which version
 * is open changed on one side and the other changed anything of theirs: a
 * finished version would get records, or two be open. So it is, too, where both
 * went on to a version of the same name: each decided there what goes on.
 * Returns the choice that is still to be made, if any. */
export function settleVersions(
  base: ReadonlyMap<string, string>,
  sides: Readonly<Record<Side, OneSide>>,
  paths: ReadonlySet<string>,
  both: DesignText,
  settled: Set<string>,
  sideOf: Choose,
): OtherVersions | undefined {
  const isChanged = (path: string, side: Side) =>
    sides[side].digests.get(path) !== base.get(path);
  const changed = [...paths].filter(
    (path) =>
      path.startsWith(versionFolder) &&
      (isChanged(path, "saved") || isChanged(path, "files")),
  );
  const differ = changed.some(
    (path) => sides.saved.digests.get(path) !== sides.files.digests.get(path),
  );
  const touched = (side: Side) => changed.some((path) => isChanged(path, side));
  if (!differ || !touched("saved") || !touched("files")) return undefined;
  const openIn = (side: Side) => {
    for (const path of paths)
      if (versionFile.test(path) && sides[side].digests.has(path)) {
        const { id, status } = read(sides[side].textOf(path));
        if (status === "open") return String(id);
      }
    return null;
  };
  const open = { saved: openIn("saved"), files: openIn("files") };
  // The same one is open: the one both had, unless both finished it.
  const isFinished = (path: string, side: Side) =>
    versionFile.test(path) &&
    isChanged(path, side) &&
    sides[side].digests.has(path) &&
    read(sides[side].textOf(path)).status === "finished";
  if (
    open.saved === open.files &&
    !changed.some(
      (path) => isFinished(path, "saved") && isFinished(path, "files"),
    ) &&
    (open.saved === null ||
      base.has(`${versionFolder}${fileName(open.saved)}/version.json`))
  )
    return undefined;
  const side = sideOf(versionsChoice);
  for (const path of changed) {
    settled.add(path);
    if (side) take(path, sides[side], both);
  }
  return side ? undefined : open;
}

/** A code link both made, in words, with the file of its record. */
export interface LinkTwice {
  path: string;
  /** Of its record. */
  name: string;
  saved: string;
  files: string;
}
/** The question for a link with two texts, by the file of the one saved here. */
export const linkTwice = (
  here: string,
  inFiles: string,
  sides: Readonly<Record<Side, OneSide>>,
): LinkTwice => ({
  path: here,
  name: changedName(recordOf(here, sides.saved)),
  saved: inWords(here, sides.saved.textOf(here)),
  files: inWords(inFiles, sides.files.textOf(inFiles)),
});
/** The file of the record a code link is of. */
export function recordOf(link: string, side: OneSide): string {
  const [own] = recordsIn(link, side);
  return own === undefined ? link : recordFile(own);
}

/** Two files for the link of one record with one symbol, one made on each
 * side: that of the side chosen for the record. Returns the links without a
 * choice. */
export function settleLinks(
  base: ReadonlyMap<string, string>,
  sides: Readonly<Record<Side, OneSide>>,
  both: DesignText,
  settled: Set<string>,
  sideOf: Choose,
): LinkTwice[] {
  const made = (side: Side) =>
    new Map(
      [...sides[side].digests].flatMap(([path, digest]) => {
        if (!path.startsWith("links/") || digest === base.get(path)) return [];
        const { key, removed } = read(sides[side].textOf(path));
        return removed ? [] : [[String(key), path] as const];
      }),
    );
  const open: LinkTwice[] = [];
  const saved = made("saved");
  if (!saved.size) return open;
  for (const [key, inFiles] of made("files")) {
    const here = saved.get(key);
    if (!here || here === inFiles || settled.has(here) || settled.has(inFiles))
      continue;
    const words = (path: string, side: Side) =>
      inWords(path, sides[side].textOf(path));
    // The same link: the one others have already.
    const side =
      words(here, "saved") === words(inFiles, "files") ? "files" : sideOf(here);
    if (!side) open.push(linkTwice(here, inFiles, sides));
    for (const path of [here, inFiles]) {
      settled.add(path);
      if (side) take(path, sides[side], both);
    }
  }
  return open;
}

function take(path: string, from: OneSide, both: DesignText) {
  if (from.digests.has(path)) both.set(path, from.textOf(path));
  else both.delete(path);
}

/** Takes what is planned of a record that is gone out of the versions. Returns
 * why not, if a finished version has it: that one stays as it was. */
export function dropEntries(
  base: ReadonlyMap<string, string>,
  both: DesignText,
): string | undefined {
  for (const path of [...both.keys()]) {
    const [, version, name] =
      /^versions\/([^/]+)\/entries\/(.+)\.json$/.exec(path) ?? [];
    if (name === undefined) continue;
    const record = `${recordFolder}${name}.json`;
    if (!base.has(record) || both.has(record)) continue;
    const head = both.get(`${versionFolder}${version}/version.json`);
    if (head !== undefined && read(head).status === "finished")
      return `${changedName(record)} is part of the finished version ${String(read(head).id)}, so it cannot be deleted: keep it too, or the versions of the side that deleted it.`;
    both.delete(path);
  }
  return undefined;
}
