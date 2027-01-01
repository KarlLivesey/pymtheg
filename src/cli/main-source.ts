// SPDX-License-Identifier: MIT
// The source commands: check, emit, simulate, verify and control.
import { realpath } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import {
  readScopeFile,
  runBackend,
  sessionEntry,
  type BackendOptions,
} from "../backends/adapter.js";
import {
  entryDeclaration,
  modelDocument,
  requireMachineEntry,
  unresolvedEntry,
} from "../behaviour/model.js";
import { lowerInWorker } from "../behaviour/runner.js";
import { staleSourcesAsync } from "../language/project.js";
import { findConfig } from "../project/config.js";
import { relativeFiles, reportExportJson } from "../reporting/report-paths.js";
import { uncheckedBehaviourNotice } from "../reporting/explain.js";
import { entryChoices } from "../reporting/entry-choices.js";
import { atomicWrite, refuseSourceDestination } from "../reporting/publish.js";
import { exitStatus, result } from "../reporting/report.js";
import { scopeIssueResult } from "../reporting/scope-issues.js";
import { finding } from "../shared/finding.js";
import { identity, json } from "../shared/identity.js";
import { sharedProjectPath } from "../storage/paths.js";
import { writeControl } from "./control.js";
import { analyseInWorker } from "./coordinator.js";
import { renderInvocationFailure } from "./errors.js";
import { commandNames, graphActionNames } from "./help.js";
import { writeReport, type CliRun } from "./main-run.js";
export async function sourceCommand(run: CliRun): Promise<void> {
  const { args, wantsJson, signal } = run;
  const control = args[0] === "control";
  const command = control ? "verify" : (args[0] ?? "");
  if (!["check", "emit", "simulate", "verify"].includes(command))
    throw Error(
      graphActionNames.includes(command)
        ? `Unknown command ${JSON.stringify(command)}. Did you mean: ${identity.cli} graph ${args.join(" ")}? See ${identity.cli} graph --help.`
        : `Unknown command or missing file. Commands: ${commandNames.join(", ")}. See --help.`,
    );
  const canReplay = command === "simulate" || command === "verify";
  let file = args[1]?.startsWith("--") ? undefined : args[1];
  const missingFile = `${args[0]} needs a design file: ${identity.cli} ${args[0]} FILE${identity.extension}`;
  if (!file && !canReplay) throw Error(missingFile);

  const options = new Map<string, string>();
  let verbose = false;
  let deadlockFree = false;
  for (let i = file ? 2 : 1; i < args.length; i++) {
    const key = args[i]!;
    if (key === "--deadlock-free") {
      if (args[0] !== "verify")
        throw Error("--deadlock-free is available for verify only");
      if (deadlockFree) throw Error("Repeated option --deadlock-free");
      deadlockFree = true;
      continue;
    }
    if (key === "--verbose") {
      verbose = true;
      continue;
    }
    if (
      ![
        ...(control ? ["--invariant", "--event"] : []),
        "--scenario",
        "--format",
        "--out",
        "--entry",
        "--target",
        "--seed",
        "--max-steps",
        "--max-samples",
        "--timeout",
        "--state-budget",
        "--cover",
        "--scope",
        "--check-scope",
      ].includes(key)
    )
      throw Error(`Unknown option ${key}`);
    if (options.has(key)) throw Error(`Repeated option ${key}`);
    const value = args[++i];
    if (value === undefined || value.startsWith("--"))
      throw Error(`Missing value for ${key}`);
    options.set(key, value);
  }
  const cover = options.get("--cover");
  if (cover !== undefined) {
    if (args[0] !== "verify")
      throw Error("--cover is available for verify only");
    if (!cover.trim()) throw Error("Choose --cover EVENT");
  }
  const invariant = options.get("--invariant");
  const event = options.get("--event");
  if (control) {
    if (!invariant?.trim()) throw Error("control requires --invariant NAME");
    if (event !== undefined && !event.trim())
      throw Error("Choose --event NAME");
    if (
      options.has("--out") ||
      !["text", "json"].includes(options.get("--format") ?? "text")
    )
      throw Error(
        "control prints a summary. Use --format text or --format json.",
      );
  }
  const explicit = new Set(options.keys());
  let selectedScope: unknown, scenarioEntry: string | undefined;
  if (options.has("--scenario")) {
    const loaded = await findConfig(
      file ? dirname(resolve(file)) : process.cwd(),
    );
    const name = options.get("--scenario")!;
    if (!Object.hasOwn(loaded.config.scenarios, name))
      throw Error("Unknown project scenario " + name);
    const selected = loaded.config.scenarios[name]!;
    const savedFile = resolve(loaded.root, selected.file);
    if (!file) {
      // A file chosen by project settings must stay inside the project,
      // including after following any links.
      sharedProjectPath(loaded.root, savedFile);
      file = await realpath(savedFile);
      sharedProjectPath(await realpath(loaded.root), file);
    } else if (savedFile !== resolve(file))
      throw Error("Scenario belongs to a different source file");
    const defaults: Record<string, string> = {
      "--entry": selected.entry,
      "--seed": selected.seed,
      "--max-steps": String(selected.maxSteps),
      "--max-samples": String(selected.maxSamples),
      ...(selected.timeoutMs === undefined
        ? {}
        : { "--timeout": selected.timeoutMs + "ms" }),
    };
    for (const [key, value] of Object.entries(defaults))
      if (!options.has(key)) options.set(key, value);
    selectedScope = selected.scope;
    scenarioEntry = selected.entry;
  }
  if (!file) throw Error(missingFile + " or --scenario NAME");
  const format = options.get("--format") ?? "text";
  const portable = format === "portable";
  if (portable && command === "emit")
    throw Error("Use --format portable with check, verify or simulate.");
  if (!portable && format !== "text" && format !== "json")
    throw Error("Format must be text, json or portable");
  if (command !== "check" && !options.get("--entry")) {
    const available = await analyseInWorker({
      file: resolve(file),
      signal,
    });
    const names = available.ir ? entryChoices(available.ir) : [];
    throw Error(
      "Choose --entry NAME. Available entries: " +
        (names.join(", ") || "none in this source"),
    );
  }
  if (
    command === "emit" &&
    (!options.get("--out") || options.get("--target") !== "json")
  )
    throw Error("emit requires --target json --out PATH");
  if (command !== "emit" && options.has("--target"))
    throw Error("--target is available for emit only");
  if (command !== "verify" && options.has("--state-budget"))
    throw Error("--state-budget is available for verify and control only");
  for (const key of ["--seed", "--max-steps", "--max-samples"])
    if (command !== "simulate" && explicit.has(key))
      throw Error(`${key} is available for simulate only`);
  const intOption = (key: string, fallback: number, max: number): number => {
    const s = options.get(key) ?? String(fallback);
    if (!/^\d+$/.test(s)) throw Error(`${key} must be an integer`);
    const n = Number(s);
    if (!Number.isSafeInteger(n) || n < 1 || n > max)
      throw Error(`${key} must be in 1..${max}`);
    return n;
  };
  // No time budget unless --timeout sets one (the state budget and sample
  // limits bound the work, so the answer never depends on machine speed).
  const time = options.get("--timeout"),
    match = time === undefined ? null : /^(\d+)(ms|s)$/.exec(time);
  if (time !== undefined && !match)
    throw Error("--timeout expects 45s or 500ms");
  const timeoutMs = match
    ? Number(match[1]) * (match[2] === "s" ? 1000 : 1)
    : undefined;
  if (
    timeoutMs !== undefined &&
    (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000)
  )
    throw Error("Timeout must be 1ms..120s");
  const seed = options.get("--seed") ?? "42";
  if (!/^\d+$/.test(seed) || BigInt(seed) > 9223372036854775807n)
    throw Error("Seed must be a nonnegative signed 64-bit integer");
  const backendOptions: BackendOptions = {
    entry: options.get("--entry") ?? "",
    method: command === "simulate" ? "sample" : "exhaustive",
    ...(cover ? { cover } : {}),
    ...(deadlockFree ? { deadlockFree } : {}),
    stateBudget: intOption(
      "--state-budget",
      1_000_000,
      Number.MAX_SAFE_INTEGER,
    ),
    seed,
    maxSteps: intOption("--max-steps", 6, 10000),
    maxSamples: intOption("--max-samples", 1000, 100000),
    ...(timeoutMs === undefined ? {} : { timeoutMs: timeoutMs }),
    scope: selectedScope,
    scopeFile: options.get("--scope") ? resolve(options.get("--scope")!) : null,
  };
  const started = performance.now();
  const checkScope = options.get("--check-scope") ?? "entry";
  if (!["entry", "related", "project"].includes(checkScope))
    throw Error(
      `--check-scope is entry, related or project, not ${JSON.stringify(checkScope)}.`,
    );
  if (command !== "check" && options.has("--check-scope"))
    throw Error(
      "--check-scope entry|related|project is available for local checks only",
    );
  const checkConfig =
    checkScope === "entry" ? null : await findConfig(dirname(resolve(file)));
  // Use the same canonical file as the parser for a saved scenario. Leave
  // missing-file diagnostics to the normal source loader.
  const sourceFile = scenarioEntry
    ? await realpath(file).catch(() => resolve(file))
    : resolve(file);
  // Prefer the saved file's own entry, falling back to an imported name.
  // Resolve explicit FILE#NAME like the source argument. Paths can contain '#'.
  const { entry } = backendOptions;
  let preferredId: string | undefined;
  if (explicit.has("--entry")) {
    const split = entry.lastIndexOf("#");
    if (split > 0) {
      const path = await realpath(entry.slice(0, split)).catch(() => null);
      if (path) preferredId = path + entry.slice(split);
    }
  } else if (scenarioEntry) preferredId = sourceFile + "#" + scenarioEntry;
  const session = await analyseInWorker({
    file: sourceFile,
    workerData: checkConfig
      ? {
          root: checkConfig.hash ? checkConfig.root : dirname(resolve(file)),
          sourcePolicy: checkConfig.config.sources,
          related: checkScope === "related",
          projectWide: checkScope === "project",
        }
      : cover || deadlockFree
        ? { machineCheck: { entry, preferredId } }
        : {},
    signal,
    onProgress: (message) => {
      if (verbose) process.stderr.write(`phase: ${message.kind}\n`);
    },
  });
  run.snapshot = session.snapshot;
  run.report = session.report;
  // For names alone: settings that cannot be read are told where they count.
  const project = await findConfig(dirname(sourceFile)).catch(() => null);
  run.root = project?.hash ? await realpath(project.root) : dirname(sourceFile);
  const report = session.report;
  const ir = session.ir;
  report.session.requested = command;
  if (ir && preferredId && entryDeclaration(ir, preferredId))
    backendOptions.entry = preferredId;
  if (command === "simulate" || command === "verify")
    report.session.entry = ir
      ? sessionEntry(ir, backendOptions.entry)
      : backendOptions.entry;
  if (ir && !signal.aborted) {
    const project = ir;
    if (command === "emit") {
      const scope = backendOptions.scopeFile
        ? await readScopeFile(backendOptions.scopeFile)
        : selectedScope;
      // Scope errors and cancellation during the read take precedence.
      // Only a live request may report an unresolved entry here.
      const { entry } = backendOptions;
      const plan =
        !signal.aborted && !entryDeclaration(project, entry)
          ? unresolvedEntry(project, entry)
          : await lowerInWorker(project, entry, scope, signal);
      const scopeIssue =
        plan.kind === "supported"
          ? scopeIssueResult(project, plan.model)
          : null;
      if (scopeIssue) {
        report.results.push(scopeIssue);
        report.diagnostics.push(...scopeIssue.diagnostics);
      } else if (plan.kind === "supported") {
        const output = resolve(options.get("--out")!);
        await refuseSourceDestination(
          output,
          project.snapshot.sources.map((s) => s.file),
          "Refusing to overwrite source with generated model",
        );
        await atomicWrite(output, modelDocument(project, plan.model), signal);
        report.artifacts.push(output);
      } else
        report.results.push(
          result(project, entry + "/lowering", "lowering", {
            completion:
              plan.kind === "unsupported" ? "unsupported" : "incomplete",
            outstandingObligations: plan.reasons,
          }),
        );
    } else if (command === "simulate" || command === "verify") {
      if (control || cover || deadlockFree)
        requireMachineEntry(
          project,
          backendOptions.entry,
          control ? "control" : cover ? "--cover" : "--deadlock-free",
          cover,
        );
      const backend = await runBackend(project, backendOptions, signal);
      report.results.push(...backend);
      report.diagnostics.push(...backend.flatMap((x) => x.diagnostics));
    }
    report.session.staleFiles = await staleSourcesAsync(
      project.snapshot.sources,
      signal,
    );
  }
  if (signal.aborted) report.session.state = "Cancelled";
  report.measurements.coordinatorMs = performance.now() - started;
  if (control) return writeControl(run, invariant, event, ir);
  let portableJson: string | undefined;
  if (portable) {
    if (report.session.state === "Failed" && !report.snapshot.files.length) {
      process.stderr.write(renderInvocationFailure(report));
      process.exitCode = exitStatus(report);
      return;
    }
    const paths = relativeFiles(report.snapshot.files);
    if (!paths)
      throw Error(
        "Cannot export a portable report without a snapshot and a shared source directory. Check the input files.",
      );
    portableJson = reportExportJson(report, false, paths) + "\n";
  }
  let published = false;
  if (options.has("--out") && command !== "emit") {
    try {
      const destination = resolve(options.get("--out")!);
      await refuseSourceDestination(
        destination,
        run.snapshot.sources.map((s) => s.file),
        "Refusing to overwrite a source file",
      );
      await atomicWrite(destination, portableJson ?? json(report), signal);
      report.artifacts.push(destination);
      published = true;
    } catch (e) {
      if (portable) throw e;
      report.session.state = signal.aborted ? "Cancelled" : "Failed";
      report.diagnostics.push(
        finding("PUBLISH", String(e), {
          file: resolve(file),
          start: 0,
          end: 0,
        }),
      );
    }
  }
  // A JSON report written to --out is not printed again; text findings are.
  if (portableJson !== undefined) {
    if (!published) process.stdout.write(portableJson);
  } else if (!(wantsJson && published)) writeReport(run);
  if (command === "check" && ir && !wantsJson && !portable && !signal.aborted)
    process.stdout.write(
      uncheckedBehaviourNotice(ir, report, {
        file: resolve(file),
        sourceFile,
        verbose,
        scenario: options.get("--scenario"),
        scenarioEntry: scenarioEntry
          ? (entryDeclaration(ir, sourceFile + "#" + scenarioEntry)?.id ??
            scenarioEntry)
          : undefined,
      }),
    );
  process.exitCode = exitStatus(report);
}
