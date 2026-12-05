// SPDX-License-Identifier: MIT
// The Studio workspace: one project's source files, draft recovery, events,
// runs, and the design-editing tools, trials and outputs of a checked run.
// StudioService extends it with source contracts and architecture and
// implementation records; this layer never depends on those.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { storagePath } from "../storage/local.js";
import { checkoutTrust, readWorkspace } from "../project/workspace.js";
import { loadConfig } from "../project/config.js";
import {
  emitOutput,
  emptyOutputRegistry,
  outputRegistryLaunchArguments,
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
import type { ProjectIR } from "../semantic/core.js";
import type {
  ProjectView,
  RunRequest,
  StudioEvent,
  StudioFile,
  StudioRun,
} from "./protocol.js";
import { StudioError } from "./errors.js";
import * as editing from "./interface-editing.js";
import { DeclarationQueries } from "./declaration-queries.js";
import { ProjectFiles } from "./service-files.js";
import { StudioRecovery } from "./service-recovery.js";
import { StudioRunner } from "./service-runs.js";

/** A cancellable job that closing Studio aborts and awaits. */
export type StudioJob = { abort: AbortController; done: Promise<unknown> };

export class StudioWorkspace {
  readonly runs: StudioRun[] = [];
  protected readonly listeners = new Set<(event: StudioEvent) => void>();
  protected closed = false;
  /** Cancellable source captures and input trials. */
  protected readonly trials = new Set<StudioJob>();
  /** Cancellable implementation and declaration queries. */
  protected readonly implementationQueries = new Set<StudioJob>();
  protected readonly projectFiles: ProjectFiles;
  protected readonly recovery: StudioRecovery;
  protected readonly runner: StudioRunner;
  private readonly declarationQueries: DeclarationQueries;
  constructor(
    readonly root: string,
    readonly initialFile: string | null = null,
    readonly outputRegistry: OutputRegistry = emptyOutputRegistry(),
  ) {
    const isClosed = () => this.closed;
    const emit = (event: StudioEvent) => this.emit(event);
    this.projectFiles = new ProjectFiles(root, {
      recoveryDrafts: () => this.recovery.view.drafts,
      emit,
    });
    this.recovery = new StudioRecovery(this.projectFiles, { isClosed, emit });
    this.runner = new StudioRunner(root, this.runs, {
      isClosed,
      path: (name, allowNew) => this.path(name, allowNew),
      emit,
      persistRun: (run) => this.recovery.persistRun(run),
    });
    this.declarationQueries = new DeclarationQueries(root, {
      isClosed,
      path: (name, allowNew) => this.path(name, allowNew),
      sourceFile: (name, signal) => this.sourceFile(name, signal),
      inventory: (signal) => this.inventory(undefined, signal),
      track: (abort, done) => this.trackQuery(abort, done),
    });
  }
  protected async trackQuery<T>(abort: AbortController, done: Promise<T>) {
    const job = { abort, done };
    this.implementationQueries.add(job);
    try {
      return await done;
    } finally {
      this.implementationQueries.delete(job);
    }
  }

  // Design editing, trials and generated outputs for a checked run.
  private readonly resolveFile = (file: string) => this.path(file, true);
  blockDocument(runId: string, file: string) {
    return editing.blockDocument(
      this.runner.model(runId),
      this.resolveFile,
      file,
    );
  }
  declarationContext(runId: string, file: string) {
    return editing.declarationContext(
      this.runner.model(runId),
      this.root,
      this.resolveFile,
      file,
    );
  }
  async declarationTypes(runId: string, raw: unknown, signal: AbortSignal) {
    const ir = this.runner.model(runId),
      run = this.runs.find((r) => r.id === runId);
    if (!ir || !run)
      throw new StudioError(
        409,
        "Check the current source before searching project types.",
      );
    const buffers: Record<string, string> = {};
    for (const [file, text] of Object.entries(run.request.buffers))
      buffers[await this.path(file, "buffer")] = text;
    return this.declarationTypesForModel(ir, buffers, raw, signal);
  }
  declarationTypesForModel(
    ir: ProjectIR,
    buffers: Record<string, string>,
    raw: unknown,
    signal: AbortSignal,
  ) {
    return this.declarationQueries.typesForModel(ir, buffers, raw, signal);
  }
  validateDeclarationSources(
    value: unknown,
    rawBuffers: unknown,
    signal: AbortSignal,
  ) {
    return this.declarationQueries.validateSources(value, rawBuffers, signal);
  }
  async previewDeclaration(
    runId: string,
    file: string,
    value: unknown,
    sourceHash: string,
    selections: unknown = [],
    signal: AbortSignal = new AbortController().signal,
  ) {
    const ir = this.runner.model(runId),
      run = this.runs.find((r) => r.id === runId);
    if (!ir || !run)
      throw new StudioError(
        409,
        "Check the current source before adding a declaration.",
      );
    const buffers: Record<string, string> = {};
    for (const [path, text] of Object.entries(run.request.buffers))
      buffers[await this.path(path, "buffer")] = text;
    return this.previewDeclarationForModel(
      ir,
      buffers,
      file,
      value,
      sourceHash,
      selections,
      signal,
    );
  }
  previewDeclarationForModel(
    ir: ProjectIR,
    buffers: Record<string, string>,
    file: string,
    value: unknown,
    sourceHash: string,
    selections: unknown,
    signal: AbortSignal,
  ) {
    return this.declarationQueries.previewForModel(
      ir,
      buffers,
      file,
      value,
      sourceHash,
      selections,
      signal,
    );
  }
  interfaceTypes(runId: string, file: string) {
    return editing.interfaceTypes(this.runner.model(runId), file);
  }
  resourceContext(runId: string, file: string, name: string) {
    return editing.resourceContext(
      this.runner.model(runId),
      this.resolveFile,
      file,
      name,
    );
  }
  operationContract(runId: string, symbolId: string) {
    return editing.operationContract(
      this.runner.model(runId),
      this.root,
      symbolId,
    );
  }
  previewOperationContract(
    runId: string,
    symbolId: string,
    value: unknown,
    sourceHash: string,
  ) {
    return editing.previewOperationContract(
      this.runner.model(runId),
      this.root,
      symbolId,
      value,
      sourceHash,
    );
  }
  interfaceResource(runId: string, symbolId: string) {
    return editing.interfaceResource(this.runner.model(runId), symbolId);
  }
  previewResource(
    runId: string,
    symbolId: string,
    value: unknown,
    sourceHash: string,
  ) {
    return editing.previewResource(
      this.runner.model(runId),
      symbolId,
      value,
      sourceHash,
    );
  }
  interfaceType(runId: string, symbolId: string) {
    return editing.interfaceType(this.runner.model(runId), symbolId);
  }
  resumeInterface(runId: string, value: unknown) {
    return editing.resumeInterface(this.runner.model(runId), value);
  }
  describeInterface(runId: string, symbolId: string) {
    return editing.describeInterface(this.runner.model(runId), symbolId);
  }
  previewInterface(
    runId: string,
    symbolId: string,
    value: unknown,
    sourceHash: string,
  ) {
    return editing.previewInterface(
      this.runner.model(runId),
      symbolId,
      value,
      sourceHash,
    );
  }
  previewType(
    runId: string,
    symbolId: string,
    value: unknown,
    sourceHash: string,
  ) {
    return editing.previewType(
      this.runner.model(runId),
      symbolId,
      value,
      sourceHash,
    );
  }
  async tryInputs(
    id: string,
    entry: string,
    inputs: Record<string, unknown>,
    signal: AbortSignal,
  ) {
    const ir = this.runner.model(id);
    if (!ir)
      throw new StudioError(
        409,
        "Check this source again to try its inputs; the older typed model is no longer retained.",
      );
    if (this.closed) throw new StudioError(503, "Studio is closing");
    if (this.trials.size >= 2)
      throw new StudioError(
        409,
        "Two input trials are already running. Cancel one before starting another.",
      );
    const abort = new AbortController(),
      cancel = () => abort.abort();
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    const done = tryFlowInWorker(ir, entry, inputs, abort.signal),
      job = { abort, done };
    this.trials.add(job);
    try {
      return await done;
    } finally {
      signal.removeEventListener("abort", cancel);
      this.trials.delete(job);
    }
  }
  async scaffold(
    id: string,
    target: string,
    body: ScaffoldBodyMode = defaultScaffoldBodyMode,
    signal: AbortSignal = new AbortController().signal,
    mode: OutputMode = "stubs",
  ) {
    const document = this.runner.contract(id);
    if (!document)
      throw new StudioError(
        409,
        "Check this source again to generate a scaffold; this older run has no retained contract model.",
      );
    return emitOutput(
      this.outputRegistry,
      document,
      target,
      body,
      signal,
      mode,
    );
  }
  async implementationCheck(
    id: string,
    options: ImplementationCheckOptions,
    signal: AbortSignal,
  ) {
    const run = this.runs.find((run) => run.id === id);
    if (
      !run?.report ||
      run.report.diagnostics.some((d) => d.severity === "error")
    )
      throw new StudioError(
        409,
        "Check a design without errors before generating its implementation check.",
      );
    const contracts = await this.scaffold(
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
  async initializeRecovery() {
    this.runs.push(...(await this.recovery.initialize()));
  }
  readRecovery() {
    return this.recovery.read();
  }
  async saveRecovery(
    expectedRevision: number,
    value: unknown,
    owner: string | null = null,
  ) {
    return this.recovery.save(expectedRevision, value, owner);
  }
  subscribe(listener: (event: StudioEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private emit(event: StudioEvent): void {
    if (event.kind === "run") event.run.sequence++;
    for (const listener of this.listeners) listener(event);
  }
  async path(
    name: string,
    allowNew: boolean | "buffer" = false,
  ): Promise<string> {
    return this.projectFiles.path(name, allowNew);
  }
  async sourceFile(name: string, signal?: AbortSignal): Promise<StudioFile> {
    return this.projectFiles.sourceFile(name, signal);
  }
  private async inventory(preferred?: string, signal?: AbortSignal) {
    return this.projectFiles.inventory(preferred, signal);
  }
  async files(): Promise<StudioFile[]> {
    return (await this.inventory()).files;
  }
  async project(): Promise<ProjectView> {
    const { config, hash: configHash } = await loadConfig(this.root);
    const inventory = await this.inventory(
      this.initialFile ?? config.defaultFile,
    );
    const workspace = await readWorkspace(this.root);
    return {
      inventoryWarnings: inventory.warnings,
      workspace,
      ...(workspace ? { trust: await checkoutTrust(this.root) } : {}),
      root: this.root,
      outputTargets: outputRegistryTargets(this.outputRegistry),
      architectureAvailable: existsSync(storagePath(this.root, "planning")),
      agentConnection: {
        command: process.execPath,
        args: [
          fileURLToPath(new URL("../cli/main.js", import.meta.url)),
          "mcp",
          this.root,
          ...outputRegistryLaunchArguments(this.outputRegistry),
        ],
      },
      files: inventory.files,
      runs: this.runs,
      config,
      configHash,
      recovery: this.recovery.view,
      defaultFile: this.initialFile ?? config.defaultFile ?? null,
    };
  }
  async save(
    name: string,
    text: string,
    expectedHash: string | null,
  ): Promise<StudioFile> {
    return this.projectFiles.save(name, text, expectedHash);
  }
  async saveScenario(
    name: string,
    value: unknown,
    expectedHash: string | null,
  ) {
    return this.projectFiles.saveScenario(name, value, expectedHash);
  }

  // Runs.
  async start(request: RunRequest): Promise<StudioRun> {
    return this.runner.start(request);
  }
  cancel(id: string): void {
    this.runner.cancel(id);
  }
}
