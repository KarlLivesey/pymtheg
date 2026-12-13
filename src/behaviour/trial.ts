// SPDX-License-Identifier: MIT
import type { Span } from "../shared/identity.js";
import type { ProjectIR } from "../semantic/core.js";
import {
  blockedStep,
  compileFlow,
  initialFlowStates,
  flowSuccessors,
} from "./flow.js";
import { json } from "../shared/identity.js";
import { inputForm } from "./map-values.js";
import { unusedScopeKeys } from "./flow-domain.js";
import type { ProgramCache } from "./flow-program.js";
import type { TrialResult, TrialScope } from "./trial-schema.js";
export * from "./trial-schema.js";
function trialResult(
  ir: ProjectIR,
  completion: TrialResult["completion"],
  steps: number,
  output: unknown,
  message: string,
  assumptions: Iterable<string> = [],
): TrialResult {
  return {
    schema: "pymtheg.trial/v1",
    snapshotId: ir.snapshot.id,
    completion,
    steps,
    output,
    message,
    assumptions: [
      "One example execution with the chosen inputs; cancellation is not injected.",
      "An example result does not establish a property for all inputs.",
      ...assumptions,
    ],
  };
}

export interface TrialRequest {
  ir: ProjectIR;
  entry: string;
  inputs: Record<string, unknown>;
  scope?: TrialScope | undefined;
}

/** Resolve names before copying the model to a worker. Values still go through compileFlow. */
export function prepareTrial(
  ir: ProjectIR,
  entry: string,
  inputs: Record<string, unknown>,
  scope?: TrialScope,
): TrialRequest | TrialResult {
  const declarations = ir.declarations.filter(
    (d) => (d.name === entry || d.id === entry) && d.kind === "flow",
  );
  const declaration = declarations[0];
  if (declarations.length > 1) {
    // A duplicate declaration in the same file cannot be selected even by ID.
    const unique = new Map<string, boolean>();
    for (const { id } of declarations) unique.set(id, !unique.has(id));
    const entryChoices = [...unique.keys()].filter((id) => unique.get(id));
    const message = entryChoices.length
      ? `Several flows are named “${entry}”; give the flow's symbol ID to choose one.`
      : "Duplicate flow declarations share the same symbol ID. Fix the duplicate declarations before trying inputs.";
    return {
      ...trialResult(ir, "unsupported", 0, null, message),
      entryChoices,
    };
  }
  if (!declaration || declaration.kind !== "flow")
    return trialResult(
      ir,
      "unsupported",
      0,
      null,
      ir.declarations.some(
        (d) => (d.name === entry || d.id === entry) && d.kind === "machine",
      )
        ? `“${entry}” is a machine. try_inputs runs one structured flow (a flow declaration) with its inputs; explore machines with explore_behaviour (simulate or verify).`
        : `No flow is named “${entry}”. try_inputs needs the name or symbol ID of one structured flow (a flow declaration) in the checked design.`,
    );
  const names = new Set(declaration.params.map((p) => p.name));
  if (
    Object.keys(inputs).some((name) => !names.has(name)) ||
    declaration.params.some((p) => !Object.hasOwn(inputs, p.name))
  )
    return trialResult(
      ir,
      "unsupported",
      0,
      null,
      "Supply exactly the declared input names; missing or unused inputs cannot be ignored.",
    );
  return { ir, entry: declaration.id, inputs, scope };
}

type Inspection = {
  programCache?: ProgramCache;
  maxSteps?: number;
  onViolation?: (error: {
    code: string;
    message: string;
    span: Span;
    condition?: Span;
  }) => void;
};

export function tryFlow(
  ir: ProjectIR,
  entry: string,
  inputs: Record<string, unknown>,
  inspection?: Inspection,
  scope?: TrialScope,
): TrialResult {
  const request = prepareTrial(ir, entry, inputs, scope);
  return "ir" in request ? executeTrial(request, inspection) : request;
}

export function executeTrial(
  { ir, entry, inputs, scope }: TrialRequest,
  inspection?: Inspection,
): TrialResult {
  let plan: ReturnType<typeof compileFlow> | undefined;
  const result = (
    completion: TrialResult["completion"],
    steps: number,
    output: unknown,
    message: string,
  ) => {
    const reply = trialResult(
      ir,
      completion,
      steps,
      output,
      message,
      plan?.assumptions,
    );
    if (
      plan &&
      scope?.results &&
      (completion === "complete" || completion === "violated")
    ) {
      const unused = unusedScopeKeys(plan, "results");
      if (unused.length) reply.unusedOutcomes = unused;
    }
    return reply;
  };
  try {
    plan = compileFlow(
      ir,
      entry,
      {
        inputs: Object.fromEntries(
          Object.entries(inputs).map(([name, value]) => [name, [value]]),
        ),
        ...(scope?.results ? { results: scope.results } : {}),
      },
      { allowHoles: true, programCache: inspection?.programCache },
    );
    const states = initialFlowStates(plan);
    if (states.length !== 1)
      return result(
        "unsupported",
        0,
        null,
        "Choose exactly one value for each input.",
      );
    let current = states[0]!;
    const maximum = Math.min(10000, Math.max(0, inspection?.maxSteps ?? 10000));
    for (let steps = 0; steps <= maximum; steps++) {
      if (current.status === "returned")
        return result(
          "complete",
          steps,
          JSON.parse(json(inputForm(current.result))) as unknown,
          "Returned value for these inputs.",
        );
      if (current.status === "violated") {
        if (current.error) inspection?.onViolation?.(current.error);
        return {
          ...result(
            "violated",
            steps,
            null,
            current.error?.message ??
              "This example violates a declared condition.",
          ),
          ...(current.error ? { violation: current.error } : {}),
        };
      }
      if (current.status !== "running")
        return result(
          "unsupported",
          steps,
          null,
          "This path did not return a value.",
        );
      const next = flowSuccessors(plan, current).filter(
        (edge) => edge.operation !== "cancel",
      );
      const blocked = next.length ? undefined : blockedStep(plan, current);
      if (blocked) {
        const violation = { code: "progress", ...blocked };
        inspection?.onViolation?.(violation);
        return {
          ...result("violated", steps, null, blocked.message),
          violation,
        };
      }
      if (next.length !== 1)
        return result(
          "unsupported",
          steps,
          null,
          "This step has multiple possible outcomes. Use a scenario and simulation to explore them.",
        );
      current = next[0]!.state;
    }
    return result(
      "limited",
      maximum,
      null,
      "Example execution reached the step budget; no result is claimed.",
    );
  } catch (error) {
    return result("unsupported", 0, null, String(error));
  }
}
