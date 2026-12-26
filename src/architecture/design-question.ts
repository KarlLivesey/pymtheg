// SPDX-License-Identifier: MIT
/** What a person is asked when a design changed in two places
 * (design-together.ts), and how they answer. */
import {
  changedName,
  isVersion,
  deletedWords,
  versionsChoice,
  type Choose,
  type Circle,
  type DeletedRecord,
  type OtherVersions,
  type Side,
} from "./design-belongs.js";
import { ArchitectureConflict } from "./import-merge.js";

/** Asked of a choice: which side goes on whole. */
export const everything = "*";

const howToKeep =
  "Ask the person whose design it is which to keep, then run `pymtheg plan keep saved` (what Pymtheg saved) or `pymtheg plan keep files` (what the files say).";
const forEach = " To choose for each: `pymtheg plan keep saved ID… files ID…`.";
const most = 5;
const more = (all: readonly unknown[]) =>
  all.length > most
    ? ` and ${(all.length - most).toLocaleString("en")} more`
    : "";

/** A person has to choose: nothing was changed. */
export class AskAPerson extends ArchitectureConflict {
  /** What an agent is told to do next. */
  readonly action =
    "Call again once the person has chosen. No complete answer is claimed.";
}

/** What is planned waits as a whole: which version each side is open in. */
function openWords({ saved, files }: OtherVersions) {
  const isSame = saved === files;
  const what = !isSame
    ? "not the same version is open"
    : saved === null
      ? "both finished the open version"
      : `each went on to ${saved} by itself`;
  const goesOn = (id: string | null, as: string) =>
    `${id ?? "none"}${isSame ? as : ""}`;
  return `What is planned was changed in both, and ${what}: \`keep saved\` goes on with ${goesOn(saved, " as it was saved")}, \`keep files\` with ${goesOn(files, " as it is in the files")} (alone: \`keep saved ${versionsChoice}\`).`;
}

/** Both changed the same, each its own way. */
export class DesignChangedTwice extends AskAPerson {
  constructor({
    paths,
    links,
    deleted,
    versions,
    circles,
  }: {
    /** The files with two texts. */
    paths: readonly string[];
    /** The records with two texts of a code link, by their files. */
    links: readonly string[];
    deleted: readonly DeletedRecord[];
    versions: OtherVersions | undefined;
    circles: readonly Circle[];
  }) {
    const names = [
      ...new Set([
        ...paths.map((path) =>
          isVersion(path) ? `Version ${changedName(path)}` : changedName(path),
        ),
        ...links.map((path) => `a code link of ${changedName(path)}`),
      ]),
    ];
    const said = [
      names.length &&
        `Two versions of ${names.slice(0, most).join(", ")}${more(names)}: Pymtheg saved one, and a pull, a checkout or an editor changed the files in .pymtheg/design/ before it was written there.`,
      ...deleted
        .slice(0, most)
        .map(
          (one) =>
            `${deletedWords(one)}: \`keep ${one.by === "saved" ? "files" : "saved"}\` keeps it with its place in the plan, \`keep ${one.by}\` deletes it${one.other === "used" ? " with the change that uses it" : ""}.`,
        ),
      deleted.length > most && `So were${more(deleted).slice(4)} records.`,
      ...circles
        .slice(0, most)
        .map(
          ({ saved, files }) =>
            `${saved.join(", ")} was put here, ${files.join(", ")} in the files: only one of the two can be.`,
        ),
      versions && openWords(versions),
    ];
    super(
      `${said.filter(Boolean).join(" ")} Nothing is lost yet; nothing is saved until one is kept. ${howToKeep}${forEach}`,
    );
  }
}

/** What both changed holds for each alone, and not together. */
export class DesignApart extends AskAPerson {
  constructor(
    problem: string,
    /** The records and documents of the other side that each side goes on
     * without. */
    without: Readonly<Record<Side, readonly string[]>>,
  ) {
    const goesOn = (side: Side, other: string) => {
      const names = without[side];
      return `\`pymtheg plan keep ${side} --whole\` goes on ${names.length ? `without ${names.length.toLocaleString("en")} ${names.length === 1 ? "record or document" : "records or documents"} ${other} (${names.slice(0, most).join(", ")}${more(names)})` : `and leaves out nothing ${other}`}`;
    };
    super(
      `What Pymtheg saved and what a pull, a checkout or an editor changed in .pymtheg/design/ do not go together: ${problem} Nothing was changed. Fix it in the files, or ask the person whose design it is which side goes on as a whole: ${goesOn("saved", "changed in the files")}; ${goesOn("files", "saved by Pymtheg")}. What is left out stays in the history.`,
    );
  }
}

/** Refuses a name a choice was given for that waits for none. */
export function refuseUnasked(
  named: Iterable<string>,
  asked: readonly string[],
) {
  const names = new Set(asked.flatMap((path) => [path, changedName(path)]));
  const unasked = [...named].filter((name) => !names.has(name));
  if (unasked.length)
    throw new ArchitectureConflict(
      `${unasked.slice(0, most).join(", ")}${more(unasked)} ${unasked.length === 1 ? "does" : "do"} not wait for a choice. ${asked.length ? `What waits: ${[...new Set(asked.map(changedName))].slice(0, most).join(", ")}${more(asked)}.` : "Nothing does."} Nothing was changed.`,
    );
}

/** The choice said in words: `saved` or `files` alone for everything, or each
 * with the records and files it is for ("saved R1 R4 files D2"). */
export function chosenIn(words: readonly string[]): {
  choose: Choose;
  /** The names given, each with its side. */
  named: ReadonlyMap<string, Side>;
} | null {
  const isSide = (word: string | undefined): word is Side =>
    word === "saved" || word === "files";
  const first = words[0];
  if (!isSide(first)) return null;
  if (words.length === 1) return { choose: () => first, named: new Map() };
  const named = new Map<string, Side>();
  let side: Side = first,
    last = "";
  for (const word of words) {
    if (isSide(word)) {
      if (isSide(last)) return null;
      side = word;
    } else {
      if (named.has(word)) return null;
      named.set(word, side);
    }
    last = word;
  }
  if (isSide(last)) return null;
  return {
    choose: (path) => named.get(path) ?? named.get(changedName(path)),
    named,
  };
}
