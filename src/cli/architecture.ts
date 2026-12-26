// SPDX-License-Identifier: MIT
/** `pymtheg architecture contracts`: whether every imported catalogue's call
 * edges agree with the signatures they call, as the MCP `read_architecture`
 * contracts section reports them (architecture/catalogue-contracts.ts).
 * The functions are read a page at a time and written as each page is
 * checked, so a large catalogue is never held whole. Exit 0 when every
 * argument agrees, 1 on any disagreement, 2 when the rest agrees but some
 * are unresolved (never a pass), 3 when it cannot be read. */
import { identity } from "../shared/identity.js";
import type {
  Agreement,
  FunctionContracts,
} from "../architecture/catalogue-contracts.js";

export const architectureUsage = `${identity.cli} architecture contracts [--root DIRECTORY] [--revision ID] [--json]
  contracts   check each imported catalogue function's call edges against the
              signatures they call: each argument agrees, disagrees (with the
              checker's message) or is unresolved (with its reason)
  exit 0 every argument agrees, 1 any disagrees, 2 some unresolved, 3 error
`;

/** A function's disagreements and unresolved arguments, one per line. */
function functionLines(f: FunctionContracts): string[] {
  const lines = f.rows
    .filter((r) => r.agreement !== "agrees")
    .map((r) =>
      r.role === "result"
        ? `  result ${r.type ?? ""}: ${r.agreement}: ${r.reasons.join("; ")}`
        : `  step ${r.step} → ${r.to}${r.parameter ? ` ${r.parameter}` : ""}${r.bound ? ` = ${r.bound}` : ""}: ${r.dynamic ? "dynamic, " : ""}${r.agreement}: ${r.reasons.join("; ")}`,
    );
  for (const error of f.errors) lines.push(`  disagrees: ${error}`);
  return lines.length ? [`${f.id} ${f.key} (${f.document})`, ...lines] : [];
}

export async function architectureCommand(
  args: string[],
  signal: AbortSignal,
): Promise<number> {
  const json = args.includes("--json");
  const action = args[0] ?? "";
  /** Whether the JSON object has begun (its functions list is open). */
  let opened = false;
  try {
    let root: string | undefined, revision: string | undefined;
    for (let i = 1; i < args.length; i++) {
      const arg = args[i]!;
      if (arg === "--json") continue;
      if (arg === "--root" && root === undefined && args[i + 1])
        root = args[++i]!;
      else if (arg === "--revision" && revision === undefined && args[i + 1])
        revision = args[++i]!;
      else throw Error(`Unknown or repeated architecture option ${arg}`);
    }
    if (action !== "contracts") throw Error(`Use: ${architectureUsage}`);
    const { projectRoot } = await import("../architecture/code-links-store.js");
    const project = await projectRoot(root ?? ".");
    const { architectureHead, withArchitectureAccess } = await import(
      "../architecture/access.js"
    );
    const { catalogueContracts, contractsPageLimit } = await import(
      "../architecture/catalogue-contracts.js"
    );
    const counts: Record<Agreement, number> = {
      agrees: 0,
      disagrees: 0,
      unresolved: 0,
    };
    let total = 0,
      dynamic = 0;
    await withArchitectureAccess(project, undefined, async (architecture) => {
      const at = revision ?? (await architectureHead(architecture));
      if (!at) throw Error("This project has no design yet");
      for (let offset = 0; ; ) {
        if (signal.aborted) throw Error("Cancelled");
        const page = await catalogueContracts(
          architecture,
          at,
          offset,
          contractsPageLimit,
        );
        // Nothing to check is not a pass.
        if (!page.totalFunctions)
          throw Error(
            "This design has no imported catalogue function with call edges to check",
          );
        if (json && !opened) {
          opened = true;
          process.stdout.write(
            `{"command":"contracts","revision":${JSON.stringify(page.revision)},"totalFunctions":${page.totalFunctions},"functions":[`,
          );
        }
        page.functions.forEach((f, i) =>
          process.stdout.write(
            json
              ? (offset + i ? "," : "") + JSON.stringify(f)
              : functionLines(f)
                  .map((line) => line + "\n")
                  .join(""),
          ),
        );
        for (const key of Object.keys(counts) as Agreement[])
          counts[key] += page.counts[key];
        dynamic += page.dynamic;
        total = page.totalFunctions;
        offset += page.functions.length;
        if (offset >= total || !page.functions.length) break;
      }
    });
    const exitCode = counts.disagrees ? 1 : counts.unresolved ? 2 : 0;
    process.stdout.write(
      json
        ? `],"counts":${JSON.stringify(counts)},"dynamic":${dynamic},"exitCode":${exitCode}}\n`
        : `${total} catalogue functions with call edges: ${counts.agrees} arguments agree (--json lists every row), ${counts.disagrees} disagree, ${counts.unresolved} unresolved (${dynamic} dynamic).\n`,
    );
    return exitCode;
  } catch (error) {
    const exitCode = signal.aborted ? 130 : 3;
    const message = error instanceof Error ? error.message : String(error);
    // A JSON object already begun is closed with the error.
    if (json && opened)
      process.stdout.write(
        `],"status":"error","exitCode":${exitCode},"error":${JSON.stringify({ message })}}\n`,
      );
    else if (json)
      process.stdout.write(
        JSON.stringify({
          command: action || null,
          status: "error",
          exitCode,
          error: { message },
        }) + "\n",
      );
    else process.stderr.write(`Architecture error: ${message}\n`);
    return exitCode;
  }
}
