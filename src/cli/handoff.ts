// SPDX-License-Identifier: MIT
import { compareHandoff } from "../project/handoff.js";
import { identity } from "../shared/identity.js";

export const handoffUsage = `${identity.cli} handoff compare BEFORE AFTER [--json]
  Compare two directories by selected model path, saved scenario name and
  shared design file path. Reads files only. Exit 0 for a match, 1 for
  differences or 3 on error.
`;

export async function handoffCommand(args: string[], signal: AbortSignal) {
  const json = args.includes("--json");
  try {
    const [action, before, after, ...extra] = args.filter(
      (arg) => arg !== "--json",
    );
    if (
      action !== "compare" ||
      !before ||
      !after ||
      before.startsWith("--") ||
      after.startsWith("--") ||
      extra.length
    )
      throw Error("Use: " + handoffUsage);
    const result = await compareHandoff(before, after, signal);
    const exitCode = Object.values(result).some((group) => group.changes.length)
      ? 1
      : 0;
    if (json) {
      process.stdout.write(
        JSON.stringify({ command: action, exitCode, ...result }) + "\n",
      );
    } else {
      for (const [key, label] of [
        ["models", "Selected models"],
        ["scenarios", "Saved scenarios"],
        ["designFiles", "Shared design files"],
      ] as const) {
        const group = result[key];
        process.stdout.write(
          `${label}: ${group.before} before, ${group.after} after, ${group.changes.length} difference${group.changes.length === 1 ? "" : "s"}\n`,
        );
        for (const change of group.changes)
          process.stdout.write(
            `  ${change.change} ${JSON.stringify(change.path)}\n`,
          );
      }
    }
    return exitCode;
  } catch (error) {
    const exitCode = signal.aborted ? 130 : 3;
    const message = error instanceof Error ? error.message : String(error);
    if (json)
      process.stdout.write(
        JSON.stringify({
          command: args[0] ?? null,
          status: "error",
          exitCode,
          error: { message },
        }) + "\n",
      );
    else process.stderr.write(`Handoff error: ${message}\n`);
    return exitCode;
  }
}
