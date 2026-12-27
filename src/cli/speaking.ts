// SPDX-License-Identifier: MIT
/** What the commands share with which people and agents talk to each other:
 * who speaks, how they are named, and how a refusal is told. */
import { resolve } from "node:path";
import { projectRoot } from "../architecture/code-links-store.js";
import { PlanVersionError } from "../architecture/plan-versions.js";
import type { Who } from "../architecture/question.js";
import type { TalkStands } from "../architecture/question-talk.js";
import { nameInGit } from "../project/git-name.js";
import { errorMessage } from "../shared/error-message.js";
import { canAskTrust, initialiseForCliWrite, isSetUp } from "./main-trust.js";

export const usage = (message: string) =>
  new PlanVersionError("invalid-input", message);

interface Speaker {
  is: Who["is"];
  /** None where nobody knows it: a list can do without. */
  name: string | undefined;
  who: () => Who;
}
async function speaks(
  { by, agent }: { by?: string | undefined; agent?: string | undefined },
  root: string,
  signal: AbortSignal,
): Promise<Speaker> {
  if (by !== undefined && agent !== undefined)
    throw usage("Give --by for a person or --agent for an agent, not both.");
  const is = agent === undefined ? "person" : "agent";
  const name =
    (agent ?? by)?.trim() || (await nameInGit(root, signal)) || undefined;
  if (name !== undefined && name.length > 120)
    throw usage("A name has at most 120 characters.");
  return {
    is,
    name,
    who: () => {
      if (!name) throw usage("Who are you? Add --by NAME.");
      return { name, is };
    },
  };
}
/** Where a command works and who types it: a person, as they are called in Git
 * unless they say so, or an agent. What begins something in a project that was
 * never set up sets it up, once `begins` has refused nothing: a refusal leaves
 * nothing behind. Whatever else is written there is for another worktree, and
 * goes into a folder that Git ignores. */
export async function speaker(
  values: {
    root?: string | undefined;
    by?: string | undefined;
    agent?: string | undefined;
  },
  signal: AbortSignal,
  begins?: (root: string, who: () => Who) => void,
): Promise<Speaker & { root: string }> {
  const start = resolve(values.root ?? ".");
  if (begins && !(await isSetUp(start))) {
    const { name, who } = await speaks(values, start, signal);
    // Git's name counts in a trusted project: whoever can be asked may say so.
    if (name || !canAskTrust()) begins(start, who);
    await initialiseForCliWrite(start, signal);
  }
  const root = await projectRoot(start);
  return { root, ...(await speaks(values, root, signal)) };
}
/** The whole number an option gives, under the option's name. */
export function wholeNumber<Name extends string>(
  option: Name,
  text: string | undefined,
): { [name in Name]?: number } {
  if (text === undefined) return {};
  if (!/^\d{1,9}$/.test(text) || (option === "limit" && !Number(text)))
    throw usage(`--${option} takes a whole number.`);
  return { [option]: Number(text) } as { [name in Name]: number };
}

export const target = (waitsFor: string) =>
  waitsFor === "person"
    ? "a person"
    : waitsFor === "agent"
      ? "an agent"
      : waitsFor;
export const spoken = ({ name, passedOnBy }: Who) =>
  name + (passedOnBy ? `, passed on by ${passedOnBy}` : "");
export const indented = (text: string, by = "  ") =>
  text.split("\n").map((line) => by + line);
/** What a message does, beside its writer. */
export const doing: Record<string, string> = {
  "asks-back": " · asks back",
  resolves: " · says it is resolved",
  opens: " · opens it again",
};
export const resolvedWords = (resolved: TalkStands["resolved"]) =>
  resolved
    ? [
        resolved.isClaim
          ? `${resolved.by.name} says it is resolved: is it?`
          : `resolved by ${resolved.by.name}`,
      ]
    : [];

/** Tells why a command did nothing, and gives its exit code. */
export function toldFailure(
  error: unknown,
  {
    command,
    json,
    signal,
    hint = () => "",
  }: {
    command: string;
    json: boolean;
    signal: AbortSignal;
    /** What to do about it, by the error's code. */
    hint?: (code: string) => string;
  },
): number {
  const { code: known, items } = error as {
    code?: unknown;
    items?: readonly string[];
  };
  const code = typeof known === "string" ? known : "error",
    exitCode = signal.aborted ? 130 : 3,
    message = errorMessage(error);
  if (json)
    process.stdout.write(
      JSON.stringify({
        command,
        status: "error",
        exitCode,
        error: { code, message, ...(items?.length ? { items } : {}) },
      }) + "\n",
    );
  else process.stderr.write(`${message}${hint(code)}\n`);
  return exitCode;
}
