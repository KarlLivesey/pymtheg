// SPDX-License-Identifier: MIT
/** What a person is asked when a design changed in two places
 * (design-together.ts), and how they answer. */
import type {
  DesignAnswer,
  DesignQuestion,
} from "../shared/design-questions.js";
import { hash } from "../shared/identity.js";
import {
  changedName,
  isVersion,
  deletedWords,
  versionsChoice,
  type Choose,
  type Side,
} from "./design-belongs.js";
import { ArchitectureConflict } from "./import-merge.js";

/** Asked of a choice: which side goes on whole. */
export const everything = "*";

const howToKeep = (isBoth: boolean) =>
  `Ask the person whose design it is which to keep, then run \`pymtheg plan keep saved\` (what Pymtheg saved)${isBoth ? "," : " or"} \`pymtheg plan keep files\` (what the files say)${isBoth ? " or `pymtheg plan keep both` (both of two new records with one ID)" : ""}.`;
const forEach = " To choose for each: `pymtheg plan keep saved ID… files ID…`.";
const most = 5;
const more = (all: readonly unknown[]) =>
  all.length > most
    ? ` and ${(all.length - most).toLocaleString("en")} more`
    : "";

/** A person has to choose: nothing was changed. */
export class AskAPerson extends ArchitectureConflict {
  /** No fault of the call, which an agent would try to mend. */
  readonly code = "person-must-choose";
  /** What an agent is told to do next. */
  readonly action =
    "Ask the person. Do not settle it in the design files yourself: that would drop one of the two texts without their choice. Call again once they have chosen. No complete answer is claimed.";
  constructor(
    message: string,
    readonly questions: readonly DesignQuestion[],
  ) {
    super(message);
  }
}

/** Another whenever one of the questions is. */
export const questionsDigest = (questions: readonly DesignQuestion[]) =>
  hash(JSON.stringify(questions));

const asRead = (name: string) => name.replace(/^documents\//, "");
const other = (side: Side): Side => (side === "saved" ? "files" : "saved");
/** One question in words, with what each choice does; a text is only named. */
function inOneSentence(question: DesignQuestion): string | undefined {
  switch (question.of) {
    case "deleted": {
      const { by, other: did } = question;
      return `${deletedWords(question)}: \`keep ${other(by)}\` keeps it with its place in the plan, \`keep ${by}\` deletes it${did === "used" ? " with the change that uses it" : ""}.`;
    }
    case "circle":
      return `${question.saved.join(", ")} was put here, ${question.files.join(", ")} in the files: only one of the two can be.`;
    case "versions":
      return openWords(question);
    case "renamed":
      return `${question.name} got another ID in both: \`keep saved ${question.name}\` calls it ${question.saved}, \`keep files ${question.name}\` ${question.files}.`;
    case "twins": {
      const { name, moves, to, document } = question,
        where = moves === "saved" ? "saved here" : "in the files";
      return document
        ? `A new record and one in ${asRead(document)} are both called ${name}: \`keep both ${name}\` keeps both, the record ${where} becomes ${to}${moves === "files" ? ` (others may have it as ${name} already)` : ""}.`
        : `Two new records are called ${name}: \`keep both ${name}\` keeps both, the one ${where} becomes ${to}; \`keep saved ${name}\` or \`keep files ${name}\` if it is one record, with that text.`;
    }
    default:
      return undefined;
  }
}

/** What is planned waits as a whole: which version each side is open in. */
function openWords({
  saved,
  files,
}: {
  saved: string | null;
  files: string | null;
}) {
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
  constructor(questions: readonly DesignQuestion[]) {
    const names = [
      ...new Set(
        questions.flatMap((one) =>
          one.of === "text"
            ? [isVersion(one.path) ? `Version ${one.name}` : one.name]
            : one.of === "link"
              ? [`a code link of ${one.name}`]
              : [],
        ),
      ),
    ];
    const sentences = questions.flatMap((one) => inOneSentence(one) ?? []);
    const said = [
      names.length &&
        `Two versions of ${names.slice(0, most).join(", ")}${more(names)}: Pymtheg saved one, and a pull, a checkout or an editor changed the files in .pymtheg/design/ before it was written there.`,
      ...sentences.slice(0, most),
      sentences.length > most &&
        `So it is with${more(sentences).slice(4)} others.`,
    ];
    super(
      `${said.filter(Boolean).join(" ")} Nothing is lost yet; nothing is saved until one is kept. ${howToKeep(questions.some(({ of }) => of === "twins"))}${forEach} Studio shows both side by side.`,
      questions,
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
    const goesOn = (side: Side, where: string) => {
      const names = without[side];
      return `\`pymtheg plan keep ${side} --whole\` goes on ${names.length ? `without ${names.length.toLocaleString("en")} ${names.length === 1 ? "record or document" : "records or documents"} ${where} (${names.slice(0, most).join(", ")}${more(names)})` : `and leaves out nothing ${where}`}`;
    };
    super(
      `What Pymtheg saved and what a pull, a checkout or an editor changed in .pymtheg/design/ do not go together: ${problem} Nothing was changed. Fix it in the files, or ask the person whose design it is which side goes on as a whole: ${goesOn("saved", "changed in the files")}; ${goesOn("files", "saved by Pymtheg")}. What is left out stays in the history.`,
      [
        {
          of: "whole",
          path: everything,
          // What to do about it is said for a save.
          problem: /^.*?[.:](?= |$)/.exec(problem)?.[0] ?? problem,
          without: {
            saved: without.saved.map(asRead),
            files: without.files.map(asRead),
          },
        },
      ],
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
 * with the records and files it is for ("saved R1 R4 files D2"). `both` is for
 * two new records with the same ID, and where each changed another field. */
export function chosenIn(words: readonly string[]): {
  choose: Choose<DesignAnswer>;
  /** The names given, each with its side. */
  named: ReadonlyMap<string, DesignAnswer>;
} | null {
  const isSide = (word: string | undefined): word is DesignAnswer =>
    word === "saved" || word === "files" || word === "both";
  const first = words[0];
  if (!isSide(first)) return null;
  if (words.length === 1) return { choose: () => first, named: new Map() };
  const named = new Map<string, DesignAnswer>();
  let side: DesignAnswer = first,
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
