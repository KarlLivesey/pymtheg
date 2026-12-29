// SPDX-License-Identifier: MIT
/** The CLI's commands, loaded by its entry (main.ts). Each loads its own
 * modules when it runs, so no command waits for another's. */
import "./quiet-warnings.js";
import { outputPluginArguments } from "../shared/outputs.js";
import { invocationMessage } from "./errors.js";
import { graphHelp, help } from "./help.js";
import { resolve } from "node:path";
import { atomicWrite } from "../reporting/publish.js";
import { finding } from "../shared/finding.js";
import { identity, json } from "../shared/identity.js";
import { packageVersion } from "../shared/package-version.js";
import { readFile } from "node:fs/promises";
import type { CliRun } from "./main-run.js";
import { studioStartup } from "./studio-startup.js";
import { cancel, commandFinished, stopListening } from "./signals.js";
import { studioArguments } from "./studio-arguments.js";
const args = process.argv.slice(2);
/** The invocation's report, for the commands that write one and for a failure. */
let started: Promise<CliRun> | undefined;
const startedRun = () =>
  (started ??= import("./main-run.js").then(({ startRun }) =>
    startRun(args, cancel.signal),
  ));
// The signals' handlers stay until stdout and stderr have drained
// (signals.ts). A closed reader (EPIPE, a destroyed stream, or the stream
// closing) ends the drain for that stream, raises no error and leaves the
// command's own exit code. Any other write error (ENOSPC, EIO, ...) is a
// failure: said on stderr where possible, and a zero exit code becomes 1
// (second Sol review: it was swallowed).
let outputFailure: Error | undefined;
const readerClosed = (error: NodeJS.ErrnoException) =>
  error.code === "EPIPE" || error.code === "ERR_STREAM_DESTROYED";
for (const stream of [process.stdout, process.stderr])
  stream.on("error", (error: NodeJS.ErrnoException) => {
    // A closed reader: nothing more reaches it; the exit code stands.
    if (readerClosed(error)) return;
    outputFailure ??= error;
    if (stream !== process.stderr)
      try {
        process.stderr.write(
          `${identity.cli}: cannot write output: ${error.message}\n`,
        );
      } catch {
        // stderr cannot be written either; the exit code still says so.
      }
  });
// The one backstop for the exit code (Opus review: the second, at the end
// of the CLI's `finally`, is removed): it runs last, so it also covers a
// write failure reported after the drain.
process.on("exit", (code) => {
  if (outputFailure && code === 0) process.exitCode = 1;
});
// Third Sol review: a stream with nothing buffered is drained, and is not
// written to (an empty write to a full device fails: `--help 2>/dev/full`
// exited 1 though only stdout was written). The drain says it has begun
// on the stream (an event no reader sees), for the tests.
const drained = (stream: NodeJS.WriteStream) =>
  new Promise<void>((resolve) => {
    stream.emit("pymtheg-drain");
    if (
      stream.destroyed ||
      stream.writableEnded ||
      (stream.writableLength === 0 && !stream.writableNeedDrain)
    )
      return resolve();
    const done = () => {
      stream.off("close", done);
      stream.off("error", done);
      resolve();
    };
    stream.once("close", done);
    stream.once("error", done);
    stream.write("", () => done());
  });
try {
  if (args.includes("--help")) {
    // A command with its own usage shows it; the rest share the overview.
    process.stdout.write(
      args[0] === "graph"
        ? graphHelp()
        : args[0] === "plan"
          ? (await import("./plan.js")).planUsage
          : args[0] === "questions"
            ? (await import("./questions.js")).questionsUsage
            : args[0] === "feedback"
              ? (await import("./feedback.js")).feedbackUsage
              : args[0] === "why"
                ? (await import("./why.js")).whyUsage
                : args[0] === "report"
                  ? (await import("./report.js")).reportUsage
                  : args[0] === "link"
                    ? (await import("./link.js")).linkUsage
                    : args[0] === "handoff"
                      ? (await import("./handoff.js")).handoffUsage
                      : args[0] === "history"
                        ? (await import("./history.js")).historyUsage
                        : args[0] === "architecture"
                          ? (await import("./architecture.js"))
                              .architectureUsage
                          : help(),
    );
  } else if (args[0] === "graph") {
    process.exitCode = await (
      await import("./graph.js")
    ).graphCommand(args.slice(1), cancel.signal);
  } else if (args[0] === "link") {
    process.exitCode = await (
      await import("./link.js")
    ).linkCommand(args.slice(1), cancel.signal);
  } else if (args[0] === "plan") {
    process.exitCode = await (
      await import("./plan.js")
    ).planCommand(args.slice(1), cancel.signal);
  } else if (args[0] === "questions") {
    process.exitCode = await (
      await import("./questions.js")
    ).questionsCommand(args.slice(1), cancel.signal);
  } else if (args[0] === "feedback") {
    process.exitCode = await (
      await import("./feedback.js")
    ).feedbackCommand(args.slice(1), cancel.signal);
  } else if (args[0] === "why") {
    process.exitCode = await (
      await import("./why.js")
    ).whyCommand(args.slice(1), cancel.signal);
  } else if (args[0] === "report") {
    process.exitCode = await (
      await import("./report.js")
    ).reportCommand(args.slice(1), cancel.signal);
  } else if (args[0] === "handoff") {
    process.exitCode = await (
      await import("./handoff.js")
    ).handoffCommand(args.slice(1), cancel.signal);
  } else if (args[0] === "history") {
    process.exitCode = await (
      await import("./history.js")
    ).historyCommand(args.slice(1), cancel.signal);
  } else if (args[0] === "architecture") {
    process.exitCode = await (
      await import("./architecture.js")
    ).architectureCommand(args.slice(1), cancel.signal);
  } else if (args[0] === "trust") {
    const { trustCommand } = await import("./main-trust.js");
    await trustCommand(await startedRun());
  } else if (args[0] === "tickets") {
    await (await import("./tickets.js")).ticketsCommand(args.slice(1));
  } else if (args[0] === "install" || args[0] === "uninstall") {
    process.exitCode = await (
      await import("./install.js")
    ).installCommand(args.slice(1), args[0] === "uninstall");
  } else if (args[0] === "upgrade") {
    process.exitCode = (await import("./upgrade.js")).upgradeCommand(
      args.slice(1),
    );
  } else if (args[0] === "init") {
    const { initCommand } = await import("./main-init.js");
    await initCommand(await startedRun());
  } else if (args[0] === "import-architecture") {
    const { importArchitectureCommand } = await import("./main-import.js");
    await importArchitectureCommand(await startedRun());
  } else if (args[0] === "graph-daemon" && args.length === 2) {
    // Internal: the shared auto-sync daemon an MCP server or Studio starts.
    const { runGraphDaemon } = await import("../mcp/graph-daemon.js");
    await runGraphDaemon(resolve(args[1]!));
  } else if (args[0] === "mcp") {
    // Auto-sync is on unless turned off here or by PYMTHEG_AUTO_SYNC=0.
    const noAutoSync = args.includes("--no-auto-sync");
    const launch = outputPluginArguments(
      args.slice(1).filter((arg) => arg !== "--no-auto-sync"),
    );
    if (launch.rest.length > 1)
      throw Error(
        `Use ${identity.cli} mcp [PROJECT_DIRECTORY] [--plugin TARGET=PATH] [--no-auto-sync]`,
      );
    const { loadOutputRegistry } = await import("../contracts/registry.js");
    const outputs = await loadOutputRegistry(
      launch.specifications,
      cancel.signal,
      { timeoutMs: launch.timeoutMs },
    );
    const { runAgentStdio } = await import("../mcp/server.js");
    const { autoSyncDisabled } = await import("../graph/auto-sync.js");
    await runAgentStdio(launch.rest[0], cancel.signal, outputs, {
      autoSync: !noAutoSync && !autoSyncDisabled(),
    });
  } else if (args[0] === "scaffold") {
    const { scaffoldCommand } = await import("./main-scaffold.js");
    await scaffoldCommand(await startedRun());
  } else if (args[0] === "doctor") {
    const { wantsJson } = await startedRun();
    const { doctor } = await import("../project/doctor.js");
    const diagnosis = await doctor(cancel.signal);
    process.stdout.write(
      wantsJson
        ? json(diagnosis)
        : diagnosis.checks
            .map((c) => `${c.name}: ${c.status} — ${c.detail}`)
            .join("\n") + "\n",
    );
    process.exitCode = diagnosis.ready ? 0 : 3;
  } else if (args[0] === "fmt") {
    if (!args[1] || args[1].startsWith("--"))
      throw Error("fmt requires a source file");
    for (const arg of args.slice(2))
      if (!["--check", "--write"].includes(arg))
        throw Error("Unknown formatter option " + arg);
    const { formatSource } = await import("../language/format.js");
    const file = resolve(args[1]),
      source = await readFile(file, "utf8"),
      formatted = formatSource(file, source);
    if (args.includes("--write"))
      await atomicWrite(file, formatted, cancel.signal);
    else if (args.includes("--check")) {
      const originalLines = source.split("\n"),
        canonicalLines = formatted.split("\n");
      let differing = 0;
      while (
        differing < Math.min(originalLines.length, canonicalLines.length) &&
        originalLines[differing] === canonicalLines[differing]
      )
        differing++;
      process.stdout.write(
        source === formatted
          ? "Formatting is current\n"
          : `Formatting differs at line ${Math.min(differing + 1, originalLines.length)}; run ${identity.cli} fmt ${args[1]} --write\n`,
      );
      process.exitCode = source === formatted ? 0 : 1;
    } else process.stdout.write(formatted);
  } else if (args[0] === "studio") {
    const { path, port, autoSync, launch } = studioArguments(args.slice(1));
    const { dropDesignLoad, forkDesignLoadOr } = await import(
      "../studio/design-load-process.js"
    );
    // The start-up design load's process and Studio's start, begun as the
    // CLI started (studio-startup.ts).
    const designLoad = studioStartup?.designLoad ?? forkDesignLoadOr();
    let app;
    try {
      const { loadOutputRegistry } = await import("../contracts/registry.js");
      const { startStudio } = await import("../studio/server.js");
      const outputRegistry = await loadOutputRegistry(
        launch.specifications,
        cancel.signal,
        { timeoutMs: launch.timeoutMs },
      );
      app = await startStudio({
        path,
        port,
        outputRegistry,
        autoSync,
        designLoad,
        ...(studioStartup ? { start: await studioStartup.start } : {}),
      });
    } catch (error) {
      dropDesignLoad(designLoad);
      // A start begun for it and not taken (the plugins refused, say).
      const start = await studioStartup?.start.catch(() => null);
      if (start)
        await (await import("../studio/start.js")).endStudioStart(start);
      throw error;
    }
    console.log(
      `Pymtheg Studio\nOpen in Firefox: ${app.url}\nPress Ctrl-C to close the workspace.`,
    );
    await new Promise<void>((resolve) => {
      if (cancel.signal.aborted) resolve();
      else
        cancel.signal.addEventListener("abort", () => resolve(), {
          once: true,
        });
    });
    // Closing gives what runs a moment to end; a second signal does not.
    commandFinished();
    await app.close();
  } else if (args[0] === "--version") {
    process.stdout.write(packageVersion + "\n");
  } else if (args[0] === "--help" || !args.length) {
    process.stdout.write(help());
  } else {
    const { sourceCommand } = await import("./main-source.js");
    await sourceCommand(await startedRun());
  }
} catch (e) {
  const run = await startedRun();
  const { writeReport } = await import("./main-run.js");
  const { exitStatus } = await import("../reporting/report.js");
  const { FormatSyntaxError } = await import("../language/format.js");
  run.report.session.state = cancel.signal.aborted ? "Cancelled" : "Failed";
  if (!cancel.signal.aborted)
    run.report.diagnostics.push(
      finding("I001", String(e), {
        file: "<invocation>",
        start: 0,
        end: 0,
      }),
    );
  if (args[0] === "control") (await import("./control.js")).writeControl(run);
  else if (e instanceof FormatSyntaxError && !cancel.signal.aborted) {
    process.stderr.write(e.message + "\n");
    process.exitCode = 1;
  } else {
    // A failed portable export must never fall back to the full report.
    if (
      ["mcp", "install", "uninstall", "upgrade"].includes(args[0]!) ||
      args.some((arg, i) => arg === "--format" && args[i + 1] === "portable")
    )
      process.stderr.write(identity.cli + ": " + invocationMessage(e) + "\n");
    else writeReport(run);
    process.exitCode = exitStatus(run.report);
  }
} finally {
  // Started for a Studio that never told it to load (`studio --help`, or
  // arguments it refused): ended.
  if (studioStartup)
    (await import("../studio/design-load-process.js")).dropDesignLoad(
      studioStartup.designLoad,
    );
  commandFinished();
  await drained(process.stdout);
  await drained(process.stderr);
  stopListening();
  // An output that could not be written is not a success: the `exit`
  // handler above makes the code nonzero (it alone, since a write error can
  // be reported after this point).
}
