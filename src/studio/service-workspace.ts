// SPDX-License-Identifier: MIT
// The Studio workspace: one project's source files, draft recovery, events,
// runs, and the design-editing tools, trials and outputs of a checked run.
// StudioService extends it with source contracts and architecture and
// implementation records; this layer never depends on those.
import { existsSync } from "node:fs";
import { storagePath } from "../storage/local.js";
import { readLocalTrust } from "../project/local-trust.js";
import { checkoutTrust, readWorkspace } from "../project/workspace.js";
import { loadConfig } from "../project/config.js";
import { designLeftOut } from "../architecture/left-out.js";
import {
  emitOutput,
  emptyOutputRegistry,
  outputRegistryTargets,
  type OutputRegistry,
} from "../contracts/registry.js";
import {
  emitImplementationCheck,
  type ImplementationCheckOptions,
} from "../contracts/implementation-check.js";
import {
  defaultScaffoldBodyMode,
  type OutputMode,
  type ScaffoldBodyMode,
} from "../shared/outputs.js";
import { tryFlowInWorker } from "../behaviour/trial-runner.js";
import type { TrialScope } from "../behaviour/trial-schema.js";
import type { ProjectIR } from "../semantic/core.js";
import type {
  ProjectView,
  RunRequest,
  StudioEvent,
  StudioFile,
  StudioRun,
} from "./protocol.js";
import type { Span } from "../shared/identity.js";
import { StudioError } from "./errors.js";
import * as editing from "./interface-editing.js";
import type { DeclarationQueries } from "./declaration-queries.js";
import type { ProjectFiles } from "./service-files.js";
import type { StudioRecovery } from "./service-recovery.js";
import type { StudioRunner } from "./service-runs.js";
import * as studioRunner from "./service-runs.js";
import * as declarationQueries from "./declaration-queries.js";
import * as studioRecovery from "./service-recovery.js";
import {
  createDesignKnowledge,
  lookAtDesigns,
  type DesignKnowledge,
} from "./design-known.js";
import * as projectFiles from "./service-files.js";

/** A cancellable job that closing Studio aborts and awaits. */
export type StudioJob = { abort: AbortController; done: Promise<unknown> };
export interface StudioWorkspace {
  readonly runs: StudioRun[];
  readonly listeners: Set<(event: StudioEvent) => void>;
  closed: boolean;
  /** Cancellable source captures and input trials. */
  readonly trials: Set<StudioJob>;
  /** Cancellable implementation and declaration queries. */
  readonly implementationQueries: Set<StudioJob>;
  readonly projectFiles: ProjectFiles;
  readonly recovery: StudioRecovery;
  readonly runner: StudioRunner;
  /** What the last checks found of each design. */
  readonly knowledge: DesignKnowledge;
  readonly declarationQueries: DeclarationQueries;
  readonly root: string;
  readonly initialFile: string | null;
  readonly outputRegistry: OutputRegistry;
}
export function createStudioWorkspace(
  root: string,
  initialFile: string | null = null,
  outputRegistry: OutputRegistry = emptyOutputRegistry(),
): StudioWorkspace {
  const runs: StudioRun[] = [];
  const isClosed = () => service.closed;
  const send = (event: StudioEvent) => {
    emit(service, event);
    if (event.kind === "saved")
      void lookAtDesigns(service.knowledge, event.file.path);
  };
  const files = projectFiles.createProjectFiles(root, {
    recoveryDrafts: () => studioRecovery.recoveryView(service.recovery).drafts,
    emit: send,
  });
  const service: StudioWorkspace = {
    runs,
    listeners: new Set<(event: StudioEvent) => void>(),
    closed: false,
    trials: new Set<StudioJob>(),
    implementationQueries: new Set<StudioJob>(),
    projectFiles: files,
    recovery: studioRecovery.createStudioRecovery(files, {
      isClosed,
      emit: send,
    }),
    runner: studioRunner.createStudioRunner(root, runs, {
      isClosed,
      path: (name, allowNew) => path(service, name, allowNew),
      emit: send,
      persistRun: (run) => {
        studioRecovery.persistRun(service.recovery, run);
        if (run.status === "completed")
          void lookAtDesigns(service.knowledge, run);
      },
    }),
    knowledge: createDesignKnowledge(
      root,
      runs,
      () => service.recovery.store?.runsDb ?? null,
      (known) => send({ kind: "designs", known }),
    ),
    declarationQueries: declarationQueries.createDeclarationQueries(root, {
      isClosed,
      path: (name, allowNew) => path(service, name, allowNew),
      sourceFile: (name, signal) => sourceFile(service, name, signal),
      inventory: (signal) => projectInventory(service, undefined, signal),
      track: (abort, done) => trackQuery(service, abort, done),
    }),
    root,
    initialFile,
    outputRegistry,
  };
  return service;
}
export async function trackQuery<T>(
  service: StudioWorkspace,
  abort: AbortController,
  done: Promise<T>,
) {
  const job = { abort, done };
  service.implementationQueries.add(job);
  try {
    return await done;
  } finally {
    service.implementationQueries.delete(job);
  }
}

// Design editing, trials and generated outputs for a checked run.
const fileResolver = (service: StudioWorkspace) => (file: string) =>
  path(service, file, true);
export function blockDocument(
  service: StudioWorkspace,
  runId: string,
  file: string,
) {
  return editing.blockDocument(
    studioRunner.model(service.runner, runId),
    fileResolver(service),
    file,
  );
}

export function declarationContext(
  service: StudioWorkspace,
  runId: string,
  file: string,
) {
  return editing.declarationContext(
    studioRunner.model(service.runner, runId),
    service.root,
    fileResolver(service),
    file,
  );
}

export async function declarationTypes(
  service: StudioWorkspace,
  runId: string,
  raw: unknown,
  signal: AbortSignal,
) {
  const ir = studioRunner.model(service.runner, runId),
    run = service.runs.find((r) => r.id === runId);
  if (!ir || !run)
    throw new StudioError(
      409,
      "Check the current source before searching project types.",
    );
  const buffers: Record<string, string> = {};
  for (const [file, text] of Object.entries(run.request.buffers))
    buffers[await path(service, file, "buffer")] = text;
  return declarationTypesForModel(service, ir, buffers, raw, signal);
}

export function declarationTypesForModel(
  service: StudioWorkspace,
  ir: ProjectIR,
  buffers: Record<string, string>,
  raw: unknown,
  signal: AbortSignal,
) {
  return declarationQueries.typesForModel(
    service.declarationQueries,
    ir,
    buffers,
    raw,
    signal,
  );
}

export function validateDeclarationSources(
  service: StudioWorkspace,
  value: unknown,
  rawBuffers: unknown,
  signal: AbortSignal,
) {
  return declarationQueries.validateSources(
    service.declarationQueries,
    value,
    rawBuffers,
    signal,
  );
}

export async function previewDeclaration(
  service: StudioWorkspace,
  runId: string,
  file: string,
  value: unknown,
  sourceHash: string,
  selections: unknown = [],
  signal: AbortSignal = new AbortController().signal,
) {
  const ir = studioRunner.model(service.runner, runId),
    run = service.runs.find((r) => r.id === runId);
  if (!ir || !run)
    throw new StudioError(
      409,
      "Check the current source before adding a declaration.",
    );
  const buffers: Record<string, string> = {};
  for (const [name, text] of Object.entries(run.request.buffers))
    buffers[await path(service, name, "buffer")] = text;
  return previewDeclarationForModel(
    service,
    ir,
    buffers,
    file,
    value,
    sourceHash,
    selections,
    signal,
  );
}

export function previewDeclarationForModel(
  service: StudioWorkspace,
  ir: ProjectIR,
  buffers: Record<string, string>,
  file: string,
  value: unknown,
  sourceHash: string,
  selections: unknown,
  signal: AbortSignal,
) {
  return declarationQueries.previewForModel(
    service.declarationQueries,
    ir,
    buffers,
    file,
    value,
    sourceHash,
    selections,
    signal,
  );
}

export function interfaceTypes(
  service: StudioWorkspace,
  runId: string,
  file: string,
) {
  return editing.interfaceTypes(
    studioRunner.model(service.runner, runId),
    file,
  );
}

export function resourceContext(
  service: StudioWorkspace,
  runId: string,
  file: string,
  name: string,
) {
  return editing.resourceContext(
    studioRunner.model(service.runner, runId),
    fileResolver(service),
    file,
    name,
  );
}

export function changeStep(
  service: StudioWorkspace,
  runId: string,
  text: string,
  at: Span,
  to: Parameters<typeof editing.changeStep>[4],
) {
  return editing.changeStep(
    studioRunner.model(service.runner, runId),
    fileResolver(service),
    text,
    at,
    to,
  );
}

export function operationContract(
  service: StudioWorkspace,
  runId: string,
  symbolId: string,
) {
  return editing.operationContract(
    studioRunner.model(service.runner, runId),
    service.root,
    symbolId,
  );
}

export function previewOperationContract(
  service: StudioWorkspace,
  runId: string,
  symbolId: string,
  value: unknown,
  sourceHash: string,
) {
  return editing.previewOperationContract(
    studioRunner.model(service.runner, runId),
    service.root,
    symbolId,
    value,
    sourceHash,
  );
}

export function interfaceResource(
  service: StudioWorkspace,
  runId: string,
  symbolId: string,
) {
  return editing.interfaceResource(
    studioRunner.model(service.runner, runId),
    service.root,
    symbolId,
  );
}

export function previewResource(
  service: StudioWorkspace,
  runId: string,
  symbolId: string,
  value: unknown,
  sourceHash: string,
) {
  return editing.previewResource(
    studioRunner.model(service.runner, runId),
    service.root,
    symbolId,
    value,
    sourceHash,
  );
}

export function interfaceType(
  service: StudioWorkspace,
  runId: string,
  symbolId: string,
) {
  return editing.interfaceType(
    studioRunner.model(service.runner, runId),
    symbolId,
  );
}

export function resumeInterface(
  service: StudioWorkspace,
  runId: string,
  value: unknown,
) {
  return editing.resumeInterface(
    studioRunner.model(service.runner, runId),
    value,
  );
}

export function describeInterface(
  service: StudioWorkspace,
  runId: string,
  symbolId: string,
) {
  return editing.describeInterface(
    studioRunner.model(service.runner, runId),
    symbolId,
  );
}

export function previewInterface(
  service: StudioWorkspace,
  runId: string,
  symbolId: string,
  value: unknown,
  sourceHash: string,
) {
  return editing.previewInterface(
    studioRunner.model(service.runner, runId),
    symbolId,
    value,
    sourceHash,
  );
}

export function previewType(
  service: StudioWorkspace,
  runId: string,
  symbolId: string,
  value: unknown,
  sourceHash: string,
) {
  return editing.previewType(
    studioRunner.model(service.runner, runId),
    symbolId,
    value,
    sourceHash,
  );
}

export async function tryInputs(
  service: StudioWorkspace,
  id: string,
  entry: string,
  inputs: Record<string, unknown>,
  signal: AbortSignal,
  scope?: TrialScope,
) {
  const ir = studioRunner.model(service.runner, id);
  if (!ir)
    throw new StudioError(
      409,
      "Check this source again to try its inputs; the older typed model is no longer retained.",
    );
  if (service.closed) throw new StudioError(503, "Studio is closing");
  if (service.trials.size >= 2)
    throw new StudioError(
      409,
      "Two input trials are already running. Cancel one before starting another.",
    );
  const abort = new AbortController(),
    cancel = () => abort.abort();
  signal.addEventListener("abort", cancel, { once: true });
  if (signal.aborted) cancel();
  const done = tryFlowInWorker(ir, entry, inputs, abort.signal, scope),
    job = { abort, done };
  service.trials.add(job);
  try {
    return await done;
  } finally {
    signal.removeEventListener("abort", cancel);
    service.trials.delete(job);
  }
}

export async function scaffold(
  service: StudioWorkspace,
  id: string,
  target: string,
  body: ScaffoldBodyMode = defaultScaffoldBodyMode,
  signal: AbortSignal = new AbortController().signal,
  mode: OutputMode = "stubs",
) {
  const document = studioRunner.contract(service.runner, id);
  if (!document)
    throw new StudioError(
      409,
      "Check this source again to generate a scaffold; this older run has no retained contract model.",
    );
  return emitOutput(
    service.outputRegistry,
    document,
    target,
    body,
    signal,
    mode,
  );
}

export async function implementationCheck(
  service: StudioWorkspace,
  id: string,
  options: ImplementationCheckOptions,
  signal: AbortSignal,
) {
  const run = service.runs.find((run) => run.id === id);
  if (
    !run?.report ||
    run.report.diagnostics.some((d) => d.severity === "error")
  )
    throw new StudioError(
      409,
      "Check a design without errors before generating its implementation check.",
    );
  const contracts = await scaffold(
    service,
    id,
    options.target,
    "fail-fast",
    signal,
    "contracts",
  );
  signal.throwIfAborted();
  return emitImplementationCheck(contracts, options);
}

// Recovery, project files and events.
export async function initializeRecovery(service: StudioWorkspace) {
  service.runs.push(...(await studioRecovery.initialize(service.recovery)));
  void lookAtDesigns(service.knowledge);
}

export function readRecovery(service: StudioWorkspace) {
  return studioRecovery.read(service.recovery);
}

export async function saveRecovery(
  service: StudioWorkspace,
  expectedRevision: number,
  value: unknown,
  owner: string | null = null,
) {
  return studioRecovery.save(service.recovery, expectedRevision, value, owner);
}

export function subscribe(
  service: StudioWorkspace,
  listener: (event: StudioEvent) => void,
): () => void {
  service.listeners.add(listener);
  return () => service.listeners.delete(listener);
}

function emit(service: StudioWorkspace, event: StudioEvent): void {
  if (event.kind === "run") event.run.sequence++;
  for (const listener of service.listeners) listener(event);
}

export async function path(
  service: StudioWorkspace,
  name: string,
  allowNew: boolean | "buffer" = false,
): Promise<string> {
  return projectFiles.resolvePath(service.projectFiles, name, allowNew);
}

export async function sourceFile(
  service: StudioWorkspace,
  name: string,
  signal?: AbortSignal,
): Promise<StudioFile> {
  return projectFiles.sourceFile(service.projectFiles, name, signal);
}

async function projectInventory(
  service: StudioWorkspace,
  preferred?: string,
  signal?: AbortSignal,
) {
  return projectFiles.inventory(service.projectFiles, preferred, signal);
}

export async function files(service: StudioWorkspace): Promise<StudioFile[]> {
  return (await projectInventory(service)).files;
}

/** The trust that applies, and who gave it where it is this machine's answer. */
async function trustAndWhoAnswered(
  root: string,
): Promise<Pick<ProjectView, "trust" | "trustAnswered">> {
  const trust = await checkoutTrust(root),
    local = await readLocalTrust(root);
  return {
    trust,
    ...(local?.answered && local.trust === trust
      ? { trustAnswered: local.answered }
      : {}),
  };
}

export async function project(service: StudioWorkspace): Promise<ProjectView> {
  const { config, hash: configHash } = await loadConfig(service.root);
  const inventory = await projectInventory(
    service,
    service.initialFile ?? config.defaultFile,
  );
  const workspace = await readWorkspace(service.root),
    leftOut = designLeftOut(service.root);
  return {
    ...(leftOut ? { leftOut } : {}),
    inventoryWarnings: inventory.warnings,
    workspace,
    ...(workspace ? await trustAndWhoAnswered(service.root) : {}),
    root: service.root,
    outputTargets: outputRegistryTargets(service.outputRegistry),
    architectureAvailable: existsSync(storagePath(service.root, "planning")),
    files: inventory.files,
    filesSeen: inventory.filesSeen,
    runs: service.runs,
    known: await lookAtDesigns(service.knowledge, "all"),
    config,
    configHash,
    recovery: studioRecovery.recoveryView(service.recovery),
    defaultFile: service.initialFile ?? config.defaultFile ?? null,
  };
}

export async function save(
  service: StudioWorkspace,
  name: string,
  text: string,
  expectedHash: string | null,
): Promise<StudioFile> {
  return projectFiles.save(service.projectFiles, name, text, expectedHash);
}

export async function saveScenario(
  service: StudioWorkspace,
  name: string,
  value: unknown,
  expectedHash: string | null,
) {
  return projectFiles.saveScenario(
    service.projectFiles,
    name,
    value,
    expectedHash,
  );
}

// Runs.
export async function start(
  service: StudioWorkspace,
  request: RunRequest,
): Promise<StudioRun> {
  return studioRunner.start(service.runner, request);
}

export function cancel(service: StudioWorkspace, id: string): void {
  studioRunner.cancel(service.runner, id);
}
