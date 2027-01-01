// SPDX-License-Identifier: MIT
import { openCauses } from "../reporting/open-causes.js";
import { noted } from "../shared/open.js";
import type { PropertyVerdict } from "../behaviour/explore.js";
import { searchSettingsDigest } from "./search-settings.js";
import { scopeIssueResult } from "../reporting/scope-issues.js";
import { readFile, stat } from "node:fs/promises";
import { finding, type AboutFor } from "../shared/finding.js";
import { hash, json, type Span } from "../shared/identity.js";
import {
  blocks,
  exprChildren,
  nodeKey,
  type Expr,
  type Machine,
  type Stmt,
} from "../language/ast.js";
import { parseIntegerJson } from "../shared/integer-json.js";
import { decodeUtf8 } from "../shared/text.js";
import { packageVersion } from "../shared/package-version.js";
import { callable, type ProjectIR } from "../semantic/core.js";
import { result, type AnalysisResult } from "../reporting/report.js";
import {
  displayTrace,
  entryDeclaration,
  fairEventNames,
  type GeneratedModel,
  replay,
  sourceMappingValid,
  type TraceState,
  unresolvedEntry,
} from "../behaviour/model.js";
import {
  runExplore,
  type ExploreRequest,
  type RunExploreOptions,
} from "../behaviour/explore-runner.js";
import { lowerInWorker } from "../behaviour/runner.js";
import { replayLiveness } from "../behaviour/explore-liveness.js";
import { composeMachine } from "../behaviour/machine-compose.js";
import { flowAsWritten, valuesAsWritten } from "../behaviour/state-display.js";
import { saysOfSteps } from "../reporting/trace-says.js";
import { lengthProof } from "../behaviour/machine-list-proof.js";

/** What an expression speaks of, by the names that stand in this state: of
 * the states, and of the fields of one that is a record. */
function namesIn(expr: Expr, state: TraceState["values"]) {
  const names = new Set<string>();
  const visit = (e: Expr) => {
    const name =
      e.kind === "name"
        ? e.name
        : e.kind === "field" && e.base.kind === "name"
          ? `${e.base.name}.${e.name}`
          : "";
    if (Object.hasOwn(state, name)) names.add(name);
    for (const child of exprChildren(e)) visit(child);
  };
  visit(expr);
  return [...names];
}

/** The same, as it is then. */
function namedValues(expr: Expr, state: TraceState["values"]) {
  return namesIn(expr, state).flatMap((name) => {
    const value = state[name] ?? null;
    if (value === null) return [];
    return {
      name,
      value: typeof value === "bigint" ? value.toString() : value,
    };
  });
}

/** Also one of many (`busy[0]`), and all of them where it is not said by a
 * number which one (`busy[i]`). */
function speaksOf(expr: Expr, state: TraceState["values"]): string[] {
  const all = Object.keys(state),
    names = new Set(namesIn(expr, state));
  const visit = (e: Expr) => {
    if (e.kind === "index" && e.base.kind === "name") {
      const { base, index } = e,
        which =
          index.kind === "literal" && typeof index.value === "bigint"
            ? `${index.value}]`
            : "";
      for (const one of all)
        if (one.startsWith(`${base.name}[${which}`)) names.add(one);
    }
    for (const child of exprChildren(e)) visit(child);
  };
  visit(expr);
  return [...names];
}

/** The locals of a flow that are channels, as they are declared: the engine
 * keeps a key for each, which looks like any text. */
function channelsOf(ir: ProjectIR, id: string): ReadonlySet<string> {
  const names = new Set<string>(),
    flow = ir.symbols.get(id);
  const visit = (body: Stmt[]) => {
    for (const s of body) {
      if (
        s.kind === "let" &&
        ir.info.get(nodeKey(s.expr.span))?.type.kind === "channel"
      )
        names.add(s.name);
      for (const inner of blocks(s)) visit(inner);
    }
  };
  if (flow && callable(flow) && flow.body) visit(flow.body);
  return names;
}

/** What a trace needs besides the engines' states to be read as the design is
 * written: `written`, its values, where the engines keep them otherwise;
 * `speaksOf`, the states its rule speaks of; or that its steps are statements,
 * and of each what it `says`, its `kind`, which way it `went` and what a call
 * `gives`, null where nothing. */
function asRead(
  ir: ProjectIR,
  model: GeneratedModel,
  declared: Machine | undefined,
  trace: TraceState[],
  rule: Expr[],
) {
  if (model.flow) {
    const { initial, edges } = model.flow.graph,
      sources = new Map(model.events.map((e) => [e.index, e.source])),
      // The events of its machine: how it can start, then its edges.
      places = new Map(model.machine.events.map((e, i) => [e.name, i]));
    const taken = trace.map(({ event }) => {
      const place = places.get(sources.get(event) ?? "");
      return place === undefined ? undefined : edges[place - initial.length];
    });
    const { written, label } = flowAsWritten(
      (flow) => channelsOf(ir, flow),
      trace.map(
        ({ values }) => model.flow!.graph.states[Number(values.state) - 1],
      ),
    );
    const says = saysOfSteps(ir);
    return {
      steps: "statements",
      written,
      says: taken.map((edge) => (edge ? says(edge) : null)),
      went: taken.map((edge) => edge?.went ?? null),
      kind: taken.map((edge) => edge?.kind ?? null),
      gives: taken.map((edge) => (edge?.gives ? label(edge.gives) : null)),
    };
  }
  if (!declared) return {};
  const written = trace.map((t) => valuesAsWritten(declared, t.values));
  const isOtherwise = declared.states.some(
    (s) => s.length || s.type.name === "Duration",
  );
  return {
    speaksOf: [...new Set(rule.flatMap((e) => speaksOf(e, written[0]!)))],
    ...(isOtherwise ? { written } : {}),
  };
}

// Verdicts refer to rules by name. Keep the first match in declaration order.
function rulesByName<T extends { name: string }>(rules: readonly T[]) {
  const index = new Map<string, T>();
  for (const rule of rules)
    if (!index.has(rule.name)) index.set(rule.name, rule);
  return index;
}

/**
 * For a flow's flowCanComplete violation, why the flow is blocked at the
 * trace's final state (flowGraph's `blocked`), as a finding suffix.
 */
function blockedReason(
  model: GeneratedModel,
  verdict: { property: string; trace?: TraceState[] },
): string | undefined {
  if (verdict.property !== "flowCanComplete" || !verdict.trace?.length)
    return undefined;
  const last = Number(verdict.trace.at(-1)!.values.state) - 1;
  const blocked = model.flow?.graph.blocked?.find((b) => b.state === last);
  return blocked ? `: ${blocked.message}` : undefined;
}
export interface BackendOptions {
  entry: string;
  method?: "exhaustive" | "sample";
  stateBudget?: number;
  cover?: string;
  deadlockFree?: boolean;
  seed: string;
  maxSteps: number;
  maxSamples: number;
  /** A time budget the user chose; none by default. */
  timeoutMs?: number;
  scopeFile: string | null;
  scope?: unknown;
}
export async function readScopeFile(file: string): Promise<unknown> {
  return parseIntegerJson(decodeUtf8(await readFile(file), file));
}
/**
 * The entry a report session records: the selected flow or machine's
 * declaration ID, so that only its results decide the exit status; the name
 * as given when no single entry matches.
 */
export function sessionEntry(ir: ProjectIR, entry: string): string {
  return entryDeclaration(ir, entry)?.id ?? entry;
}
/** Runs `verify` (exhaustive) or `simulate` (sample) on the built-in engines. */
export async function runBackend(
  ir: ProjectIR,
  options: BackendOptions,
  signal: AbortSignal,
  exploreOptions: RunExploreOptions = {},
): Promise<AnalysisResult[]> {
  const d = entryDeclaration(ir, options.entry),
    id = d?.id ?? options.entry,
    span = d?.span ?? { file: ir.snapshot.sources[0]!.file, start: 0, end: 0 };
  const declaredAs = (name: string) =>
    ir.declarations.filter((x) => x.name === name).map((x) => x.span);
  const failed = <C extends string>(
    category: C,
    message: string,
    completion: AnalysisResult["completion"] = "failed",
    about?: AboutFor<C>,
    related: Span[] = [],
    open = noted([message]),
  ): AnalysisResult[] => [
    result(ir, id + "/backend", "behaviour", {
      outcome: "inconclusive",
      takes: [],
      completion,
      method: options.method === "sample" ? "simulation" : "finite_model_check",
      exhaustive: false,
      outstandingObligations: [message],
      open,
      diagnostics: [
        finding(
          category,
          message,
          span,
          completion === "failed" ? "error" : "warning",
          related,
          [],
          about,
        ),
      ],
      witnessValidation: "unvalidated",
      scope: { configurationHash: hash(json(options)) },
    }),
  ];
  if (signal.aborted) return failed("B130", "User cancelled", "cancelled");
  let scopeData: unknown = options.scope;
  try {
    if (options.scopeFile) {
      if ((await stat(options.scopeFile)).size > 16 * 1024 * 1024)
        throw Error("Scope file exceeds 16 MiB limit");
      scopeData = await readScopeFile(options.scopeFile);
    }
  } catch (e) {
    return failed("B101", String(e));
  }
  // Keep scope-file errors first, but don't copy the project to a worker
  // when the entry lookup above already ruled out lowering.
  const plan = d
    ? await lowerInWorker(
        ir,
        options.entry,
        scopeData,
        signal,
        exploreOptions.spares,
      )
    : unresolvedEntry(ir, options.entry);
  if (signal.aborted) return failed("B130", "User cancelled", "cancelled");
  if (plan.kind !== "supported")
    return failed(
      "B001",
      plan.reasons.join("; "),
      plan.kind === "unsupported" ? "unsupported" : "incomplete",
      plan.why && d
        ? { kind: "not-tried", name: d.name, because: plan.why }
        : undefined,
      plan.why && "operation" in plan.why ? declaredAs(plan.why.operation) : [],
      d && plan.why && "isUnsettled" in plan.why
        ? openCauses(ir)(d.id)
        : undefined,
    );
  const model = plan.model;
  if (!sourceMappingValid(model, ir))
    return failed("B106", "Snapshot/model/source-map identity mismatch");
  const method = options.method ?? "exhaustive";
  if (options.deadlockFree && (model.flow || method !== "exhaustive"))
    return failed("B001", "Deadlock checking requires machine verification.");
  const request: ExploreRequest =
    method === "sample"
      ? {
          model,
          ir,
          method,
          options: {
            seed: options.seed,
            maxSteps: options.maxSteps,
            maxSamples: options.maxSamples,
          },
        }
      : {
          model,
          ir,
          method,
          options: {
            stateBudget: options.stateBudget ?? 1_000_000,
            ...(options.cover ? { cover: options.cover } : {}),
            ...(options.deadlockFree ? { deadlockFree: true } : {}),
          },
        };
  const limits = {
    ...exploreOptions,
    signal,
    ...(options.timeoutMs === undefined
      ? {}
      : { timeoutMs: options.timeoutMs }),
  };
  const { result: search, elapsedMs } = await runExplore(request, limits);
  const settingsDigest = searchSettingsDigest(
    ir,
    id,
    request,
    limits.timeoutMs,
  );
  const scopeIssue = scopeIssueResult(ir, model);
  const reason =
    search.completion === "state_budget"
      ? `State budget stateBudget=${options.stateBudget ?? 1_000_000} exhausted.${model.machine.clock ? " Each timer multiplies the states by its bound in clock steps; a coarser clock step or shorter timer bounds make the model smaller." : ""} This property remains unresolved.`
      : search.completion === "timed_out"
        ? `Time budget timeoutMs=${options.timeoutMs} exhausted. This property remains unresolved.`
        : search.completion === "cancelled"
          ? "Checking was cancelled. This property remains unresolved."
          : search.completion === "engine_error"
            ? `Built-in worker/engine error: ${search.error}. This property remains unresolved.`
            : "Search reached a source domain boundary. This property remains unresolved.";
  const scope = {
    snapshotHash: ir.snapshot.id,
    modelHash: model.hash,
    ...(settingsDigest ? { settingsDigest } : {}),
    configurationHash: hash(json({ options, scope: scopeData })),
    bounds: {
      ...model.bounds,
      ...(method === "sample"
        ? {
            maxSteps: String(options.maxSteps),
            maxSamples: String(options.maxSamples),
          }
        : { stateBudget: String(options.stateBudget ?? 1_000_000) }),
    },
    ...(method === "sample" ? { seed: options.seed } : {}),
  };
  const toolVersions = {
    pymtheg: packageVersion,
    engine: "builtin",
    node: process.versions.node,
  };
  const measurements = {
    backendMs: elapsedMs,
    ...(model.flow
      ? { feasibleInputTuples: model.flow.graph.initial.length }
      : {}),
    ...(search.measurements
      ? {
          ...search.measurements,
          distinctStates: search.measurements.statesVisited,
        }
      : {}),
  };
  const engine =
    method === "sample"
      ? "Built-in seeded sampler"
      : "Built-in exhaustive breadth-first search";
  const unresolvedCompletion = (): AnalysisResult["completion"] =>
    search.completion === "cancelled"
      ? "cancelled"
      : search.completion === "timed_out"
        ? "timed_out"
        : search.completion === "engine_error"
          ? "failed"
          : "incomplete";
  const unresolvedCode =
    search.completion === "cancelled"
      ? "B130"
      : search.completion === "timed_out"
        ? "B124"
        : search.completion === "engine_error"
          ? "B104"
          : "B108";
  // Rules that fail together share a trace. Replay it once per run and
  // keep only the evidence used below, not the list of all failing rules.
  const evidence = new Map<
    TraceState[],
    Pick<ReturnType<typeof replay>, "events" | "domainViolations">
  >();
  function replayEvidence(trace: TraceState[]) {
    const known = evidence.get(trace);
    if (known) return known;
    const { events, domainViolations } = replay(model, trace, ir);
    const recorded = { events, domainViolations };
    evidence.set(trace, recorded);
    return recorded;
  }
  const invariants = rulesByName(model.machine.invariants);
  /** The machine as it is written; the states of a flow have no names. */
  const declared =
    d?.kind === "machine" && !model.flow ? composeMachine(ir, d) : undefined;
  const writtenRules = rulesByName(declared?.invariants ?? []);
  const writtenEventual = rulesByName(declared?.liveness ?? []);
  const checks = [...search.properties, search.domain];
  const deadlock: PropertyVerdict = {
    property: "deadlock-free",
    ...(search.deadlock
      ? { verdict: "violated", trace: search.deadlock.trace }
      : {
          verdict: search.completion === "complete" ? "passed" : "incomplete",
        }),
  };
  if (options.deadlockFree) checks.push(deadlock);
  const records = checks.map((verdict) => {
    const domain = verdict === search.domain;
    const isDeadlockCheck = verdict === deadlock;
    // Record search-wide evidence once, alongside the state-domain check.
    const eventCoverage = domain ? search.eventCoverage : undefined;
    const invariant =
      domain || isDeadlockCheck ? undefined : invariants.get(verdict.property);
    const written = invariant && writtenRules.get(invariant.name);
    const violation = verdict.verdict === "violated";
    // Shown before the search to hold in every reachable state: established
    // whatever the search reached (a counterexample still wins).
    const proof = invariant && lengthProof(invariant);
    const proved = !!proof && !violation && !scopeIssue;
    const unresolved =
      !proved &&
      (verdict.verdict === "incomplete" || (!!scopeIssue && !violation));
    const validation =
      isDeadlockCheck && search.deadlock
        ? { events: search.deadlock.events, domainViolations: [] }
        : verdict.trace
          ? replayEvidence(verdict.trace)
          : null;
    const completion: AnalysisResult["completion"] = !unresolved
      ? "complete"
      : unresolvedCompletion();
    const message =
      verdict.verdict === "incomplete"
        ? reason
        : "Resolve the unused scope entries before treating this property as checked";
    return result(
      ir,
      id + (domain || isDeadlockCheck ? "/" : "/invariant/") + verdict.property,
      "behaviour",
      {
        propertyHash: isDeadlockCheck
          ? hash(model.hash + "/deadlock-free")
          : hash(json(domain ? model.machine.states : invariant)),
        outcome: violation
          ? "counterexample"
          : proved
            ? "established"
            : unresolved
              ? "inconclusive"
              : "no_counterexample",
        completion,
        method: proved
          ? "abstract_interpretation"
          : method === "sample"
            ? "simulation"
            : "finite_model_check",
        exhaustive: method === "exhaustive" && search.completion === "complete",
        scope,
        assumptions: model.assumptions,
        takes: model.takes,
        limits: [...model.limits, { kind: "safety-only" }],
        outstandingObligations: unresolved ? [message] : [],
        witnessValidation: violation ? "source_replayed" : "not_applicable",
        witnessOrDerivation: {
          ...(proved ? { proof } : {}),
          ...(eventCoverage ? { eventCoverage } : {}),
          ...(domain && search.sampledEvents
            ? { sampledEvents: search.sampledEvents }
            : {}),
          engine,
          verdict: verdict.verdict,
          searchCompletion: search.completion,
          distinctStates: search.measurements?.statesVisited ?? null,
          ...(search.sampling ? { sampling: search.sampling } : {}),
          ...(violation
            ? {
                events: validation!.events,
                states: displayTrace(model, verdict.trace!),
                ...asRead(
                  ir,
                  model,
                  declared,
                  verdict.trace!,
                  written ? [written.expr] : [],
                ),
                sourceReplay: true,
                ...(isDeadlockCheck ? { stops: true } : {}),
                ...(domain
                  ? { domainViolations: validation!.domainViolations }
                  : {}),
              }
            : {}),
        },
        diagnostics: violation
          ? domain
            ? validation!.domainViolations.map((d) =>
                finding(
                  "B011",
                  `Event ${d.event} assigns ${d.value} to ${d.state}, outside its declared range ${d.minimum}..${d.maximum}. Guard the event or revise the declared range.`,
                  d.span,
                  "error",
                  [d.declarationSpan],
                  validation!.events.map((e) => e.operation),
                ),
              )
            : [
                finding(
                  isDeadlockCheck ? "B021" : "B010",
                  isDeadlockCheck
                    ? validation!.events.length
                      ? "Deadlock reached. No event is enabled in the final state."
                      : "Deadlock in the initial state. No event is enabled."
                    : `Invariant ${verdict.property} violated${blockedReason(model, verdict) ?? ""}${validation!.domainViolations.length ? " in a state outside its declared range. Fix the event's range violation first; do not weaken the invariant to hide it." : ""}`,
                  isDeadlockCheck ? model.machine.span : invariant!.span,
                  "error",
                  validation!.events.map((e) => e.span),
                  validation!.events.map((e) => e.operation),
                  // What left its range is to be mended first.
                  written && declared && !validation!.domainViolations.length
                    ? {
                        kind: "broken-rule",
                        rule: verdict.property,
                        isShortest: method === "exhaustive",
                        then: namedValues(
                          written.expr,
                          valuesAsWritten(
                            declared,
                            verdict.trace!.at(-1)!.values,
                          ),
                        ),
                      }
                    : undefined,
                ),
              ]
          : unresolved
            ? [
                finding(
                  unresolvedCode,
                  message,
                  invariant?.span ?? model.machine.span,
                  search.completion === "engine_error" ? "error" : "warning",
                ),
              ]
            : (eventCoverage ?? [])
                .filter((event) => event.enabledStates === 0)
                .map((event) =>
                  finding(
                    "B019",
                    `${event.shortestPath === null ? "Required event" : "Event"} ${event.name} was never enabled in any reachable state of this finite model.`,
                    event.span,
                    event.shortestPath === null ? "error" : "info",
                  ),
                ),
        toolVersions,
        measurements,
      },
    );
  });
  const fairEvents = search.liveness?.length
    ? fairEventNames(model.machine)
    : [];
  const eventualRules = rulesByName(model.machine.liveness ?? []);
  const liveness = (search.liveness ?? []).map((verdict) => {
    const rule = eventualRules.get(verdict.property)!;
    const written = writtenEventual.get(rule.name);
    const violation = verdict.verdict === "violated";
    const vacuous = verdict.verdict === "vacuous";
    const unresolved =
      verdict.verdict === "incomplete" || (!!scopeIssue && !violation);
    const validation = violation
      ? replayLiveness(model, rule.name, verdict.trace!, verdict.loopsTo)
      : null;
    const message = vacuous
      ? `The trigger of ${rule.name} never holds in a reachable state, so the rule was never exercised. Check the trigger, or the events that should reach it.`
      : verdict.verdict !== "incomplete"
        ? "Resolve the unused scope entries before treating this property as checked"
        : method === "sample"
          ? "Sampling cannot show that something eventually happens; run verify for an exhaustive check. This property remains unresolved."
          : reason;
    return result(ir, id + "/eventually/" + rule.name, "behaviour", {
      propertyHash: hash(json(rule)),
      outcome: violation
        ? "counterexample"
        : unresolved || vacuous
          ? "inconclusive"
          : "no_counterexample",
      completion: vacuous
        ? "incomplete"
        : !unresolved
          ? "complete"
          : method === "sample" && search.completion === "complete"
            ? "incomplete"
            : unresolvedCompletion(),
      method: method === "sample" ? "simulation" : "finite_model_check",
      exhaustive: method === "exhaustive" && search.completion === "complete",
      scope,
      assumptions: model.assumptions,
      takes: [...model.takes, ...model.takesToHappen],
      limits: model.limits,
      outstandingObligations: unresolved || vacuous ? [message] : [],
      witnessValidation: violation ? "source_replayed" : "not_applicable",
      witnessOrDerivation: {
        engine,
        fairEvents,
        verdict: verdict.verdict,
        searchCompletion: search.completion,
        distinctStates: search.measurements?.statesVisited ?? null,
        ...(violation
          ? {
              events: validation!.events,
              states: displayTrace(model, verdict.trace!),
              ...asRead(
                ir,
                model,
                declared,
                verdict.trace!,
                written
                  ? [...(written.after ? [written.after] : []), written.expr]
                  : [],
              ),
              ...(verdict.loopsTo === undefined
                ? { stops: true }
                : { loopsTo: verdict.loopsTo }),
              sourceReplay: validation!.valid,
            }
          : {}),
      },
      diagnostics: violation
        ? [
            finding(
              "B015",
              verdict.loopsTo === undefined
                ? `Eventually rule ${rule.name} fails: the run stops in a state where it does not hold`
                : `Eventually rule ${rule.name} fails: after its trigger the run repeats its last ${verdict.trace!.length - 1 - verdict.loopsTo} step(s) for ever without it holding, and that loop starves no fair event`,
              rule.span,
              "error",
              validation!.events.map((e) => e.span),
              validation!.events.map((e) => e.operation),
              {
                kind: "never-comes",
                rule: rule.name,
                ...(verdict.loopsTo === undefined
                  ? {}
                  : {
                      repeats: verdict.trace!.length - 1 - verdict.loopsTo,
                    }),
              },
            ),
          ]
        : vacuous
          ? [
              finding("B016", message, rule.span, "warning", [], [], {
                kind: "never-asked",
                rule: rule.name,
              }),
            ]
          : unresolved
            ? [
                finding(
                  method === "sample" && search.completion === "complete"
                    ? "B108"
                    : unresolvedCode,
                  message,
                  rule.span,
                  search.completion === "engine_error" ? "error" : "warning",
                ),
              ]
            : [],
      toolVersions,
      measurements,
    });
  });
  return [...records, ...liveness, ...(scopeIssue ? [scopeIssue] : [])];
}
