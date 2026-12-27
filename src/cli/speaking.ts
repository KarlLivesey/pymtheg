// SPDX-License-Identifier: MIT
/** What the commands share with which people and agents talk to each other:
 * who speaks, how they are named, and how a refusal is told. */
import { PlanVersionError } from "../architecture/plan-versions.js";
import type { Who } from "../architecture/question.js";
import type { TalkStands } from "../architecture/question-talk.js";
import { nameInGit } from "../project/git-name.js";
import { errorMessage } from "../shared/error-message.js";

export const usage = (message: string) =>
  new PlanVersionError("invalid-input", message);

/** Who types: a person, as they are called in Git unless they say so, or an
 * agent. `who` refuses where no name is known; a list can do without. */
export async function speaker(
  { by, agent }: { by?: string | undefined; agent?: string | undefined },
  root: string,
  signal: AbortSignal,
): Promise<{ is: Who["is"]; name: string | undefined; who: () => Who }> {
  if (by !== undefined && agent !== undefined)
    throw usage("Give --by for a person or --agent for an agent, not both.");
  const is = agent === undefined ? "person" : "agent";
  const name =
    (agent ?? by)?.trim() || (await nameInGit(root, signal)) || undefined;
  return {
    is,
    name,
    who: () => {
      if (!name) throw usage("Who are you? Add --by NAME.");
      if (name.length > 120) throw usage("A name has at most 120 characters.");
      return { name, is };
    },
  };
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
