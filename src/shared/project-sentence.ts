// SPDX-License-Identifier: MIT
/** What is happening with a project, in one sentence of three facts at most:
 * how far the open version is, what was built, and what waits for you. Home
 * begins with it, and so does `pymtheg report`. */
import type { PlanListVersion } from "./plan-list.js";

/** `1 record`, `2,000 records`. */
export const many = (n: number, one: string, more: string): string =>
  `${n.toLocaleString("en")} ${n === 1 ? one : more}`;

export type VersionNow = Pick<
  PlanListVersion,
  "id" | "title" | "open" | "total" | "done"
>;
export interface ProjectNow {
  /** False while the plan is not read, or cannot be. */
  isPlanRead: boolean;
  /** False where the plan has none at all. */
  hasRecords?: boolean;
  /** The open version, or the last one. */
  version?: VersionNow | undefined;
  /** What happened in a time; each only where it is known. */
  built?: number | undefined;
  /** What reached the main branch; `isPart` where there can be more. */
  reached?: { count: number; branch: string; isPart: boolean } | undefined;
  /** That time: "since yesterday, 17:40". */
  said: string;
  /** What waits for whoever reads it; `isShort` where there is little room. */
  waiting: { questions: number; feedback: number; isShort?: boolean };
}
export const versionName = ({ title, id }: Pick<VersionNow, "id" | "title">) =>
  title || id;

export function projectSentence(now: ProjectNow): string {
  const { version, built, reached, said } = now,
    { questions, feedback, isShort } = now.waiting,
    parts: string[] = [];
  if (version?.open && version.total > 0)
    parts.push(
      `${versionName(version)} is ${version.done.toLocaleString("en")} of ${version.total.toLocaleString("en")} done`,
    );
  if (built)
    parts.push(
      `${many(built, "record got its", "records got their")} code ${said}`,
    );
  else if (reached?.count)
    parts.push(
      `${reached.isPart ? "at least " : ""}${many(reached.count, "change", "changes")} reached ${reached.branch} ${said}`,
    );
  if (questions && feedback)
    parts.push(
      isShort
        ? `${(questions + feedback).toLocaleString("en")} things wait for you`
        : `${many(questions, "question", "questions")} and ${many(feedback, "piece", "pieces")} of feedback wait for you`,
    );
  else if (questions)
    parts.push(
      `${many(questions, "question waits", "questions wait")} for you`,
    );
  else if (feedback)
    parts.push(
      `${many(feedback, "piece of feedback waits", "pieces of feedback wait")} for you`,
    );
  if (!parts.length)
    return version?.open
      ? `${versionName(version)} has no records yet.`
      : !now.isPlanRead
        ? ""
        : now.hasRecords === false
          ? "Nothing is planned here yet."
          : "No version is open.";
  const last = parts.length > 1 ? parts.pop()! : undefined,
    all = parts.join("; ") + (last ? `, and ${last}` : "");
  return `${all.charAt(0).toUpperCase()}${all.slice(1)}.`;
}
