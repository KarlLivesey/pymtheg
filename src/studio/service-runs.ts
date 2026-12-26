// SPDX-License-Identifier: MIT
// Studio runs: one active check, sample or verification at a time, its
// progress events, and the typed models and contract documents that later
// editing, trials and scaffolds use.
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { analyseInWorker } from "../cli/coordinator.js";
import { runBackend, sessionEntry } from "../backends/adapter.js";
import { requireMachineEntry } from "../behaviour/model.js";
import { staleSourcesAsync } from "../language/project.js";
import type { Report } from "../reporting/report.js";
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
export interface StudioRunner {
  active: {
    run: StudioRun;
    abort: AbortController;
    done: Promise<void>;
  } | null;
  contracts: Map<string, ContractDocument>;
  models: Map<string, ProjectIR>;
  startQueue: Promise<unknown>;
  readonly root: string;
  readonly runs: StudioRun[];
  readonly host: StudioRunnerHost;
}
export function createStudioRunner(
  root: string,
  runs: StudioRun[],
  host: StudioRunnerHost,
): StudioRunner {
  return {
    active: null,
    contracts: new Map<string, ContractDocument>(),
    models: new Map<string, ProjectIR>(),
    startQueue: Promise.resolve(),
    root,
    runs,
    host,
  };
}
export function model(
  runner: StudioRunner,
  runId: string,
): ProjectIR | undefined {
  return runner.models.get(runId);
}

export function contract(
  runner: StudioRunner,
  runId: string,
): ContractDocument | undefined {
  return runner.contracts.get(runId);
}

export async function start(
  runner: StudioRunner,
  request: RunRequest,
): Promise<StudioRun> {
  const result = runner.startQueue.then(() => startNext(runner, request));
  runner.startQueue = result.catch(() => {});
  return result;
}

async function startNext(
  runner: StudioRunner,
  request: RunRequest,
): Promise<StudioRun> {
  if (runner.host.isClosed()) throw new StudioError(503, "Studio is closing");
  if (
    request.cover !== undefined &&
    (request.kind !== "verify" ||
      typeof request.cover !== "string" ||
      !request.cover.trim())
  )
    throw new StudioError(400, "Choose an event for Verify only.");
  if (
    request.deadlockFree !== undefined &&
    (typeof request.deadlockFree !== "boolean" ||
      (request.deadlockFree && request.kind !== "verify"))
  )
    throw new StudioError(400, "Use deadlockFree: true only with Verify.");
  const hasEntryBuffer = Object.keys(request.buffers).some(
    (name) => resolve(runner.root, name) === resolve(runner.root, request.file),
  );
  const entry = await runner.host.path(
    request.file,
    hasEntryBuffer ? "buffer" : false,
  );
  const buffers: Record<string, string> = Object.create(null) as Record<
    string,
    string
  >;
  for (const [name, text] of Object.entries(request.buffers))
    buffers[await runner.host.path(name, "buffer")] = text;
  const previous = runner.active;
  if (previous) {
    previous.run.status = "superseded";
    previous.abort.abort();
    runner.host.emit({ kind: "run", run: previous.run });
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
  runner.runs.unshift(run);
  runner.host.persistRun(run);
  runner.runs.splice(10);
  const abort = new AbortController();
  const done = execute(runner, run, entry, buffers, abort.signal);
  runner.active = { run, abort, done };
  void done.finally(() => {
    if (runner.active?.run.id === run.id) runner.active = null;
  });
  runner.host.emit({ kind: "run", run });
  return run;
}

async function execute(
  runner: StudioRunner,
  run: StudioRun,
  file: string,
  buffers: Record<string, string>,
  signal: AbortSignal,
): Promise<void> {
  try {
    const { entry, cover, deadlockFree } = run.request;
    const checkMachine = cover !== undefined || deadlockFree;
    const { ir, report } = await analyseInWorker({
      file,
      signal,
      workerData: {
        buffers,
        root: runner.root,
        ...(checkMachine ? { machineCheck: { entry } } : {}),
        related: run.request.kind === "check",
        sourcePolicy: (await loadConfig(runner.root)).config.sources ?? {},
      },
      onProgress: (event) => {
        run.phase = event.kind;
        runner.host.emit({ kind: "run", run });
      },
    });
    run.report = report;
    if (ir && !signal.aborted) {
      runner.contracts.set(run.id, contractDocument(ir));
      runner.models.set(run.id, ir);
      Object.assign(run, reachesOf(ir, file, report));
      while (runner.models.size > 3)
        runner.models.delete(runner.models.keys().next().value!);
      while (runner.contracts.size > 3)
        runner.contracts.delete(runner.contracts.keys().next().value!);
      run.phase = "preparing input controls";
      runner.host.emit({ kind: "run", run });
      run.symbols = await symbols(runner, ir, signal);
      signal.throwIfAborted();
      if (run.request.kind !== "check") {
        if (checkMachine)
          requireMachineEntry(
            ir,
            entry,
            cover ? "Event coverage" : "Deadlock checking",
            cover,
          );
        run.phase = "backend";
        runner.host.emit({ kind: "run", run });
        const results = await runBackend(
          ir,
          {
            entry,
            ...(cover === undefined ? {} : { cover }),
            ...(deadlockFree ? { deadlockFree } : {}),
            method: run.request.kind === "verify" ? "exhaustive" : "sample",
            seed: run.request.seed,
            maxSteps: run.request.maxSteps,
            maxSamples: run.request.maxSamples,
            ...(run.request.timeoutMs === undefined
              ? {}
              : { timeoutMs: run.request.timeoutMs }),
            scopeFile: null,
            scope: run.request.scope,
          },
          signal,
        );
        report.results.push(...results);
        report.diagnostics.push(...results.flatMap((r) => r.diagnostics));
      }
      report.session.requested = run.request.kind;
      if (run.request.kind !== "check" && run.request.entry)
        report.session.entry = sessionEntry(ir, run.request.entry);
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
    runner.host.persistRun(run);
    runner.host.emit({ kind: "run", run });
  }
}

/** What the checked file, and each file something was found in, reaches
 * through its imports: its result holds while these are as they were. An
 * import that could not be read is one of them: it may be there later. */
function reachesOf(
  ir: ProjectIR,
  checked: string,
  report: Report,
): Required<Pick<StudioRun, "reaches" | "absent">> {
  const imports = new Map(
    ir.snapshot.sources.map(({ file, parsed, imports }) => {
      // Each that was read is in `imports`, by its real path.
      const unread =
        parsed.imports.length > imports.length
          ? parsed.imports
              .map(({ path }) => resolve(dirname(file), path))
              .filter((path) => !imports.includes(realPath(path)))
          : [];
      return [file, [...imports, ...unread]];
    }),
  );
  const reaches: Record<string, string[]> = {};
  for (const file of new Set([
    checked,
    ...report.diagnostics.map(({ span }) => span.file),
  ])) {
    const reached = new Set([file]);
    for (const at of reached)
      for (const other of imports.get(at) ?? []) reached.add(other);
    reaches[file] = [...reached];
  }
  const absent = ir.snapshot.sources.flatMap((source) => source.absent ?? []);
  return { reaches, absent: [...new Set(absent)] };
}
const realPath = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

/** The run's guided symbol views; tests replace this to inject failures. */
function symbols(runner: StudioRunner, ir: ProjectIR, signal: AbortSignal) {
  return describeRunSymbols(ir, signal);
}

export function cancel(runner: StudioRunner, id: string): void {
  if (runner.active?.run.id !== id)
    throw new StudioError(404, "Run is not active");
  runner.active.abort.abort();
}

/** Cancels the active run and waits for queued and active runs to settle. */
export async function stop(runner: StudioRunner): Promise<void> {
  runner.active?.abort.abort();
  await runner.startQueue;
  await runner.active?.done;
}

export function clear(runner: StudioRunner): void {
  runner.contracts.clear();
  runner.models.clear();
}
