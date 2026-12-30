// SPDX-License-Identifier: MIT
// What changed in the plan, in words: all of it in one sentence, and each
// record in one line, with the words its own page uses.
import { withArticle } from "../../../src/shared/project-sentence";
import type {
  ChangeCounts,
  RecordChange,
  Saved,
} from "../../../src/shared/plan-changes";
import { capital, few } from "../../../src/shared/project-sentence";
import { object } from "../../../src/shared/guards";
import { whatChanged } from "../plan/what-changed";

/** "Since yesterday, 17:40, four records changed, two are new and one is
 * gone.": in the parts between which a line is best broken. */
export function changesSentence(counts: ChangeCounts, said: string): string[] {
  const { changed, back, gone, passed, isMore } = counts,
    all = changed + back + gone + passed + counts.new;
  if (isMore)
    return [
      `${capital(said)},`,
      `more than ${all.toLocaleString("en")} records changed.`,
    ];
  const parts = (
    [
      [changed, "changed", "changed"],
      [counts.new, "is new", "are new"],
      [gone, "is gone", "are gone"],
      [back, "changed and is as it was", "changed and are as they were"],
      [passed, "came and went", "came and went"],
    ] as const
  )
    .filter(([n]) => n > 0)
    // The first one says what they are.
    .map(([n, one, more], i) =>
      i ? few(n, one, more) : few(n, `record ${one}`, `records ${more}`),
    );
  if (!parts.length) return ["No record of the plan changed", `${said}.`];
  const last = parts.pop()!,
    before = parts.pop();
  return [
    `${capital(said)},`,
    ...parts.map((part) => `${part},`),
    `${before ? `${before} and ` : ""}${last}.`,
  ];
}

/** After "What changed …". */
export const whyNotKnown =
  "is not known: it came from another checkout, was taken out of the history, or is from before changes were kept.";

export const tags: Partial<Record<RecordChange["change"], string>> = {
  new: "new",
  gone: "taken out",
  passed: "taken out",
};

/** Nothing where a save does not say who made it. */
export const savedByWords = ({
  by,
  agent = "an agent",
}: Pick<Saved, "by" | "agent">): string =>
  by === null
    ? ""
    : {
        studio: "in Studio",
        agent: `by ${agent}`,
        command: "on the command line",
        files: "in the files",
      }[by];

export const often = (n: number) =>
  n === 1 ? "once" : n === 2 ? "twice" : few(n, "time", "times");
const version = (id: string, name: string, data: unknown) => ({
  entity: {
    id: `plan:${id}`,
    name,
    document: "",
    kind: "requirement" as const,
  },
  data,
  edges: [],
});
/** All that is different in it, by the names its own page uses. */
export const differencesOf = (
  { id, title, was, now }: Pick<RecordChange, "id" | "title" | "was" | "now">,
  names: Record<string, string>,
) =>
  whatChanged(
    version(id, title, was),
    version(id, title, now),
    (target) => names[target] || target.replace(/^plan:/, ""),
  );
export interface Said {
  says: string;
  /** What of it stands there since, or was decided: the part one looks for. */
  now?: string;
  more?: string;
}
/** What is different, the first of it in words, and how much more there is. */
export function changeSaid(
  { id, title, change, times, was, now, answer, said, ...saved }: RecordChange,
  names: Record<string, string>,
  you: string | null,
): Said {
  if (answer) {
    const who = answer.by === you ? "You" : answer.by || "Somebody";
    return {
      says: `${who} decided “${answer.title}”.`,
      now: answer.title,
    };
  }
  if (said && change === "changed")
    return {
      says: `${capital(few(said, "thing was", "things were"))} said to it.`,
    };
  if (change === "back")
    return { says: `Changed ${often(times)}, and as it was again.` };
  if (change === "passed") return { says: "Written down and taken out again." };
  if (change === "new" || change === "gone") {
    const { parent, kind } = object(now) ? now : object(was) ? was : {},
      // Where its name of then was not kept, its ID stands there.
      of =
        typeof parent === "string"
          ? names[parent] || parent.replace(/^plan:/, "")
          : undefined;
    return {
      says: of
        ? `Part of “${of}”.`
        : typeof kind === "string" && kind !== "requirement"
          ? `${capital(withArticle(kind.replaceAll("-", " ")))}.`
          : "",
      ...(change === "new" && times > 1
        ? { more: `Changed ${often(times - 1)} since${lastBy(saved)}.` }
        : {}),
    };
  }
  const changed = times > 1 ? `Changed ${often(times)}.` : "";
  if (now === undefined || was === undefined)
    return {
      says:
        now === undefined
          ? "It is too long to be compared here."
          : "How it was before was not kept.",
      ...(changed ? { more: changed } : {}),
    };
  const { told, isMore } = differencesOf({ id, title, was, now }, names),
    [first] = told,
    left = told.length + (isMore ? 1 : 0) - 1;
  const more = [
    ...(first && left ? [`And ${few(left, "thing", "things")} more.`] : []),
    ...(changed ? [changed] : []),
  ];
  return {
    ...(!first
      ? { says: "How it is stored is different." }
      : "says" in first
        ? { says: first.says, ...(first.now ? { now: first.now } : {}) }
        : { says: `${first.of} has other words now.` }),
    ...(more.length ? { more: more.join(" ") } : {}),
  };
}
/** Its line has the time of the last change, which somebody else can have made:
 * who that was is said with it, and not beside "new". */
const lastBy = (saved: Pick<Saved, "by" | "agent">) => {
  const words = savedByWords(saved);
  return words && `, last ${words}`;
};
