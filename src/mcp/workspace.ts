// SPDX-License-Identifier: MIT
import { agentNameOf } from "./saved-by.js";
import { noNews, type News } from "../architecture/questions-news.js";
import { otherPlansLine } from "../architecture/other-plans.js";
import { insideFolder } from "../project/repository-programs.js";
import { designFilesReport } from "../architecture/design-report.js";
import { vouchForReads } from "../architecture/design-vouch.js";
import {
  armDesignWatch,
  designCaughtUp,
  designSeen,
  designWatch,
  designWord,
  startDesignWatch,
  stopDesignWatch,
  type DesignWatch,
} from "../studio/design-watch.js";
import {
  startGraphSync as startSync,
  stopGraphSync,
  type GraphSync,
} from "./graph-sync.js";
import { LinkJobs } from "./links-jobs.js";
import { GraphJobs } from "./graph-jobs.js";
import {
  checkoutTrust,
  findWorkspace,
  initializeWorkspace,
  readWorkspace,
} from "../project/workspace.js";
import {
  sourceOnlyMeaning,
  trustAnswerHow,
  trustNextStep,
  trustQuestion,
} from "../project/trust.js";
import type {
  ProjectConfig,
  ProjectTrust,
  TrustAnswer,
} from "../shared/config.js";
import { loadConfig } from "../project/config.js";
import { entryDeclaration, requireMachineEntry } from "../behaviour/model.js";
import { deadlockCheck, requiredEvent } from "./run-evidence.js";
import { ProjectInventories, type InventoryQuery } from "./inventories.js";
import { agentLimits } from "./limits.js";
import { EmissionStore } from "./emissions.js";
import type { RetainedTrial } from "./trial-results.js";
import { coverage, scenarioSummary, savedScenario } from "./run-coverage.js";
import { runCounts } from "./run-counts.js";
import { agentSource } from "./identities.js";
import {
  closeOutputRegistry,
  emptyOutputRegistry,
  outputRegistryTargets,
  type OutputRegistry,
} from "../contracts/registry.js";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative } from "node:path";
import { randomUUID } from "node:crypto";
import { StudioService } from "../studio/service.js";
import { projectRoot } from "../architecture/code-links-store.js";
import {
  closeSparePool,
  createSparePool,
  type SparePool,
} from "../shared/spare-workers.js";
import { analyseInWorker } from "../cli/coordinator.js";
import { runBackend, sessionEntry } from "../backends/adapter.js";
import { staleSourcesAsync } from "../language/project.js";
import type { Report } from "../reporting/report.js";
import type { ProjectIR } from "../semantic/core.js";
import * as emissionStore from "./emissions.js";
import * as projectInventories from "./inventories.js";
import * as studio from "../studio/service.js";
import * as queries from "../studio/service-architecture-queries.js";
import { forgetKeptAnswers } from "../architecture/plan-status-memo.js";
import * as linkJobs from "./links-jobs.js";
import * as graphJobs from "./graph-jobs.js";
import {
  closeHistory,
  historyLimit,
  loadRun,
  recentRuns,
  runHistory,
  saveRun,
  type RunHistory,
} from "../storage/run-history.js";
interface MachineChecks {
  cover?: string;
  deadlockFree?: boolean;
}

export interface AgentRun extends MachineChecks {
  id: string;
  file: string;
  kind: string;
  report: Report;
  ir: ProjectIR | null;
  overlays: string[];
  scenario?: ReturnType<typeof savedScenario>;
  inputBuffers?: Record<string, string>;
  /** What the run analysed, so an evicted typed model can be derived again. */
  analysed?: { kind: string; checkScope?: AgentRequest["checkScope"] };
  planImpact?: Awaited<ReturnType<typeof queries.candidatePlanImpact>> | null;
  planImpactError?: string;
  /** The planning records linked to what the run verified: the
   * declarations its completed results are about. */
  records?: string[];
}
export interface AgentRequest extends MachineChecks {
  file: string;
  checkScope?: "project" | "entry" | "related";
  buffers?: Record<string, string>;
  kind?: "check" | "simulate" | "verify";
  entry?: string;
  seed?: string;
  maxSteps?: number;
  maxSamples?: number;
  timeoutMs?: number | undefined;
  scope?: Record<string, unknown>;
}
export interface AgentWorkspace {
  readonly links: LinkJobs;
  readonly graph: GraphJobs;
  /** Auto-sync and the worker its syncs run in (startGraphSync). */
  sync: GraphSync | undefined;
  /** The newest runs of this connection, with their typed models. */
  readonly runs: Map<string, AgentRun>;
  /** Every run, kept in the project (run-history.ts). */
  readonly history: RunHistory;
  readonly emissions: EmissionStore;
  readonly trialResults: Map<string, RetainedTrial>;
  readonly inventories: ProjectInventories;
  readonly access: StudioService;
  shutdown: AbortController;
  active: Promise<unknown> | null;
  activeSignal: AbortSignal | null;
  busy: boolean;
  readonly root: string;
  analyse: typeof analyseInWorker;
  /** What this connection was told of the questions. */
  readonly news: News;
  /** Pre-started analysis, lowering and exploration workers. */
  readonly spares: SparePool;
  readonly outputs: OutputRegistry;
  /** Settles when the last planning write started on this connection has finished. */
  planningWrites: Promise<void>;
  /** The design folder's watch (studio/design-watch.ts), whose word lets
   * this process's reads skip their check of the folder while it holds
   * (design-vouch.ts), and the withdrawal of that word; none until
   * `watchDesignFolder` has set it. */
  design: { watch: DesignWatch; withdraw: () => void } | undefined;
  /** The project above `root` and its service, for a server started in a
   * subdirectory of a project initialised after it (`projectAccess`). */
  above: { root: string; access: StudioService } | undefined;
}
export function createAgentWorkspace(
  root: string,
  analyse: typeof analyseInWorker = analyseInWorker,
  outputs: OutputRegistry = emptyOutputRegistry(),
): AgentWorkspace {
  const access = studio.createStudioService(root);
  access.initializeOnFirstWrite = true;
  return {
    links: linkJobs.createLinkJobs(root),
    graph: graphJobs.createGraphJobs(root),
    sync: undefined,
    runs: new Map<string, AgentRun>(),
    history: runHistory(root),
    emissions: emissionStore.createEmissionStore(),
    trialResults: new Map(),
    inventories: projectInventories.createProjectInventories(),
    access,
    planningWrites: Promise.resolve(),
    design: undefined,
    above: undefined,
    shutdown: new AbortController(),
    active: null,
    activeSignal: null,
    busy: false,
    news: noNews(),
    root,
    analyse,
    spares: createSparePool(),
    outputs,
  };
}
/** An answer with who gives it: the program that is connected. */
const answer = (
  workspace: AgentWorkspace,
  trust: ProjectTrust,
): TrustAnswer => ({
  trust,
  by: { kind: "agent", name: agentNameOf(workspace) },
});
/**
 * D22: before the first planning write initialises the project, its owner
 * must say whether the repository is trusted. Without that answer nothing
 * is guessed: the trust question goes back to the calling model, which
 * answers from its user or its standing instructions and calls again with
 * `trust`. An initialised project needs no answer.
 */
export async function initialiseForWrite(
  workspace: AgentWorkspace,
  trust: ProjectTrust | undefined,
): Promise<void> {
  if (await readWorkspace(workspace.root)) {
    // An initialised checkout with no answer here (a clone) records it.
    if (trust)
      await initializeWorkspace(
        workspace.root,
        undefined,
        answer(workspace, trust),
      );
    return;
  }
  if (!trust)
    throw Object.assign(
      Error(
        `${trustQuestion}\nThis project is not initialised yet. ${trustNextStep}`,
      ),
      { code: "trust_required" },
    );
  await initializeWorkspace(
    workspace.root,
    undefined,
    answer(workspace, trust),
  );
}

/**
 * D22: records this machine's trust answer, on any call that takes it: a
 * project that was never initialised is initialised with it (as pymtheg
 * init would); an initialised checkout with none records it; the same
 * answer again is a no-op, a different one is refused.
 */
export async function answerTrust(
  workspace: AgentWorkspace,
  trust: ProjectTrust,
): Promise<void> {
  await initializeWorkspace(
    workspace.root,
    undefined,
    answer(workspace, trust),
  );
}

/**
 * D22 for writes the Studio service initialises itself (observe and link
 * implementation): the trust question is checked first, but the project
 * is initialised only when the write proceeds (after it has validated
 * its input), with the given answer.
 */
/**
 * Takes the next place in this connection's planning-write order: `ready`
 * settles when every earlier planning write has finished, and later writes
 * wait until `release` is called (with the promise of a write still running
 * in the background, they wait for that too). Writes reach the planning store
 * in the order the calls arrived, whether or not their callers wait.
 */
export function reservePlanningWrite(workspace: AgentWorkspace) {
  const ready = workspace.planningWrites;
  let finish!: (done: Promise<unknown>) => void;
  workspace.planningWrites = new Promise<void>((resolve) => {
    finish = (done) =>
      void done.then(
        () => resolve(),
        () => resolve(),
      );
  });
  return {
    ready,
    release: (done: Promise<unknown> = Promise.resolve()) => {
      finish(done);
      // A design folder the write made (the project's first design write)
      // is watched from then on, whatever the write's outcome; a no-op
      // while it is watched.
      const watch = () => {
        if (workspace.design) void startDesignWatch(workspace.design.watch);
      };
      void done.then(watch, watch);
    },
  };
}

/** Runs one planning write in this connection's write order. */
export async function orderedPlanningWrite<T>(
  workspace: AgentWorkspace,
  write: () => Promise<T>,
): Promise<T> {
  const slot = reservePlanningWrite(workspace);
  try {
    await slot.ready;
    return await write();
  } finally {
    slot.release();
  }
}

export async function writeWithTrust<T>(
  workspace: AgentWorkspace,
  trust: ProjectTrust | undefined,
  write: () => Promise<T>,
): Promise<T> {
  if (await readWorkspace(workspace.root)) {
    if (trust)
      await initializeWorkspace(
        workspace.root,
        undefined,
        answer(workspace, trust),
      );
    return await write();
  }
  if (!trust) await initialiseForWrite(workspace, undefined); // throws the question
  workspace.access.firstWriteTrust = trust && answer(workspace, trust);
  try {
    return await write();
  } finally {
    workspace.access.firstWriteTrust = undefined;
  }
}

/**
 * D22 for writes that initialise the project themselves once they proceed
 * (requirement_links): an initialised checkout records a given answer
 * now; a never-initialised one without an answer gets the question; with
 * one, what comes back is for the write to record.
 */
export async function trustForFirstWrite(
  workspace: AgentWorkspace,
  trust: ProjectTrust | undefined,
): Promise<TrustAnswer | undefined> {
  if (await readWorkspace(workspace.root)) {
    if (trust)
      await initializeWorkspace(
        workspace.root,
        undefined,
        answer(workspace, trust),
      );
    return undefined;
  }
  if (!trust) {
    await initialiseForWrite(workspace, undefined); // throws the question
    return undefined;
  }
  return answer(workspace, trust);
}

/** Whether the project has been initialised (has its project.json). */
export async function initialised(workspace: AgentWorkspace): Promise<boolean> {
  return (await readWorkspace(workspace.root)) !== null;
}

export async function openAgentWorkspace(
  path: string,
  outputs: OutputRegistry = emptyOutputRegistry(),
) {
  const input = await realpath(path);
  const root = (await findWorkspace(input))?.root ?? input;
  if (!(await stat(root)).isDirectory())
    throw Error("MCP requires a project directory");
  return createAgentWorkspace(root, analyseInWorker, outputs);
}

const retainedRuns = 10;

export async function project(
  workspace: AgentWorkspace,
  options: InventoryQuery & { inventoryId?: string | undefined } = {},
) {
  if ((options.offset ?? 0) > 0 && !options.inventoryId)
    throw Error(
      "Continue a page with the inventoryId returned by project_info",
    );
  const runs = runList(
    workspace,
    options.inventoryId ? retainedRuns : historyLimit,
  );
  const inventoryId =
    options.inventoryId ??
    projectInventories.capture(
      workspace.inventories,
      await studio.project(workspace.access),
      runs.runIds.toReversed(),
    );
  const page = projectInventories.read(
    workspace.inventories,
    inventoryId,
    options,
  );
  // An agent types the command where the server was started, or in the project
  // when that was somewhere else.
  const here = process.cwd(),
    others = options.offset
      ? ""
      : otherPlansLine(
          workspace.root,
          insideFolder(here, workspace.root) ? here : workspace.root,
        );
  return {
    ...page,
    initialised: page.workspace !== null,
    // D22: the trust that applies on this machine, and how to answer it.
    ...(page.workspace
      ? await (async () => {
          const trust = await checkoutTrust(workspace.root);
          return trust === "unanswered"
            ? { trust, trustAnswer: trustAnswerHow }
            : { trust };
        })()
      : {}),
    // The store and the shared design files on different revisions.
    ...(page.workspace ? await designFilesReport(workspace.root) : {}),
    ...(others ? { otherPlans: others } : {}),
    ...(page.workspace === null
      ? {
          initialisation: `This project is not initialised: it has no .pymtheg/project.json. Trusted lets the languages' official tools run on it, as building it would; source only: ${sourceOnlyMeaning} ${trustNextStep}`,
        }
      : {}),
    ...runs,
    runIds: "runIds" in page ? page.runIds : runs.runIds.slice(-retainedRuns),
    limits: {
      retainedRuns,
      keptRuns: historyLimit,
      retainedTypedModels: 3,
      maximumResponseBytes: agentLimits.responseBytes,
      retainedEmissions: agentLimits.retainedEmissions,
      maximumEmissionBytes: agentLimits.emissionBytes,
      retainedTrialResults: agentLimits.retainedTrialResults,
      maximumTrialResultBytes: agentLimits.trialResultBytes,
      retainedInventories: agentLimits.retainedInventories,
    },
    capabilities: {
      sourceWrites: false,
      scaffolds: outputRegistryTargets(workspace.outputs).map((t) => t.id),
      transport: "stdio",
    },
  };
}

type SavedRequest = MachineChecks & {
  scenario: string;
  kind: "simulate" | "verify";
  buffers: Record<string, string>;
};

export async function run(
  workspace: AgentWorkspace,
  request: AgentRequest | SavedRequest,
  signal: AbortSignal,
  onProgress?: (phase: string) => void,
): Promise<AgentRun> {
  return exclusive(workspace, signal, (runSignal) =>
    execute(workspace, request, runSignal, onProgress),
  );
}

/** Runs one analysis at a time; a cancelled one is awaited, not overlapped. */
async function exclusive<T>(
  workspace: AgentWorkspace,
  signal: AbortSignal,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (workspace.shutdown.signal.aborted) throw Error("Workspace is closed");
  if (workspace.busy && workspace.activeSignal?.aborted && workspace.active)
    await workspace.active.catch(() => {});
  signal.throwIfAborted();
  if (workspace.shutdown.signal.aborted) throw Error("Workspace is closed");
  if (workspace.busy)
    throw Error(
      "Another analysis is running. Wait for it or cancel its MCP request before starting another.",
    );
  workspace.busy = true;
  const runSignal = AbortSignal.any([signal, workspace.shutdown.signal]);
  const task = work(runSignal);
  workspace.active = task;
  workspace.activeSignal = runSignal;
  try {
    return await task;
  } finally {
    if (workspace.active === task) {
      workspace.active = null;
      workspace.activeSignal = null;
      workspace.busy = false;
    }
  }
}

async function execute(
  workspace: AgentWorkspace,
  input: AgentRequest | SavedRequest,
  signal: AbortSignal,
  onProgress?: (phase: string) => void,
): Promise<AgentRun> {
  // Read a saved scenario and its source policy from the same configuration.
  const { config } = await loadConfig(workspace.root);
  let request: AgentRequest;
  if ("scenario" in input) {
    if (!Object.hasOwn(config.scenarios, input.scenario))
      throw Error(
        "Unknown project scenario. List scenario_names with project_info.",
      );
    request = {
      ...config.scenarios[input.scenario]!,
      kind: input.kind,
      buffers: input.buffers,
    };
  } else request = input;
  const buffers: Record<string, string> = Object.create(null) as Record<
    string,
    string
  >;
  let bytes = 0;
  for (const [name, text] of Object.entries(request.buffers ?? {})) {
    bytes += Buffer.byteLength(text);
    if (bytes > 8 * 1024 * 1024) throw Error("Supplied buffers exceed 8 MiB");
    buffers[await studio.path(workspace.access, name, "buffer")] = text;
  }
  const candidate = await studio.path(workspace.access, request.file, "buffer");
  const file = Object.hasOwn(buffers, candidate)
    ? candidate
    : await studio.path(workspace.access, request.file);
  const kind = request.kind ?? "check";
  const checks: MachineChecks = {
    ...(input.cover ? { cover: input.cover } : {}),
    ...(input.deadlockFree ? { deadlockFree: true } : {}),
  };
  const checkMachine = checks.cover || checks.deadlockFree;
  // Prefer a saved scenario's own file or a project-relative declaration ID.
  const preferredId = request.entry?.includes("#")
    ? workspace.root + "/" + request.entry
    : "scenario" in input
      ? file + "#" + request.entry
      : undefined;
  const { ir, report, sourceCatalogue } = await workspace.analyse({
    file,
    signal,
    spares: workspace.spares,
    workerData: analysisSettings(
      workspace,
      config,
      kind,
      request.checkScope,
      buffers,
      checkMachine && request.entry
        ? { entry: request.entry, preferredId }
        : undefined,
    ),
    onProgress: (event) => onProgress?.(event.kind),
  });
  const entry =
    ir && preferredId && entryDeclaration(ir, preferredId)
      ? preferredId
      : request.entry;
  if (ir && !signal.aborted && kind !== "check") {
    if (checkMachine)
      requireMachineEntry(
        ir,
        entry ?? "",
        checks.cover ? "cover" : "deadlockFree",
        checks.cover,
      );
    const results = await runBackend(
      ir,
      {
        entry: entry ?? "",
        method: kind === "verify" ? "exhaustive" : "sample",
        seed: request.seed ?? "42",
        maxSteps: request.maxSteps ?? 12,
        maxSamples: request.maxSamples ?? 1000,
        ...(request.timeoutMs === undefined
          ? {}
          : { timeoutMs: request.timeoutMs }),
        scopeFile: null,
        scope: request.scope ?? {},
        ...checks,
      },
      signal,
      { spares: workspace.spares },
    );
    report.results.push(...results);
    report.diagnostics.push(...results.flatMap((r) => r.diagnostics));
  }
  report.session.requested = kind;
  if (kind !== "check" && entry)
    report.session.entry = ir ? sessionEntry(ir, entry) : entry;
  if (signal.aborted) report.session.state = "Cancelled";
  if (ir && !signal.aborted) {
    try {
      report.session.staleFiles = await staleSourcesAsync(
        ir.snapshot.sources.filter(
          (source) => !Object.hasOwn(buffers, source.file),
        ),
        signal,
      );
    } catch (error) {
      if (!signal.aborted) throw error;
      report.session.state = "Cancelled";
    }
  }
  const run: AgentRun = {
    id: randomUUID(),
    file,
    kind,
    report,
    ir,
    overlays: Object.keys(buffers),
    ...checks,
    ...("scenario" in input
      ? {
          scenario: savedScenario(
            input.scenario,
            config.scenarios[input.scenario]!,
          ),
        }
      : {}),
    ...(ir ? { inputBuffers: buffers } : {}),
    analysed: {
      kind,
      ...(request.checkScope ? { checkScope: request.checkScope } : {}),
    },
  };
  if (kind === "check" && !signal.aborted) {
    if (sourceCatalogue) {
      try {
        run.planImpact = await queries.candidatePlanImpact(
          workspace.access.architecture,
          sourceCatalogue,
          report.snapshot.files.map((f) => relative(workspace.root, f.file)),
          signal,
        );
      } catch (error) {
        run.planImpactError = String(error);
      }
    } else
      run.planImpactError =
        "Planning impact is unavailable because this run did not retain a source catalogue.";
  }
  if (ir && !signal.aborted)
    try {
      run.records = await queries.verifiedRecords(
        workspace.access.architecture,
        verifiedSources(ir, report, workspace.root),
      );
    } catch {
      // Without a readable design the run links to no records.
    }
  if (signal.aborted) report.session.state = "Cancelled";
  saveRun(workspace.history, run);
  remember(workspace, run);
  return run;
}

/** The source IDs (`source:<file>#<name>`) of the declarations a run's
 * completed results are about: what it verified, however its entry was
 * named. A result's declaration is its property ID up to the first "/"
 * after the last "#" (reporting/selection.ts). */
function verifiedSources(ir: ProjectIR, report: Report, root: string) {
  const declarations = new Map(ir.declarations.map((d) => [d.id, d]));
  const sources = new Set<string>();
  for (const r of report.results) {
    if (r.completion !== "complete" || r.outcome === "not_run") continue;
    const marker = r.propertyId.lastIndexOf("#"),
      slash = r.propertyId.indexOf("/", marker),
      d = declarations.get(
        slash < 0 ? r.propertyId : r.propertyId.slice(0, slash),
      );
    if (!d) continue;
    const file = relative(root, d.span.file).split("\\").join("/");
    if (!file.startsWith("../") && !isAbsolute(file))
      sources.add(`source:${file}#${d.name}`);
  }
  return [...sources];
}

/** The analysis worker settings of one run kind and check scope. */
function analysisSettings(
  workspace: AgentWorkspace,
  config: ProjectConfig,
  kind: string,
  checkScope: AgentRequest["checkScope"],
  buffers: Record<string, string>,
  machineCheck?: import("../semantic/core.js").MachineCheck,
) {
  return {
    ...(machineCheck ? { machineCheck } : {}),
    root: workspace.root,
    sourceContracts: kind === "check",
    buffers,
    projectWide: kind === "check" && checkScope === "project",
    related:
      kind === "check" && checkScope !== "entry" && checkScope !== "project",
    sourcePolicy: config.sources,
  };
}

/** A run used now becomes this connection's newest: at most 10 runs stay in
 * memory (older ones are read back from the project's history). */
function remember(workspace: AgentWorkspace, run: AgentRun) {
  workspace.runs.delete(run.id);
  workspace.runs.set(run.id, run);
  retainNewest(workspace);
  while (workspace.runs.size > retainedRuns)
    workspace.runs.delete(workspace.runs.keys().next().value!);
}

/** Only the three most recently used runs keep their typed model in memory. */
function retainNewest(workspace: AgentWorkspace) {
  const typed = [...workspace.runs.values()].filter((r) => r.ir);
  for (const old of typed.slice(0, -3)) old.ir = null;
}

/**
 * A run's typed model. One evicted from memory is derived again from the
 * run's own file, buffers and settings, and used only when that gives the
 * identical source snapshot; otherwise (the source changed, or the run had
 * none) null.
 */
export async function typedModel(
  workspace: AgentWorkspace,
  run: AgentRun,
  signal: AbortSignal,
): Promise<ProjectIR | null> {
  if (run.ir) return run.ir;
  const { analysed, inputBuffers } = run;
  if (!analysed || !inputBuffers) return null;
  const { ir } = await exclusive(workspace, signal, async (runSignal) =>
    workspace.analyse({
      file: run.file,
      signal: runSignal,
      spares: workspace.spares,
      workerData: analysisSettings(
        workspace,
        (await loadConfig(workspace.root)).config,
        analysed.kind,
        analysed.checkScope,
        inputBuffers,
        (run.cover || run.deadlockFree) && run.report.session.entry
          ? { entry: run.report.session.entry }
          : undefined,
      ),
    }),
  );
  if (!ir || ir.snapshot.id !== run.report.snapshot.id) return null;
  run.ir = ir;
  remember(workspace, run);
  return ir;
}

/** Retrieve captured inputs without refreshing the report's disk status. */
export function keptRun(workspace: AgentWorkspace, id: string): AgentRun {
  let run = workspace.runs.get(id);
  if (!run) {
    run = loadRun<AgentRun>(workspace.history, id);
    if (run) remember(workspace, run);
  }
  if (!run)
    throw Error(
      "Unknown run ID: no run with this ID is kept in this project (an uninitialised project keeps runs only for the connection). Run check_design on the design file again and use the runId it returns.",
    );
  return run;
}

export async function get(
  workspace: AgentWorkspace,
  id: string,
  signal: AbortSignal,
): Promise<AgentRun> {
  const run = keptRun(workspace, id);
  await refreshSources(run, signal);
  return run;
}

export async function refreshSources(
  current: AgentRun,
  signal: AbortSignal,
  previous?: AgentRun,
) {
  // Both sides of this comparison see one disk hash per path. A later
  // request checks again, even when it only asks for the next page.
  const observed = previous ? new Map<string, string | null>() : undefined;
  function check(run: AgentRun) {
    return staleSourcesAsync(
      run.report.snapshot.files.filter(
        (source) => !run.overlays.includes(source.file),
      ),
      signal,
      observed,
    );
  }
  const stale = await check(current);
  if (previous) previous.report.session.staleFiles = await check(previous);
  current.report.session.staleFiles = stale;
}

export function summary(workspace: AgentWorkspace, run: AgentRun) {
  const r = run.report;
  const counts = runCounts(r);
  return {
    runId: run.id,
    file: relative(workspace.root, run.file),
    kind: run.kind,
    exitStatus: counts.status,
    ...(run.cover
      ? { requiredEvent: requiredEvent(run.report.results, run.cover) }
      : {}),
    ...(run.deadlockFree
      ? { deadlockCheck: deadlockCheck(workspace.root, counts.deadlock) }
      : {}),
    ...(run.scenario ? { scenario: scenarioSummary(run.scenario) } : {}),
    ...(counts.search
      ? { coverage: coverage(workspace.root, counts.search) }
      : {}),
    session: {
      ...r.session,
      ...(r.session.entry
        ? { entry: agentSource(workspace.root, r.session.entry) }
        : {}),
      staleFiles: r.session.staleFiles.map(
        (file) => relative(workspace.root, file) || ".",
      ),
    },
    snapshotId: r.snapshot.id,
    sourceDigest: r.snapshot.sourceDigest,
    consumers: r.consumers
      ? {
          symbolCount: r.consumers.symbolIds.length,
          incompleteFiles: (r.consumers.incompleteFiles ?? []).map((file) =>
            relative(workspace.root, file),
          ),
          errors: counts.consumerErrors,
          findings: r.consumers.diagnostics.length,
          meaning:
            "Related files include confirmed dependencies and unresolved references. They are separate from the selected file verdict. Read consumer_findings and consumer_properties.",
        }
      : null,
    usedUnsavedBuffers: run.overlays.map((p) => relative(workspace.root, p)),
    verifiedRecords: run.records ?? [],
    planImpact: run.planImpact
      ? {
          ...run.planImpact,
          items: run.planImpact.items.slice(0, 20),
          total: run.planImpact.items.length,
          nextOffset: run.planImpact.items.length > 20 ? 20 : null,
        }
      : {
          complete: false,
          reason:
            run.planImpactError ??
            "Planning impact was not checked for this run.",
        },
    findings: {
      errors: counts.errors,
      warnings: counts.warnings,
      info: counts.info,
    },
    results: {
      total: r.results.length,
      byMethod: counts.byMethod,
      behaviour: counts.behaviour,
      workEstimates: counts.workEstimates,
      /**
       * true when every behaviour result came from a completed exhaustive
       * search; false when any was sampled or stopped early; null without
       * behaviour results. A sampled no-counterexample run is not a proof.
       */
      exhaustive: counts.exhaustive,
      complete: counts.complete,
      unresolved: r.results.length - counts.complete,
      unresolvedClaims: counts.unresolvedClaims.map((p) => ({
        propertyId: agentSource(workspace.root, p.propertyId),
        analysisKind: p.analysisKind,
        reason:
          p.outstandingObligations[0] ?? p.diagnostics[0]?.message ?? p.outcome,
      })),
      counterexamples: counts.counterexamples,
      structuralFindings: counts.structuralFindings,
    },
    meaning: r.session.staleFiles.length
      ? "These findings describe the captured source; files on disk have since changed."
      : counts.status === 0
        ? run.kind === "simulate"
          ? "Sampling found no counterexample within its seed, step and sample limits. The run is not exhaustive (exhaustive: false); use verify for an exhaustive check."
          : "The requested checks completed without error findings. This is not proof of the whole program."
        : counts.status === 1
          ? "The model has problems to investigate. Read the findings and their related declarations."
          : counts.status === 2
            ? "Some requested claims remain unresolved; results.unresolvedClaims names the first of them and why. Do not treat them as passed."
            : r.session.state === "Cancelled"
              ? "The run was cancelled. Only completed evidence is usable."
              : "The tool could not complete the requested analysis.",
    next: "Read this run with section findings, properties, costs or trace. Complete means that check finished, not that the design is fully correct.",
  };
}

export async function waitForIdle(workspace: AgentWorkspace) {
  await workspace.active?.then(
    () => {},
    () => {},
  );
}

/**
 * Auto-sync: keeps this project's graph current as files change, syncing
 * in a worker of its own so that queries never wait for it.
 */
export async function startGraphSync(workspace: AgentWorkspace): Promise<void> {
  if (workspace.sync) return;
  const sync = await startSync(workspace.root);
  // Closed meanwhile: nothing keeps it.
  if (sync && workspace.shutdown.signal.aborted) await stopGraphSync(sync);
  else workspace.sync = sync;
}

/**
 * The design folder's watch, as Studio keeps it: an edit made outside this
 * process is loaded when noticed, and reads take the watch's word that
 * the folder is unchanged rather than checking it per call. Where it
 * cannot be watched (a network filesystem, the watch limit), each read
 * checks the folder, as without it.
 */
export async function watchDesignFolder(
  workspace: AgentWorkspace,
): Promise<void> {
  if (workspace.design || workspace.shutdown.signal.aborted) return;
  // The project the design reads read (`projectAccess`).
  const root = await projectRoot(workspace.root);
  if (workspace.design || workspace.shutdown.signal.aborted) return;
  // Kept before it is armed, so close stops it whenever it comes: a start
  // under way then ends with nothing watched (`stopDesignWatch`).
  const watch = designWatch(root);
  workspace.design = {
    watch,
    withdraw: vouchForReads(
      root,
      () => designWord(watch),
      () => designSeen(watch),
      () => designCaughtUp(watch),
    ),
  };
  await armDesignWatch(watch);
}

/**
 * The project this connection's design reads read, and its service: the
 * one `projectRoot` finds from the server's folder, as plan_versions and
 * requirement_links resolve it. A server started in a subdirectory before
 * the project above it was initialised reads that project, not the
 * subdirectory.
 */
export async function projectAccess(
  workspace: AgentWorkspace,
): Promise<{ root: string; access: StudioService }> {
  const root = await projectRoot(workspace.root);
  if (root === workspace.root) return { root, access: workspace.access };
  if (workspace.above?.root !== root) {
    const before = workspace.above;
    workspace.above = { root, access: studio.createStudioService(root) };
    if (before) void studio.close(before.access);
  }
  return workspace.above;
}

export async function close(workspace: AgentWorkspace) {
  workspace.shutdown.abort();
  closeSparePool(workspace.spares);
  const design = workspace.design;
  workspace.design = undefined;
  design?.withdraw();
  try {
    await Promise.all([
      ...(design ? [stopDesignWatch(design.watch)] : []),
      linkJobs.close(workspace.links),
      graphJobs.close(workspace.graph),
      ...(workspace.sync ? [stopGraphSync(workspace.sync)] : []),
    ]);
    await closeOutputRegistry(workspace.outputs);
    await workspace.active?.catch(() => {});
    await studio.close(workspace.access);
    if (workspace.above) await studio.close(workspace.above.access);
    await forgetKeptAnswers(workspace.root);
  } finally {
    closeHistory(workspace.history);
    emissionStore.clear(workspace.emissions);
    workspace.trialResults.clear();
    projectInventories.clear(workspace.inventories);
  }
}

/** The newest run IDs, oldest first: from the project's kept runs when it
 * keeps them (earlier ones are read by ID), else this connection's. */
function runList(workspace: AgentWorkspace, limit: number) {
  const kept = recentRuns(workspace.history, limit);
  return kept
    ? {
        runIds: kept.ids,
        keptRuns: kept.total,
        ...(workspace.history.error
          ? { runHistoryError: workspace.history.error }
          : {}),
      }
    : { runIds: [...workspace.runs.keys()] };
}
