// SPDX-License-Identifier: MIT
// `pymtheg scaffold`: generated contracts, manifests and implementation
// checks for a design.
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { findWorkspace } from "../project/workspace.js";
import { atomicWrite, refuseSourceDestination } from "../reporting/publish.js";
import {
  defaultScaffoldBodyMode,
  isOutputMode,
  isOutputTarget,
  isScaffoldBodyMode,
  pluginDeadline,
} from "../shared/outputs.js";
import { identity, json } from "../shared/identity.js";
import { isNotContractMaterial } from "../contracts/document.js";
import { analyseInWorker } from "./coordinator.js";
import type { CliRun } from "./main-run.js";
export async function scaffoldCommand(run: CliRun): Promise<void> {
  const { args, wantsJson, signal } = run;
  if (!args[1] || args[1].startsWith("--"))
    throw Error(
      `Use ${identity.cli} scaffold FILE${identity.extension} [--target typescript|rust|go] [--plugin FILE.mjs] [--body fail-fast|empty] [--format json]`,
    );
  const scaffoldOptions = new Map<string, string>();
  let allowIncomplete = false;
  for (let i = 2; i < args.length; i++) {
    if (args[i] === "--allow-incomplete") {
      if (allowIncomplete) throw Error("Duplicate --allow-incomplete");
      allowIncomplete = true;
      continue;
    }
    const key = args[i]!,
      value = args[++i];
    if (
      ![
        "--target",
        "--plugin",
        "--format",
        "--body",
        "--mode",
        "--manifest",
        "--plugin-timeout",
        "--check",
        "--implementation",
        "--implementation-module",
        "--contracts-module",
      ].includes(key) ||
      scaffoldOptions.has(key) ||
      value === undefined ||
      value.startsWith("--")
    )
      throw Error("Invalid scaffold option " + key);
    scaffoldOptions.set(key, value);
  }
  if (
    scaffoldOptions.has("--format") &&
    scaffoldOptions.get("--format") !== "json"
  )
    throw Error("Scaffold format must be json, or omitted for source text");
  if (scaffoldOptions.has("--plugin") && !scaffoldOptions.has("--target"))
    throw Error(
      "Choose the plugin output language explicitly, for example --plugin emitter.mjs --target javascript. See docs/output-plugins.md.",
    );
  if (scaffoldOptions.has("--manifest") && scaffoldOptions.has("--check"))
    throw Error(
      "Use --manifest to save a baseline or --check to compare one, not both.",
    );
  const body = scaffoldOptions.get("--body") ?? defaultScaffoldBodyMode;
  if (!isScaffoldBodyMode(body))
    throw Error("Scaffold body must be fail-fast or empty");
  const mode = scaffoldOptions.get("--mode") ?? "stubs";
  if (!isOutputMode(mode))
    throw Error("Output mode must be stubs or contracts");
  const target = scaffoldOptions.get("--target") ?? "typescript";
  if (
    !scaffoldOptions.has("--implementation") &&
    (scaffoldOptions.has("--implementation-module") ||
      scaffoldOptions.has("--contracts-module"))
  )
    throw Error(
      "Use --implementation TYPE to generate a compiler-check file with these module paths.",
    );
  if (!scaffoldOptions.has("--plugin") && !isOutputTarget(target))
    throw Error(
      "Unknown output target; provide an explicit --plugin for additional languages",
    );
  const sourceWorkspace = await findWorkspace(dirname(resolve(args[1])));
  const session = await analyseInWorker({
    file: resolve(args[1]),
    ...(sourceWorkspace ? { workerData: { root: sourceWorkspace.root } } : {}),
    signal,
  });
  if (!session.ir) {
    run.report = session.report;
    run.snapshot = session.snapshot;
    throw Error(
      run.report.diagnostics[0]?.message ??
        "No typed specification is available for scaffold generation",
    );
  }
  const { scaffold } = await import("../contracts/scaffold.js");
  const generated = scaffoldOptions.has("--plugin")
    ? await (
        await import("../contracts/plugins.js")
      ).emitPlugin(
        {
          ...(await import("../contracts/document.js")).contractDocument(
            session.ir,
          ),
          outputMode: mode,
        },
        scaffoldOptions.get("--plugin")!,
        target,
        signal,
        {
          bodyPolicy: body,
          requirePolicy: scaffoldOptions.has("--body"),
          ...(scaffoldOptions.has("--plugin-timeout")
            ? {
                timeoutMs: pluginDeadline(
                  scaffoldOptions.get("--plugin-timeout")!,
                ),
              }
            : {}),
        },
      )
    : scaffold(
        session.ir,
        target as import("../contracts/scaffold.js").BuiltinTarget,
        body,
        mode,
      );
  if (scaffoldOptions.has("--implementation")) {
    if (
      !isOutputTarget(target) ||
      scaffoldOptions.has("--plugin") ||
      mode !== "contracts"
    )
      throw Error(
        "Implementation checks require --mode contracts and a built-in TypeScript, Rust or Go target.",
      );
    if (
      scaffoldOptions.has("--manifest") ||
      scaffoldOptions.has("--check") ||
      session.report.diagnostics.some((d) => d.severity === "error")
    )
      throw Error(
        "Generate an implementation check from a design without errors, separately from manifest saving/comparison.",
      );
    const { emitImplementationCheck } = await import(
      "../contracts/implementation-check.js"
    );
    const check = emitImplementationCheck(generated, {
      target,
      ...(target !== "go" || scaffoldOptions.has("--contracts-module")
        ? {
            contractsModule:
              scaffoldOptions.get("--contracts-module") ??
              (target === "rust" ? "crate::contracts" : "./contracts"),
          }
        : {}),
      ...(target === "typescript" ||
      scaffoldOptions.has("--implementation-module")
        ? {
            implementationModule:
              scaffoldOptions.get("--implementation-module") ??
              "./implementation",
          }
        : {}),
      implementationType: scaffoldOptions.get("--implementation")!,
    });
    process.stdout.write(wantsJson ? json(check) : check.source);
    if (!wantsJson) process.stderr.write(check.instructions + "\n");
    process.exitCode = 0;
  } else {
    if (scaffoldOptions.has("--manifest")) {
      if (
        !allowIncomplete &&
        (generated.contractManifest?.omitted.length ||
          session.report.diagnostics.some((d) => d.severity === "error"))
      )
        throw Error(
          "Contract baseline not saved: this design has errors or omitted contracts. Repair the design, or use --allow-incomplete to explicitly save partial coverage. The existing baseline is unchanged.",
        );
      const manifest = resolve(scaffoldOptions.get("--manifest")!);
      await refuseSourceDestination(
        manifest,
        session.snapshot.sources.map((s) => s.file),
        "Refusing to overwrite a design source with the contract baseline. Choose another --manifest file.",
      );
      await atomicWrite(manifest, json(generated.contractManifest), signal);
    }
    if (scaffoldOptions.has("--check")) {
      const { compareContractManifests } = await import(
        "../contracts/manifest.js"
      );
      const file = resolve(scaffoldOptions.get("--check")!);
      const text = await readFile(file, "utf8");
      if (Buffer.byteLength(text) > 16 * 1024 * 1024)
        throw Error("Contract manifest exceeds 16 MiB");
      const drift = compareContractManifests(
        JSON.parse(text),
        generated.contractManifest!,
      );
      const currentDesignErrors = session.report.diagnostics.filter(
        (d) => d.severity === "error",
      );
      process.stdout.write(
        wantsJson
          ? json({ ...drift, currentDesignErrors })
          : [
              ...(currentDesignErrors.length
                ? [
                    "The current design has errors. Contract comparison does not establish a valid design.",
                    ...currentDesignErrors.map(
                      (d) => `${d.code}: ${d.message}`,
                    ),
                  ]
                : []),
              drift.matches
                ? "Declared contracts match the saved manifest."
                : "Declared contracts changed:",
              ...drift.added.map((id) => "+ " + id),
              ...drift.removed.map((id) => "- " + id),
              ...drift.changed.flatMap((e) => [
                "~ " + e.id,
                ...e.details.map((d) => "  " + d),
              ]),
              ...drift.moved.map((e) => "Moved: " + e.before + " → " + e.after),
              ...drift.incomplete.map((e) => "? " + e.name + ": " + e.reason),
            ].join("\n") + "\n",
      );
      process.exitCode = currentDesignErrors.length
        ? 1
        : drift.incomplete.length
          ? 2
          : drift.matches
            ? 0
            : 1;
    } else if (wantsJson) process.stdout.write(json(generated));
    else {
      process.stdout.write(generated.source);
      for (const item of generated.omitted)
        process.stderr.write(`Omitted ${item.name}: ${item.reason}\n`);
    }
    // A machine or type alias is listed as not contract material: the
    // scaffold is complete without it. Any other omission is incomplete.
    if (!scaffoldOptions.has("--check"))
      process.exitCode = generated.omitted.some(
        (o) => !isNotContractMaterial(o),
      )
        ? 2
        : 0;
  }
}
