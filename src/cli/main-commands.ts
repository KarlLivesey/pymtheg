// SPDX-License-Identifier: MIT
/** The CLI's commands, loaded by its entry (main.ts). */
import "./quiet-warnings.js";
import { FormatSyntaxError } from "../language/format.js";
import {
  loadOutputRegistry,
  outputPluginArguments,
} from "../contracts/registry.js";
import { invocationMessage } from "./errors.js";
import { graphHelp, help } from "./help.js";
import { resolve } from "node:path";
import { emptyReport, exitStatus } from "../reporting/report.js";
import { atomicWrite } from "../reporting/publish.js";
import { identity, json, finding } from "../shared/identity.js";
import { packageVersion } from "../shared/package-version.js";
import { readFile } from "node:fs/promises";
import { writeReport, type CliRun } from "./main-run.js";
import { trustCommand } from "./main-trust.js";
import { initCommand } from "./main-init.js";
import { importArchitectureCommand } from "./main-import.js";
import { scaffoldCommand } from "./main-scaffold.js";
import { sourceCommand } from "./main-source.js";
import { markVersionInUse } from "./version-in-use.js";
import { startupDesignLoad } from "./studio-startup.js";
import {
  dropDesignLoad,
  forkDesignLoadOr,
} from "../studio/design-load-process.js";
// Before anything else: the installer never prunes a version in use.
markVersionInUse();
const args = process.argv.slice(2);
const cancel = new AbortController();
const run: CliRun = {
  args,
  wantsJson: args.some((a, i) => a === "--format" && args[i + 1] === "json"),
  signal: cancel.signal,
  snapshot: {
    id: "unavailable",
    sources: [],
    diagnostics: [],
    measurements: { bytes: 0, files: 0, tokens: 0, parses: 0 },
  },
  report: emptyReport(args[0] ?? "invalid"),
};
const { wantsJson } = run;
// C-50 review (Sol): once the command has finished, one signal must not cut
// its output short, and the user can always get out. The handlers stay
// until stdout and stderr have drained: a first signal in that time is
// noted and the drain goes on; a second ends the CLI at once with exit code
// 130 (the output may then be cut short). A closed reader (EPIPE, a
// destroyed stream, or the stream closing) ends the drain for that stream,
// raises no error and leaves the command's own exit code. Any other write
// error (ENOSPC, EIO, ...) is a failure: said on stderr where possible, and
// a zero exit code becomes 1 (second Sol review: it was swallowed).
let finished = false;
// Every signal, the stop taken while the command ran included: the second
// ends the drain (while the command runs, a second does nothing more).
let signals = 0;
const onSignal = (): void => {
  signals++;
  if (!finished) return cancel.abort();
  if (signals >= 2) process.exit(130);
};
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
process.on("SIGINT", onSignal);
process.on("SIGTERM", onSignal);
// C-54: a closed terminal (SIGHUP) ends the command the same orderly way, so
// the exit hooks kill the toolchain processes it started; by default Node
// would die at once and kill nothing (the children are in their own groups).
process.on("SIGHUP", onSignal);
// SIGQUIT would also end Node at once, killing nothing it started.
process.on("SIGQUIT", onSignal);
try {
  if (args.includes("--help")) {
    // A command with its own usage shows it; the rest share the overview.
    process.stdout.write(
      args[0] === "graph"
        ? graphHelp()
        : args[0] === "plan"
          ? (await import("./plan.js")).planUsage
          : args[0] === "link"
            ? (await import("./link.js")).linkUsage
            : args[0] === "history"
              ? (await import("./history.js")).historyUsage
              : args[0] === "architecture"
                ? (await import("./architecture.js")).architectureUsage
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
  } else if (args[0] === "history") {
    process.exitCode = await (
      await import("./history.js")
    ).historyCommand(args.slice(1), cancel.signal);
  } else if (args[0] === "architecture") {
    process.exitCode = await (
      await import("./architecture.js")
    ).architectureCommand(args.slice(1), cancel.signal);
  } else if (args[0] === "trust") {
    await trustCommand(run);
  } else if (args[0] === "install" || args[0] === "uninstall") {
    process.exitCode = await (
      await import("./install.js")
    ).installCommand(args.slice(1), args[0] === "uninstall");
  } else if (args[0] === "upgrade") {
    process.exitCode = (await import("./upgrade.js")).upgradeCommand(
      args.slice(1),
    );
  } else if (args[0] === "init") {
    await initCommand(run);
  } else if (args[0] === "import-architecture") {
    await importArchitectureCommand(run);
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
    await scaffoldCommand(run);
  } else if (args[0] === "doctor") {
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
    const noAutoSync = args.includes("--no-auto-sync");
    const launch = outputPluginArguments(
      args.slice(1).filter((arg) => arg !== "--no-auto-sync"),
    );
    const rest = [...launch.rest];
    const path = rest[0] && !rest[0].startsWith("--") ? rest.shift()! : ".";
    if (rest.length && (rest.length !== 2 || rest[0] !== "--port"))
      throw Error(
        `Use ${identity.cli} studio PATH [--port PORT] [--plugin TARGET=PATH] [--no-auto-sync]`,
      );
    const port = rest.length ? Number(rest[1]) : 0;
    if (!Number.isInteger(port) || port < 0 || port > 65535)
      throw Error(
        `--port is a whole number from 1 to 65535, or 0 for any free port; ${JSON.stringify(rest[1])} is not one.`,
      );
    // The start-up design load's process, started as the CLI started
    // (studio-startup.ts).
    const designLoad = startupDesignLoad ?? forkDesignLoadOr();
    let app;
    try {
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
        autoSync: !noAutoSync,
        designLoad,
      });
    } catch (error) {
      dropDesignLoad(designLoad);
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
    await app.close();
  } else if (args[0] === "--version") {
    process.stdout.write(packageVersion + "\n");
  } else if (args[0] === "--help" || !args.length) {
    process.stdout.write(help());
  } else {
    await sourceCommand(run);
  }
} catch (e) {
  run.report.session.state = cancel.signal.aborted ? "Cancelled" : "Failed";
  if (!cancel.signal.aborted)
    run.report.diagnostics.push(
      finding("I001", String(e), {
        file: "<invocation>",
        start: 0,
        end: 0,
      }),
    );
  if (e instanceof FormatSyntaxError && !cancel.signal.aborted) {
    process.stderr.write(e.message + "\n");
    process.exitCode = 1;
  } else {
    if (["mcp", "install", "uninstall", "upgrade"].includes(args[0]!))
      process.stderr.write(identity.cli + ": " + invocationMessage(e) + "\n");
    else writeReport(run);
    process.exitCode = exitStatus(run.report);
  }
} finally {
  // Started for a Studio that never told it to load (`studio --help`, or
  // arguments it refused): ended.
  if (startupDesignLoad) dropDesignLoad(startupDesignLoad);
  finished = true;
  if (signals >= 2) process.exit(130);
  await drained(process.stdout);
  await drained(process.stderr);
  process.removeListener("SIGINT", onSignal);
  process.removeListener("SIGTERM", onSignal);
  process.removeListener("SIGHUP", onSignal);
  process.removeListener("SIGQUIT", onSignal);
  // An output that could not be written is not a success: the `exit`
  // handler above makes the code nonzero (it alone, since a write error can
  // be reported after this point).
}
