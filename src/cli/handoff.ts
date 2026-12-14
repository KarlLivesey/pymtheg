// SPDX-License-Identifier: MIT
import { compareHandoff, inventory } from "../project/handoff.js";
import { checkHandoff, writeHandoff } from "../project/handoff-file.js";
import { identity } from "../shared/identity.js";

export const handoffUsage = `${identity.cli} handoff compare BEFORE AFTER [--json]
${identity.cli} handoff manifest DIRECTORY FILE [--json]
${identity.cli} handoff check FILE DIRECTORY [--json]
  Compare two directories or write a new manifest and check a copy offline.
  The manifest shares selected model paths, saved scenario names, shared
  design file paths and their hashes. Review these before sharing.
  Exit 0 for a match or successful write, 1 for differences or 3 on error.
`;

export async function handoffCommand(args: string[], signal: AbortSignal) {
  const json = args.includes("--json");
  const [action, before, after, ...extra] = args.filter(
    (arg) => arg !== "--json",
  );
  try {
    if (
      (action !== "compare" && action !== "manifest" && action !== "check") ||
      !before ||
      !after ||
      before.startsWith("--") ||
      after.startsWith("--") ||
      extra.length
    )
      throw Error("Use: " + handoffUsage);
    if (action === "manifest") {
      const counts = await writeHandoff(before, after, signal);
      const disclosure =
        "Review file paths, scenario names and hashes before sharing.";
      process.stdout.write(
        json
          ? JSON.stringify({
              command: action,
              exitCode: 0,
              ...counts,
              disclosure,
            }) + "\n"
          : `Wrote ${JSON.stringify(after)} with ${counts.models} selected models, ${counts.scenarios} saved scenarios and ${counts.designFiles} shared design files.\n${disclosure}\n`,
      );
      return 0;
    }
    const result =
      action === "check"
        ? await checkHandoff(before, after, signal)
        : await compareHandoff(await inventory(before, signal), after, signal);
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
          command: action ?? null,
          status: "error",
          exitCode,
          error: { message },
        }) + "\n",
      );
    else process.stderr.write(`Handoff error: ${message}\n`);
    return exitCode;
  }
}
