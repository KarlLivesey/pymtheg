// SPDX-License-Identifier: MIT
import { declaredEvents } from "../behaviour/machine-compose.js";
import { nodeKey } from "../language/ast.js";
import type { ProjectIR } from "../semantic/core.js";
import { exitStatus } from "../reporting/report.js";
import type { Finding } from "../shared/finding.js";
import { json } from "../shared/identity.js";
import { invocationMessage } from "./errors.js";
import type { CliRun } from "./main-run.js";

const codes = {
  caught: 0,
  survived: 1,
  wrong_replay: 1,
  unresolved: 2,
  invalid: 3,
  cancelled: 130,
};

// Keep exact instance labels. Expanded bindings and guard branches also
// share the source span of their declaration, as in event coverage.
function replayIncludes(
  violation: Finding,
  expected: string,
  ir: ProjectIR | null | undefined,
  entry: string | undefined,
): boolean {
  if (violation.path.includes(expected)) return true;
  const machine = entry && ir?.symbols.get(entry);
  if (!ir || !machine || machine.kind !== "machine") return false;
  const event = declaredEvents(ir, machine).find((e) => e.name === expected);
  if (!event) return false;
  const key = nodeKey(event.span);
  return violation.related.some((span) => nodeKey(span) === key);
}

/** Judge the named invariant against the verifier's own source replay.
 * A design error or a different counterexample cannot satisfy a control. */
export function writeControl(
  run: CliRun,
  invariant?: string,
  expectedEvent?: string,
  ir?: ProjectIR | null,
): void {
  const { report } = run;
  const { entry, staleFiles } = report.session;
  function finish(
    status: keyof typeof codes,
    message: string,
    replay?: string[],
  ) {
    process.exitCode = codes[status];
    if (run.wantsJson)
      process.stdout.write(
        json({ status, entry, invariant, expectedEvent, message, replay }),
      );
    else {
      const output = status === "invalid" ? process.stderr : process.stdout;
      output.write(`Control ${status}: ${message}\n`);
      if (replay)
        output.write(
          `Source replay: ${replay.join(" → ") || "initial state"}\n`,
        );
    }
  }

  const code = exitStatus(report);
  if (code === 130) return finish("cancelled", "Checking was cancelled.");
  const behaviour = report.results.filter(
    (r) => r.analysisKind === "behaviour",
  );
  const target = behaviour.find(
    (r) => r.propertyId === `${entry}/invariant/${invariant}`,
  );
  // A lowered machine always has a domain result, even with no invariants.
  // A typo must not be hidden by a different rule that happened to fail.
  if (
    !target &&
    invariant &&
    behaviour.some((r) => r.propertyId === `${entry}/state-domains`)
  )
    return finish("invalid", `No invariant named ${invariant} on ${entry}.`);
  const violation = target?.diagnostics.find((d) => d.code === "B010");
  const error = report.diagnostics.find(
    (d) => d.severity === "error" && d !== violation,
  );
  if (error)
    return finish(
      "invalid",
      `${error.code} ${invocationMessage(error.message)}`,
    );
  if (code === 3) return finish("invalid", "Verification failed.");
  if (staleFiles.length)
    return finish("unresolved", "Source files changed. Run the control again.");
  const incomplete = behaviour.find((r) => r.completion !== "complete");
  if (incomplete)
    return finish(
      "unresolved",
      incomplete.outstandingObligations[0] ?? "Verification was incomplete.",
    );
  if (!target?.exhaustive)
    return finish(
      "unresolved",
      "The search did not cover all reachable states.",
    );
  if (
    target.outcome === "no_counterexample" ||
    target.outcome === "established"
  )
    return finish("survived", `${invariant} held in every reachable state.`);
  if (
    target.outcome !== "counterexample" ||
    target.witnessValidation !== "source_replayed" ||
    !violation
  )
    return finish("unresolved", `No confirmed source replay for ${invariant}.`);
  if (expectedEvent && !replayIncludes(violation, expectedEvent, ir, entry))
    return finish(
      "wrong_replay",
      `${invariant} failed, but its recorded replay did not include ${expectedEvent}.`,
      violation.path,
    );
  return finish("caught", `${invariant} failed as expected.`, violation.path);
}
