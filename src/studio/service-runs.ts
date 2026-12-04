// SPDX-License-Identifier: MIT
// Studio runs: one active check, sample or verification at a time, its
// progress events, and the typed models and contract documents that later
// editing, trials and scaffolds use.
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { analyseInWorker } from "../cli/coordinator.js";
import { runBackend } from "../backends/adapter.js";
import { staleSourcesAsync } from "../language/project.js";
import type { ProjectIR } from "../semantic/core.js";
import {
  contractDocument,
  type ContractDocument,
} from "../contracts/document.js";
import { loadConfig } from "../project/config.js";
import { StudioError } from "./errors.js";
import type { RunRequest, StudioEvent, StudioRun } from "./protocol.js";
import { describeRunSymbols } from "./run-symbols.js";

/** What runs borrow from the Studio service that owns them. */
export interface StudioRunnerHost {
  isClosed(): boolean;
  path(name: string, allowNew: boolean | "buffer"): Promise<string>;
  emit(event: StudioEvent): void;
  persistRun(run: StudioRun): void;
}

export class StudioRunner {
  private active: {
    run: StudioRun;
    abort: AbortController;
    done: Promise<void>;
  } | null = null;
  private contracts = new Map<string, ContractDocument>();
  private models = new Map<string, ProjectIR>();
  private startQueue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly root: string,
    /** The service's run list, newest first; the runner adds and trims runs. */
    private readonly runs: StudioRun[],
    private readonly host: StudioRunnerHost,
  ) {}
  model(runId: string): ProjectIR | undefined {
    return this.models.get(runId);
  }
  contract(runId: string): ContractDocument | undefined {
    return this.contracts.get(runId);
  }
  async start(request: RunRequest): Promise<StudioRun> {
    const result = this.startQueue.then(() => this.startNext(request));
    this.startQueue = result.catch(() => {});
    return result;
  }
  private async startNext(request: RunRequest): Promise<StudioRun> {
    if (this.host.isClosed()) throw new StudioError(503, "Studio is closing");
    const hasEntryBuffer = Object.keys(request.buffers).some(
      (name) => resolve(this.root, name) === resolve(this.root, request.file),
    );
    const entry = await this.host.path(
      request.file,
      hasEntryBuffer ? "buffer" : false,
    );
    const buffers: Record<string, string> = Object.create(null) as Record<
      string,
      string
    >;
    for (const [name, text] of Object.entries(request.buffers))
      buffers[await this.host.path(name, "buffer")] = text;
    const previous = this.active;
    if (previous) {
      previous.run.status = "superseded";
      previous.abort.abort();
      this.host.emit({ kind: "run", run: previous.run });
      await previous.done;
    }
    const run: StudioRun = {
      sequence: 0,
      id: randomUUID(),
      request: structuredClone(request),
      status: "running",
      phase: "loading",
      report: null,
      symbols: [],
      error: null,
    };
    this.runs.unshift(run);
    this.host.persistRun(run);
    this.runs.splice(10);
    const abort = new AbortController();
    const done = this.execute(run, entry, buffers, abort.signal);
    this.active = { run, abort, done };
    void done.finally(() => {
      if (this.active?.run.id === run.id) this.active = null;
    });
    this.host.emit({ kind: "run", run });
    return run;
  }
  private async execute(
    run: StudioRun,
    file: string,
    buffers: Record<string, string>,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      const { ir, report } = await analyseInWorker({
        file,
        signal,
        workerData: {
          buffers,
          root: this.root,
          related: run.request.kind === "check",
          sourcePolicy: (await loadConfig(this.root)).config.sources ?? {},
        },
        onProgress: (event) => {
          run.phase = event.kind;
          this.host.emit({ kind: "run", run });
        },
      });
      run.report = report;
      if (ir && !signal.aborted) {
        this.contracts.set(run.id, contractDocument(ir));
        this.models.set(run.id, ir);
        while (this.models.size > 3)
          this.models.delete(this.models.keys().next().value!);
        while (this.contracts.size > 3)
          this.contracts.delete(this.contracts.keys().next().value!);
        run.phase = "preparing input controls";
        this.host.emit({ kind: "run", run });
        run.symbols = await this.symbols(ir, signal);
        signal.throwIfAborted();
        if (run.request.kind !== "check") {
          run.phase = "backend";
          this.host.emit({ kind: "run", run });
          const results = await runBackend(
            ir,
            {
              entry: run.request.entry,
              method: run.request.kind === "verify" ? "exhaustive" : "sample",
              seed: run.request.seed,
              maxSteps: run.request.maxSteps,
              maxSamples: run.request.maxSamples,
              timeoutMs: run.request.timeoutMs ?? 45000,
              scopeFile: null,
              scope: run.request.scope,
            },
            signal,
          );
          report.results.push(...results);
          report.diagnostics.push(...results.flatMap((r) => r.diagnostics));
        }
        report.session.requested = run.request.kind;
        report.session.staleFiles = await staleSourcesAsync(
          ir.snapshot.sources.filter(
            (source) => !Object.hasOwn(buffers, source.file),
          ),
          signal,
        );
      }
      if (signal.aborted) report.session.state = "Cancelled";
      if (run.status !== "superseded")
        run.status = signal.aborted
          ? "cancelled"
          : report.session.state === "Failed"
            ? "failed"
            : "completed";
      run.phase = "finished";
    } catch (e) {
      run.error = String(e);
      if (run.report)
        run.report.session.state = signal.aborted ? "Cancelled" : "Failed";
      if (run.status !== "superseded")
        run.status = signal.aborted ? "cancelled" : "failed";
      run.phase = "finished";
    } finally {
      this.host.persistRun(run);
      this.host.emit({ kind: "run", run });
    }
  }
  /** The run's guided symbol views; tests replace this to inject failures. */
  private symbols(ir: ProjectIR, signal: AbortSignal) {
    return describeRunSymbols(ir, signal);
  }
  cancel(id: string): void {
    if (this.active?.run.id !== id)
      throw new StudioError(404, "Run is not active");
    this.active.abort.abort();
  }
  /** Cancels the active run and waits for queued and active runs to settle. */
  async stop(): Promise<void> {
    this.active?.abort.abort();
    await this.startQueue;
    await this.active?.done;
  }
  clear(): void {
    this.contracts.clear();
    this.models.clear();
  }
}
