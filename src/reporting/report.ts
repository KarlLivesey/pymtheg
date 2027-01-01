// SPDX-License-Identifier: MIT
import type { ProjectIR } from "../semantic/core.js";
import {
  blockedSymbols,
  callable,
  diagnosticsBySymbol,
} from "../semantic/core.js";
import { feasibility, guaranteeCheck } from "../analysis/feasibility.js";
import type { Callable, Expr, Machine, Stmt } from "../language/ast.js";
import { blocks } from "../language/ast.js";
import {
  flowLoweringRefusal,
  unrunStatements,
  type ProtocolChecks,
} from "../behaviour/flow-program.js";
import {
  machinePreflight,
  type MachinePreflight,
} from "../behaviour/machine-preflight.js";
import { mayReportEstablished } from "../shared/judgements.js";
import { finding, type Finding } from "../shared/finding.js";
import { identity, hash } from "../shared/identity.js";
import { packageVersion } from "../shared/package-version.js";
import { sourceDigest } from "./source-digest.js";
import type { Limit, Taken } from "../shared/taken.js";
import { orNoted, type Open } from "../shared/open.js";
import { openCauses } from "./open-causes.js";
import { promisesOf } from "./promises.js";

export const analysisMethods = [
  "structural",
  "abstract_interpretation",
  "simulation",
  "finite_model_check",
  "heuristic",
] as const;

export interface AnalysisResult {
  propertyId: string;
  propertyHash: string;
  analysisKind: string;
  outcome:
    | "counterexample"
    | "no_counterexample"
    | "established"
    | "inconclusive"
    | "not_run";
  method: (typeof analysisMethods)[number];
  /**
   * Behaviour results only: true when every reachable state was searched (a
   * completed `verify`); false for every `simulate` result and every search
   * that stopped early. A sampled run is never a proof.
   */
  exhaustive?: boolean;
  completion:
    | "complete"
    | "incomplete"
    | "unsupported"
    | "timed_out"
    | "cancelled"
    | "failed";
  scope: {
    snapshotHash: string;
    configurationHash: string;
    settingsDigest?: string;
    modelHash?: string;
    bounds?: Record<string, string>;
    seed?: string;
  };
  assumptions: string[];
  /** What it takes for granted and did not check. Missing where that is not
   * recorded, which is not the same as nothing. `assumptions` keeps its
   * sentences to the letter: runs are compared by them. */
  takes?: Taken[];
  /** These are all that it can rest on: which of them it needs was too much to
   * ask. */
  takesAll?: true;
  /** What the check does not look at. */
  limits?: Limit[];
  outstandingObligations: string[];
  /** The same as data, for the words a person reads. It decides nothing. */
  open?: Open[];
  witnessOrDerivation: unknown;
  witnessValidation:
    | "source_replayed"
    | "backend_only"
    | "unvalidated"
    | "not_applicable";
  diagnostics: Finding[];
  toolVersions: Record<string, string>;
  measurements: Record<string, number>;
}
export interface Report {
  consumers?: {
    selectedFiles: string[];
    incompleteFiles?: string[];
    symbolIds: string[];
    diagnostics: Finding[];
    results: AnalysisResult[];
  };
  schemaVersion: typeof identity.schema;
  semanticVersion: string;
  snapshot: {
    id: string;
    sourceDigest?: string;
    files: { file: string; hash: string; text: string }[];
  };
  session: {
    state: "Completed" | "Cancelled" | "Failed";
    requested: string;
    /** The simulate/verify entry: only its results decide the exit status. */
    entry?: string;
    staleFiles: string[];
  };
  diagnostics: Finding[];
  results: AnalysisResult[];
  dependencies: ProjectIR["edges"];
  measurements: Record<string, number>;
  artifacts: string[];
}
export function result(
  ir: ProjectIR,
  propertyId: string,
  analysisKind: string,
  options: Partial<
    Omit<AnalysisResult, "propertyId" | "analysisKind" | "scope">
  > & { scope?: Partial<AnalysisResult["scope"]> } = {},
): AnalysisResult {
  const { scope, ...rest } = options;
  const r: AnalysisResult = {
    propertyId,
    propertyHash: hash(propertyId + ir.snapshot.id),
    analysisKind,
    outcome: "established",
    method: "structural",
    completion: "complete",
    scope: {
      snapshotHash: ir.snapshot.id,
      configurationHash: hash("local-v0"),
      ...scope,
    },
    assumptions: [],
    outstandingObligations: [],
    witnessOrDerivation: null,
    witnessValidation: "not_applicable",
    diagnostics: [],
    toolVersions: { pymtheg: packageVersion, node: process.versions.node },
    measurements: {},
    ...rest,
  };
  r.open = orNoted(r.open ?? [], r.outstandingObligations);
  if (r.outcome === "established" && !mayReportEstablished(r))
    r.outcome = "inconclusive";
  return r;
}
export function localReport(
  ir: ProjectIR,
  guaranteesPossible = guaranteeCheck(ir),
): Report {
  const blocked = blockedSymbols(ir),
    bySymbol = diagnosticsBySymbol(ir);
  const results: AnalysisResult[] = [];
  const promises = promisesOf(ir),
    causes = openCauses(ir);
  // Share the call graph and expand each reached protocol once per report.
  const protocols: ProtocolChecks = { expansions: new Map() };
  for (const d of ir.declarations)
    if (callable(d) || d.kind === "machine") {
      const ds = [...(bySymbol.get(d.id) ?? [])];
      if (d.kind === "machine" && !blocked.has(d.id))
        ds.push(...machineFindings(ir, d));
      if (d.kind === "flow" && !blocked.has(d.id))
        ds.push(...flowLoweringNotes(ir, d, protocols));
      results.push(
        result(ir, d.id + "/types-effects-outcomes", "types-effects-outcomes", {
          outcome: ds.some((x) => x.severity === "error")
            ? "counterexample"
            : blocked.has(d.id)
              ? "inconclusive"
              : "established",
          completion: blocked.has(d.id) ? "incomplete" : "complete",
          outstandingObligations: blocked.has(d.id)
            ? [`Resolve holes/errors in dependency closure of ${d.name}`]
            : [],
          open: blocked.has(d.id) ? causes(d.id) : [],
          takes: callable(d) ? promises(d) : [],
          diagnostics: ds,
        }),
      );
      if (callable(d))
        results.push(
          ...feasibility(ir, d, blocked.has(d.id), guaranteesPossible).map(
            (one) =>
              blocked.has(d.id)
                ? {
                    ...one,
                    open: orNoted(causes(d.id), one.outstandingObligations),
                  }
                : one,
          ),
        );
    }
  const diagnostics = [
    ...ir.diagnostics,
    ...results
      .flatMap((r) => r.diagnostics)
      .filter((d) => !ir.diagnostics.includes(d)),
  ];
  const digest = sourceDigest(ir.snapshot.sources);
  return {
    schemaVersion: identity.schema,
    semanticVersion: identity.semantics,
    snapshot: {
      id: ir.snapshot.id,
      ...(digest ? { sourceDigest: digest } : {}),
      files: ir.snapshot.sources.map((s) => ({
        file: s.file,
        hash: s.hash,
        text: s.text,
      })),
    },
    session: { state: "Completed", requested: "check", staleFiles: [] },
    diagnostics,
    results,
    dependencies: ir.edges,
    measurements: { ...ir.snapshot.measurements, ...ir.measurements },
    artifacts: [],
  };
}
export { exitStatus } from "./status.js";
export { location, renderText } from "./text.js";

export const emptyReport = (requested: string): Report => ({
  schemaVersion: identity.schema,
  semanticVersion: identity.semantics,
  snapshot: { id: "unavailable", files: [] },
  session: { state: "Failed", requested, staleFiles: [] },
  diagnostics: [],
  results: [],
  dependencies: [],
  measurements: {},
  artifacts: [],
});
/** Each reason verify would not check the flow yet, as a note (check
 * accepts it): the flow lowering's own refusal before it runs, and each
 * statement the stepper does not run. An internal fault adds nothing. */
function flowLoweringNotes(
  ir: ProjectIR,
  d: Callable,
  protocols: ProtocolChecks,
): Finding[] {
  const notes: Finding[] = [];
  let refusal: ReturnType<typeof flowLoweringRefusal>;
  try {
    refusal = flowLoweringRefusal(ir, d, protocols);
  } catch {
    refusal = null;
  }
  if (refusal)
    notes.push(
      finding(
        "B018",
        `verify cannot check ${d.name} yet: ${refusal.message}`,
        d.span,
        "info",
        [],
        [d.name],
        {
          kind: "not-tried",
          name: d.name,
          because: refusal.why ?? { reason: refusal.message },
        },
      ),
    );
  const visit = (body: readonly Stmt[]): void => {
    for (const s of body) {
      if (unrunStatements.has(s.kind))
        notes.push(
          finding(
            "B018",
            `verify cannot check ${d.name} yet: it does not run ${s.kind} statements`,
            s.span,
            "info",
            [d.span],
            [d.name],
            {
              kind: "stops-at",
              name: d.name,
              statement: s.kind,
            },
          ),
        );
      for (const b of blocks(s)) visit(b);
    }
  };
  visit(d.body ?? []);
  visit(d.cancel ?? []);
  return notes;
}
// Only compare plain names. A repeated calculation can itself fail, for
// example when a divisor is zero.
function invariantIdentity(expr: Expr): boolean {
  if (expr.kind !== "binary") return false;
  const { left, right, op } = expr;
  if (op === "==")
    return (
      left.kind === "name" && right.kind === "name" && left.name === right.name
    );
  if (op !== "||") return false;
  const negates = (a: Expr, b: Expr) =>
    a.kind === "unary" &&
    a.op === "!" &&
    a.expr.kind === "name" &&
    b.kind === "name" &&
    a.expr.name === b.name;
  return negates(left, right) || negates(right, left);
}

/** Report lowering refusals or hints on the original rules, before any
 * expansion into multiple instances. An internal fault adds nothing. */
function machineFindings(ir: ProjectIR, d: Machine): Finding[] {
  let preflight: MachinePreflight;
  try {
    preflight = machinePreflight(ir, d);
  } catch {
    return [];
  }
  if (preflight.kind === "checked")
    return d.invariants
      .filter((rule) => invariantIdentity(rule.expr))
      .map((rule) =>
        finding(
          "B020",
          `Invariant ${rule.name} is always true. Compare the result with an independent observation, such as the original request.`,
          rule.expr.span,
          "info",
          [],
          [d.name],
        ),
      );
  const seen = new Set<string>();
  return preflight.refusals.flatMap((r) => {
    const key = `${r.span.file}:${r.span.start}:${r.reason}`;
    if (seen.has(key)) return [];
    seen.add(key);
    const related = r.ruleSpan ? [d.span, r.ruleSpan] : [d.span];
    return [finding("B017", r.reason, r.span, "error", related, [d.name])];
  });
}
